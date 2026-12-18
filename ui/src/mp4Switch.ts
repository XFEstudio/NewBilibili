// The compatibility API returns one progressive MP4 per quality. Decode into a
// muted second slot; the current slot remains the master clock until handoff.
export function releaseMp4(video: HTMLVideoElement) {
  video.pause()
  video.removeAttribute('src')
  video.load()
}

function bufferedAhead(video: HTMLVideoElement) {
  const {buffered, currentTime, duration} = video
  // Some streams don't expose a range yet. Fall back to the decoder's readyState.
  if (!buffered.length) return video.readyState >= 3
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= currentTime + .05 &&
        buffered.end(i) >= Math.min(currentTime + .5 * video.playbackRate, duration - .05)) return true
  }
  return false
}

function preload(active: HTMLVideoElement, standby: HTMLVideoElement, url: string,
  signal: AbortSignal, timeout: number) {
  return new Promise<void>((resolve, reject) => {
    let done = false, positioned = false, starting = false
    const abort = () => finish(signal.reason)
    const failed = () => finish(Error('新画质加载失败'))
    const deadline = setTimeout(failed, timeout)
    // Check drift more often than media timeupdate events, but only during preparation.
    const timer = setInterval(sync, 35)
    function finish(error?: unknown) {
      if (done) return
      done = true
      clearTimeout(deadline)
      clearInterval(timer)
      standby.removeEventListener('error', failed)
      standby.removeEventListener('canplay', sync)
      standby.removeEventListener('loadedmetadata', sync)
      signal.removeEventListener('abort', abort)
      if (error !== undefined) {
        releaseMp4(standby)
        reject(error)
      } else resolve()
    }
    function sync() {
      if (done || starting || active.seeking || standby.seeking || standby.readyState < 1) return
      try {
        const paused = active.paused || active.ended
        const rate = active.playbackRate
        if (paused && !standby.paused) standby.pause()
        if (positioned && standby.readyState < 2) return
        if (active.currentTime > standby.duration + .3) return failed()
        const point = Math.min(active.currentTime, standby.duration)
        const delta = point - standby.currentTime
        // A cold seek may take several seconds. For small differences, match
        // clocks with a brief muted speed adjustment instead of repeated seeks.
        if (Math.abs(delta) > (paused ? .002 : positioned ? .45 : .04)) {
          positioned = true
          standby.currentTime = point
          return
        }
        positioned = true
        if (paused) {
          if (standby.readyState >= 2) finish()
          return
        }
        const correction = Math.abs(delta) <= .04 ? 1 : delta > 0 ? 1.3 : .7
        if (standby.playbackRate !== rate * correction) standby.playbackRate = rate * correction
        if (standby.paused) {
          starting = true
          void standby.play().then(() => {
            starting = false
            sync()
          }, failed)
          return
        }
        if (correction === 1 && standby.readyState >= 3 && bufferedAhead(standby)) finish()
      } catch (error) { finish(error) }
    }
    signal.addEventListener('abort', abort, {once: true})
    standby.addEventListener('error', failed)
    standby.addEventListener('canplay', sync)
    standby.addEventListener('loadedmetadata', sync)
    try {
      standby.muted = true
      standby.preload = 'auto'
      standby.playsInline = true
      standby.defaultPlaybackRate = active.defaultPlaybackRate
      standby.src = url
    } catch (error) { finish(error) }
  })
}

/** Resolve with the remaining failover URLs. Abort or rejection releases only the standby slot. */
export async function prepareMp4(active: HTMLVideoElement, standby: HTMLVideoElement,
  urls: readonly string[], signal: AbortSignal): Promise<string[]> {
  signal.throwIfAborted()
  if (active === standby || !urls.length) throw Error('没有可用的画质线路')
  const remaining = [...urls]
  for (;;) {
    const url = remaining.shift()!
    try {
      await preload(active, standby, url, signal, remaining.length ? 6000 : 12000)
      signal.throwIfAborted()
      return remaining
    } catch (error) {
      signal.throwIfAborted()
      if (!remaining.length) throw error
    }
  }
}

/** Commit synchronously, then let the caller detach listeners before releasing the old slot. */
export function activateMp4(active: HTMLVideoElement, standby: HTMLVideoElement) {
  if (active.paused && !standby.paused) standby.pause()
  standby.defaultPlaybackRate = active.defaultPlaybackRate
  standby.playbackRate = active.playbackRate
  standby.volume = active.volume
  standby.loop = active.loop
  const muted = active.muted
  active.muted = true
  standby.muted = muted
}
