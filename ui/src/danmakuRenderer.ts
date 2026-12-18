import { firstAfter, horizon, Lanes, segmentsAt, type Danmaku } from './danmakuTiming'

export type DMSettings = { enabled: boolean; opacity: number; area: number; size: number }

interface Active {
  element: HTMLElement
  animation: Animation
  start: number
  end: number
}

// Let the compositor move a bounded set of short text layers. No React updates or
// canvas repaints per frame. The media clock, never wall time, drives placement.
export function renderDanmaku(video: HTMLVideoElement, overlay: HTMLElement, prefs: DMSettings,
  load: (segment: number) => Promise<Danmaku[]>, onError: (message: string) => void) {
  const sections = new Map<number, Danmaku[] | 'pending' | 'failed'>()
  const active = new Set<Active>()
  const measure = document.createElement('canvas').getContext('2d')!
  let timer = 0, last = -1, stopped = false, buffering = false
  let width = 0, line = 0, font = ''
  let lanes = new Lanes(0, 0)
  let error = false

  function reset() {
    for (const item of active) item.animation.cancel()
    active.clear()
    overlay.replaceChildren()
    const height = overlay.clientHeight
    width = overlay.clientWidth
    const size = Math.round(Math.min(33, Math.max(18, width / 42)) * prefs.size / 100)
    line = size + 8
    font = 'bold ' + size + 'px "Microsoft YaHei UI", sans-serif'
    measure.font = font
    const rows = Math.floor(Math.min(height - 18, height * prefs.area / 100) / line)
    lanes = new Lanes(width, Math.min(20, Math.max(1, rows)))
    last = -1
  }

  function add(item: Danmaku, now: number, mine = false) {
    if (active.size >= 42 || !width) return
    const fixed = item.mode === 4 || item.mode === 5
    const textWidth = Math.ceil(measure.measureText(item.text).width) + 6
    const place = lanes.place(item.mode, item.progress, fixed ? Math.min(width, textWidth) : textWidth)
    if (!place || item.progress + place.ms <= now) return
    const element = document.createElement('span')
    element.textContent = item.text
    element.style.font = font
    element.style.top = (8 + place.lane * line) + 'px'
    element.style.color = '#' + item.color.toString(16).padStart(6, '0')
    if (item.color < 0x303030) element.style.webkitTextStrokeColor = '#fff'
    if (fixed) element.classList.add('fixed')
    if (mine) element.classList.add('own')
    overlay.appendChild(element)
    const animation = element.animate([place.from, place.to].map(x => ({
      transform: 'translate3d(' + x + 'px,0,0)',
    })), {duration: place.ms, fill: 'both'})
    animation.playbackRate = video.playbackRate
    animation.currentTime = Math.max(0, now - item.progress)
    active.add({element, animation, start: item.progress, end: item.progress + place.ms})
  }

  function fetchSegment(segment: number) {
    if (sections.has(segment)) return
    sections.set(segment, 'pending')
    void load(segment).then(items => {
      if (stopped || !sections.has(segment)) return
      sections.set(segment, items)
      const now = video.currentTime * 1000
      if (items.length && items[0].progress <= now && items[items.length - 1].progress >= now - horizon) reset()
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
    if (video.seeking || video.readyState < 1 || video.ended) {
      if (last >= 0) reset()
      return
    }
    const now = Math.floor(video.currentTime * 1000)
    if (last > now + 30 || (last >= 0 && now - last > 1100)) reset()
    const segments = segmentsAt(now, video.duration * 1000)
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
      if (item.end > now) continue
      item.animation.cancel()
      item.element.remove()
      active.delete(item)
    }

    const paused = video.paused || buffering || document.hidden
    let wake = now + 500
    for (const segment of segments.sort((a,b) => a - b)) {
      const list = sections.get(segment)
      if (!Array.isArray(list)) continue
      const end = firstAfter(list, now)
      // Catch up on a seek without replaying a dense burst from the entire segment.
      const begin = Math.max(firstAfter(list, last < 0 ? Math.max(-1, now - horizon) : last), end - 128)
      for (let i = begin; i < end; i++) add(list[i], now)
      if (end < list.length) wake = Math.min(wake, list[end].progress)
    }
    last = now
    for (const item of active) {
      const a = item.animation
      if (a.playbackRate !== video.playbackRate) a.playbackRate = video.playbackRate
      if (paused && a.playState !== 'paused') a.pause()
      if (!paused && a.playState === 'paused') a.play()
      const elapsed = now - item.start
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
