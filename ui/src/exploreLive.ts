import type Hls from 'hls.js'

/** Reuse the same video element while switching line or quality. Stop fetching and release
 * the media source immediately on navigation; the HLS engine is loaded only when needed. */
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
