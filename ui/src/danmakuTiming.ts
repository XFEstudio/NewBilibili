export type Danmaku = { progress: number; mode: number; color: number; text: string }

const segmentMs = 360_000
export const horizon = 12_000

// The active section is always first. Keep the previous tail on seeks and stage the next
// section early enough that even playing at 2× should not expose a boundary.
export function segmentsAt(now: number, duration: number) {
  const current = Math.floor(now / segmentMs) + 1
  const sections = [current]
  if (current > 1 && now % segmentMs < horizon) sections.push(current - 1)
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

type Reservation = { direction: number; entered: number; end: number }
export class Lanes {
  private reservations: Array<Reservation | undefined> = []

  constructor(private width: number, private count: number) {}

  place(mode: number, start: number, textWidth: number) {
    const direction = mode === 4 || mode === 5 ? 0 : mode === 6 ? 1 : -1
    const distance = this.width + textWidth
    const ms = direction ? Math.min(horizon, distance * 6200 / (this.width + 160)) : 4000
    const speed = distance / ms
    for (let i = 0; i < this.count; i++) {
      const lane = mode === 4 ? this.count - 1 - i : i
      const previous = this.reservations[lane]
      // Check separation both at entry and at exit, since long lines can move faster.
      if (previous && previous.end > start && (
        !direction || direction !== previous.direction || start < previous.entered ||
        start + this.width / speed < previous.end
      )) continue
      this.reservations[lane] = {
        direction, entered: start + (textWidth + 22) / speed, end: start + ms + 22 / speed,
      }
      const center = (this.width - textWidth) / 2
      const from = !direction ? center : direction > 0 ? -textWidth : this.width
      const to = !direction ? center : direction > 0 ? this.width : -textWidth
      return {lane, ms, from, to}
    }
  }
}
