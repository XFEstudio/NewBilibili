import type Hls from 'hls.js'

/** Reuse one element across CDN retries for the same HLS stream. */
export function playRoom(video: HTMLVideoElement, urls: string[], fail: (message: string) => void) {
  let player: Hls | undefined
  let closed = false
  function reset() {
    player?.destroy()
    player = undefined
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
  void import('hls.js').then(({default: HLS}) => {
    if (closed) return
    if (!HLS.isSupported()) {
      fail('当前环境不支持直播，请检查 WebView2 运行时。')
      return
    }
    function connect(index: number) {
      if (closed) return
      reset()
      if (!urls[index]) {
        fail('直播线路暂时不可用，请刷新重试。')
        return
      }
      const hls = player = new HLS({
        backBufferLength: 12, maxBufferLength: 16, maxMaxBufferLength: 30,
        liveSyncDurationCount: 4, liveMaxLatencyDurationCount: 9,
        enableWorker: true, lowLatencyMode: true,
      })
      hls.on(HLS.Events.ERROR, (_, event) => {
        if (!closed && event.fatal && player === hls) connect(index + 1)
      })
      hls.on(HLS.Events.MANIFEST_PARSED, () => {
        if (!closed && player === hls) void video.play().catch(() => {
          // Leave the accessible native play control available when autoplay is blocked.
        })
      })
      hls.attachMedia(video)
      hls.loadSource(urls[index])
    }
    connect(0)
  }).catch(() => { if (!closed) fail('直播播放器加载失败，请重新加载。') })
  return () => {
    closed = true
    reset()
  }
}

/** A room owns its video elements. The next HLS session is muted until it has frames
 * to present. Canceling a pending handoff never touches the visible player. */
export function roomPlayer(host: HTMLElement, urls: string[], fail: (message: string) => void) {
  const create = () => {
    const video = document.createElement('video')
    video.playsInline = true
    video.controls = true
    video.setAttribute('aria-label', '直播播放器')
    return video
  }
  let current = host.appendChild(create())
  let release = playRoom(current, urls, fail)
  let cancel: (() => void) | undefined
  function switchTo(next: string[], commit: () => void, reject: () => void) {
    cancel?.()
    const video = create()
    video.muted = true
    video.className = 'ex-preparing'
    video.setAttribute('aria-hidden', 'true')
    video.tabIndex = -1
    host.appendChild(video)
    let done = false
    const timer = setTimeout(unavailable, 16000)
    const dispose = playRoom(video, next, message => {
      if (current === video) fail(message)
      else unavailable()
    })
    function complete() {
      done = true
      clearTimeout(timer)
      video.removeEventListener('playing', ready)
      video.removeEventListener('canplay', ready)
      cancel = undefined
    }
    function abort() {
      if (done) return
      complete()
      dispose()
      video.remove()
    }
    function unavailable() {
      if (done) return
      abort()
      reject()
    }
    function ready(event: Event) {
      if (done || video.readyState < 3 || (!current.paused && event.type !== 'playing')) return
      if (document.fullscreenElement === current || document.pictureInPictureElement === current) {
        unavailable()
        return
      }
      complete()
      const muted = current.muted
      video.volume = current.volume
      video.playbackRate = current.playbackRate
      if (current.paused) video.pause()
      current.muted = true
      video.className = ''
      video.removeAttribute('aria-hidden')
      video.removeAttribute('tabindex')
      const previous = current
      current = video
      video.muted = muted
      release()
      previous.remove()
      release = dispose
      commit()
    }
    cancel = abort
    video.addEventListener('playing', ready)
    video.addEventListener('canplay', ready)
    return abort
  }
  return {
    get video() { return current },
    switchTo,
    poster: (url: string) => { current.poster = url },
    dispose() { cancel?.(); release(); current.remove() },
  }
}
