import { Admission, firstAfter, Lanes, segmentsAt, type Danmaku } from './danmakuTiming'

export type DMSettings = {
  enabled: boolean
  opacity: number
  area: number
  size: number
  speed: number
  sync: boolean
  screenSync?: boolean
  bold?: boolean
  avoidSubtitle?: boolean
}

// Typical CSS sizes of a standard 25 px comment with player scaling enabled.
// Interpolate between heights to keep resizing a detached window smooth.
const fontSizes = [[314, 16], [500, 21], [608, 25], [700, 27], [816, 27], [980, 33], [1300, 40]]
function standardFontSize(height: number) {
  if (height <= fontSizes[0][0]) return fontSizes[0][1]
  for (let i = 1; i < fontSizes.length; i++) {
    const [h, size] = fontSizes[i]
    if (height > h) continue
    const [prev, base] = fontSizes[i - 1]
    return base + (size - base) * (height - prev) / (h - prev)
  }
  return 40
}

interface Active {
  item: Danmaku
  element: HTMLElement
  animation: Animation
  start: number
  end: number
}

// Let the compositor move a bounded set of short text layers. No React updates or
// canvas repaints per frame. The media clock, never wall time, drives placement.
export function renderDanmaku(video: HTMLVideoElement, overlay: HTMLElement, prefs: DMSettings,
  load: (segment: number) => Promise<Danmaku[]>, onError: (message: string) => void, onRelease?: () => void) {
  const sections = new Map<number, Danmaku[] | 'pending' | 'failed'>()
  let held: Active | undefined
  let admission: Admission
  const active = new Set<Active>()
  const measure = document.createElement('canvas').getContext('2d')!
  let timer = 0, last = -1, stopped = false, buffering = false
  let width = 0, fontScale = 1
  // Motion time is measured in normal-speed animation milliseconds. Integrate
  // media deltas so changing the playback rate never jumps an existing line.
  let motion = 0, mediaScale = 1
  let lanes = new Lanes(0, 0)
  let error = false

  function reset() {
    if (held) onRelease?.()
    held = undefined
    for (const item of active) item.animation.cancel()
    active.clear()
    overlay.replaceChildren()
    const height = overlay.clientHeight
    width = overlay.clientWidth
    const base = prefs.screenSync === false ? 25 : standardFontSize(Math.min(height, width * 1.25))
    fontScale = (base / 25) * prefs.size / 100
    const usable = Math.floor(height * (prefs.avoidSubtitle ? .85 : 1)) - 8
    lanes = new Lanes(width, Math.max(0, usable), prefs.speed, prefs.area)
    const rows = Math.ceil(usable * prefs.area / 100 / (25 * fontScale + 6))
    const budget = Math.max(100, Math.min(420, Math.ceil(rows * width / (95 * fontScale))))
    admission = new Admission(budget, lanes.horizon)
    motion = 0
    last = -1
  }

  function add(item: Danmaku, now: number, mine = false) {
    if (!width || (!mine && active.size >= admission.limit)) return
    const fixed = item.mode === 4 || item.mode === 5
    const size = Math.round(Math.max(8, Math.min(96, (item.fontSize || 25) * fontScale)))
    const line = size + 6
    const elapsed = Math.max(0, (now - item.progress) * mediaScale)
    const start = motion - elapsed
    if (!mine && !admission.ready(start)) return
    const weight = prefs.bold === false ? 'normal' : 'bold'
    const font = weight + ' ' + size + 'px "SimHei", "Microsoft JhengHei", "Microsoft YaHei UI", sans-serif'
    measure.font = font
    const textWidth = Math.ceil(measure.measureText(item.text).width) + 6
    const place = lanes.place(item.mode, start, fixed ? Math.min(width, textWidth) : textWidth, line)
    if (!place || place.ms <= elapsed) return
    if (!mine) admission.take()
    const element = document.createElement('span')
    element.textContent = item.text
    if (item.id) element.dataset.dmId = item.id
    element.style.font = font
    element.style.lineHeight = line + 'px'
    element.style.top = (4 + place.lane) + 'px'
    element.style.color = '#' + item.color.toString(16).padStart(6, '0')
    if (item.color < 0x303030) element.style.webkitTextStrokeColor = '#fff'
    if (fixed) element.classList.add('fixed')
    if (mine) element.classList.add('own')
    overlay.appendChild(element)
    const animation = element.animate([place.from, place.to].map(x => ({
      transform: 'translate3d(' + x + 'px,0,0)',
    })), {duration: place.ms, fill: 'both'})
    animation.currentTime = elapsed
    active.add({item, element, animation, start, end: start + place.ms})
  }

  const lookback = () => lanes.horizon * (prefs.sync ? 1 : video.playbackRate)

  function fetchSegment(segment: number) {
    if (sections.has(segment)) return
    sections.set(segment, 'pending')
    void load(segment).then(items => {
      if (stopped || !sections.has(segment)) return
      sections.set(segment, items)
      const now = video.currentTime * 1000
      if (items.length && items[0].progress <= now && items[items.length - 1].progress >= now - lookback()) reset()
      sync()
    }).catch(() => {
      if (stopped || !sections.has(segment)) return
      sections.set(segment, 'failed')
      sync()
    })
  }

  function sync() {
    clearTimeout(timer)
    if (stopped) return
    if (video.seeking || video.readyState < 1) {
      if (last >= 0) reset()
      return
    }
    const now = Math.floor(video.currentTime * 1000)
    const scale = prefs.sync ? 1 : 1 / video.playbackRate
    if (last > now + 30 || (last >= 0 && (now - last) * mediaScale > 1100)) reset()
    if (last < 0) mediaScale = scale
    else motion += (now - last) * mediaScale
    const horizon = lookback()
    const segments = segmentsAt(now, video.duration * 1000, horizon)
    for (const key of sections.keys()) {
      if (Math.abs(key - segments[0]) > 1) sections.delete(key)
    }
    segments.forEach(fetchSegment)
    const failed = sections.get(segments[0]) === 'failed'
    if (failed !== error) {
      error = failed
      onError(error ? '弹幕加载失败，点击重试' : '')
    }

    for (const item of active) {
      if (item === held || item.end > motion) continue
      item.animation.cancel()
      item.element.remove()
      active.delete(item)
    }

    // Keep the final frame, including its comments, until a seek or replay.
    const paused = video.ended || video.paused || buffering || document.hidden
    let wake = now + 500
    for (const segment of segments.sort((a,b) => a - b)) {
      const list = sections.get(segment)
      if (!Array.isArray(list)) continue
      const end = firstAfter(list, now)
      // Reconstruct the entire visible time window after a seek. Admission
      // limits work per interval so earlier visible lines are never cut off.
      const begin = firstAfter(list, last < 0 ? Math.max(-1, now - horizon) : last)
      for (let i = begin; i < end; i++) add(list[i], now)
      if (end < list.length) wake = Math.min(wake, list[end].progress)
    }
    mediaScale = scale
    last = now
    const rate = prefs.sync ? video.playbackRate : 1
    for (const item of active) {
      if (held === item) continue
      const a = item.animation
      if (a.playbackRate !== rate) a.playbackRate = rate
      if (paused && a.playState !== 'paused') a.pause()
      if (!paused && a.playState === 'paused') a.play()
      const elapsed = motion - item.start
      if (Math.abs(Number(a.currentTime) - elapsed) > (paused ? 5 : 110)) a.currentTime = elapsed
    }
    if (!paused) timer = window.setTimeout(sync, Math.max(55, (wake - now) / video.playbackRate))
  }

  function event(e: Event) {
    if (e.type === 'waiting') buffering = true
    if (e.type === 'playing' || e.type === 'seeked') buffering = false
    sync()
  }
  const events = ['timeupdate','playing','pause','seeking','seeked','ratechange','waiting','loadedmetadata','ended','emptied']
  events.forEach(name => video.addEventListener(name, event))
  document.addEventListener('visibilitychange', sync)
  const observer = new ResizeObserver(() => { reset(); sync() })
  observer.observe(overlay)
  reset()
  sync()
  return {
    hold(element?: HTMLElement) {
      if (held) held.element.classList.remove('held')
      held = element ? Array.from(active).find(row => row.element === element) : undefined
      held?.animation.pause()
      held?.element.classList.add('held')
      sync()
      return held?.item
    },
    sent(item: Danmaku) {
      const now = Math.floor(video.currentTime * 1000)
      if (Math.abs(now - item.progress) < 5000) {
        add({...item, progress: now}, now, true)
        sync()
      }
    },
    dispose() {
      stopped = true
      clearTimeout(timer)
      events.forEach(name => video.removeEventListener(name, event))
      document.removeEventListener('visibilitychange', sync)
      observer.disconnect()
      reset()
    },
  }
}
