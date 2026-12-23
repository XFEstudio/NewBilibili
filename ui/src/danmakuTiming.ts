export type Danmaku = { id?: string; sender?: string; time?: number; progress: number; mode: number; color: number; text: string; fontSize?: number }

const segmentMs = 360_000
const fixedMs = 4500

// The active section is always first. Keep the previous tail on seeks and stage the next
// section early enough that even playing at 2× should not expose a boundary.
export function segmentsAt(now: number, duration: number, horizon = 12_000) {
  // An exact six-minute boundary is still the final frame of the previous
  // segment when playback ends. Don't request a nonexistent next segment.
  const section = Math.floor(now / segmentMs) + 1
  const current = duration > 0 ? Math.min(section, Math.ceil(duration / segmentMs)) : section
  const sections = [current]
  if (current > 1 && now - (current - 1) * segmentMs < horizon) sections.push(current - 1)
  if (current * segmentMs < duration && current * segmentMs - now < 24_000) sections.push(current + 1)
  return sections
}

export function firstAfter(list: Danmaku[], time: number) {
  let begin = 0, end = list.length
  while (begin < end) {
    const mid = (begin + end) >>> 1
    if (list[mid].progress <= time) begin = mid + 1
    else end = mid
  }
  return begin
}

// Bilibili's web player uses the CSS viewport width to choose a crossing time.
// A line spanning 20% of the viewport takes 0.1 s more than the lower bound.
// Longer lines get a little extra time, but travel considerably faster.
const durations = [
  // max width, minimum ms, maximum ms
  [557, fixedMs, fixedMs],
  [888, 7000, 13000],
  [1082, 8000, 14000],
  [1246, 9000, 14000],
  [1452, 10000, 15000],
  [1744, 11000, 16000],
  [2314, 13000, 18000],
  [2560, 14000, 20000],
]

function durationBounds(width: number) {
  const band = durations.find(([limit]) => width <= limit)
  if (band) return {min: band[1], max: band[2]}
  const extra = Math.floor((width - 2560) / 500) * 1000
  return {min: 16000 + extra, max: 22000 + extra}
}

// Refill at a steady rate over a crossing. A hard concurrent cap alone
// admits one wave and then drops all arrivals until that entire wave exits.
export class Admission {
  private credit: number
  private last?: number
  private burst: number
  constructor(readonly limit: number, private horizon: number) {
    this.credit = this.burst = Math.max(5, Math.ceil(limit / 14))
  }
  ready(at: number) {
    const elapsed = Math.max(0, at - (this.last ?? at))
    this.last = at
    this.credit = Math.min(this.burst, this.credit + elapsed * (this.limit - this.burst) / this.horizon)
    return this.credit >= 1
  }
  take() { this.credit-- }
}

type Reservation = { direction: number; entered: number; end: number }
export class Lanes {
  private reservations: Array<Reservation | undefined>
  private bounds: {min: number; max: number}
  private overflow = 0
  readonly horizon: number

  constructor(private width: number, private height: number, private speed = 1, private area = 100) {
    this.reservations = new Array(height)
    this.bounds = durationBounds(width)
    this.horizon = Math.max(fixedMs, this.bounds.max / speed)
  }

  private travelTime(textWidth: number) {
    const {min, max} = this.bounds
    const range = max - min
    if (!range) return min / this.speed
    const ratio = textWidth / this.width
    const weight = (range / 100 - 1) * Math.exp((0.2 - ratio) / 5)
    return (min + range / (1 + weight)) / this.speed
  }

  place(mode: number, start: number, textWidth: number, lineHeight = 1) {
    if (!this.width || lineHeight > this.height) return
    const direction = mode === 4 || mode === 5 ? 0 : mode === 6 ? 1 : -1
    const ms = direction ? this.travelTime(textWidth) : fixedMs
    const velocity = (this.width + textWidth) / ms
    const gap = 22
    const exit = start + (this.width - gap) / velocity
    const limit = Math.max(lineHeight, Math.floor(this.height * (this.area || 100) / 100))
    // Reserve vertical pixels so different font sizes can share the same screen.
    // Bottom comments fill upwards from the bottom of the usable viewport.
    let free = 0, lane = -1
    for (let i = 0; i < limit; i++) {
      const row = mode === 4 ? this.height - 1 - i : i
      const previous = this.reservations[row]
      // With linear motion, separation at entry and at the leader's exit is
      // sufficient even when the following line is much longer and faster.
      if (previous && start < previous.end && (!direction || previous.direction !== direction ||
          start < previous.entered || exit < previous.end)) free = 0
      else if (++free === lineHeight) {
        lane = mode === 4 ? row : row + 1 - lineHeight
        break
      }
    }
    if (lane < 0) {
      if (this.area !== 0) return
      lane = this.overflow + lineHeight > this.height ? 0 : this.overflow
      this.overflow = lane + lineHeight
    }
    const entered = start + (textWidth + gap) / velocity
    this.reservations.fill({direction, entered, end: start + ms}, lane, lane + lineHeight)
    const center = (this.width - textWidth) / 2
    const from = !direction ? center : direction > 0 ? -textWidth : this.width
    const to = !direction ? center : direction > 0 ? this.width : -textWidth
    return {lane, ms, from, to}
  }
}
