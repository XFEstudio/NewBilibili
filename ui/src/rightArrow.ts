// Wait until keyup to seek. Windows auto-repeat must not turn a hold into repeated seeks.
export const holdDelay = 300
export function rightArrow(video: HTMLVideoElement, indicator: (active: boolean) => void) {
  let pending: ReturnType<typeof setTimeout> | undefined
  let boosting = false
  let resumePause = false
  let rate = 1

  function down(repeat: boolean) {
    if (repeat || pending !== undefined || boosting || video.ended || !Number.isFinite(video.duration)) return
    pending = setTimeout(() => {
      pending = undefined
      if (video.ended || !video.src) return
      rate = video.playbackRate
      resumePause = video.paused
      boosting = true
      video.playbackRate = 3
      indicator(true)
      if (resumePause) void video.play().catch(() => { if (boosting) release(false) })
    }, holdDelay)
  }

  function release(allowTap: boolean) {
    if (pending !== undefined) {
      clearTimeout(pending)
      pending = undefined
      if (allowTap && !video.ended && Number.isFinite(video.duration))
        video.currentTime = Math.min(video.duration, video.currentTime + 5)
    }
    if (!boosting) return
    boosting = false
    video.playbackRate = rate
    if (resumePause && !video.paused) video.pause()
    indicator(false)
  }

  return {down, up: () => release(true), cancel: () => release(false)}
}
