import { describe, expect, test } from 'vitest'
import { Admission, firstAfter, Lanes, segmentsAt } from '../src/danmakuTiming'

describe('danmaku timing', () => {
  test('preloads adjacent six-minute sections and preserves tails on seeks', () => {
    expect(segmentsAt(0, 410000)).toEqual([1])
    expect(segmentsAt(359900, 410000)).toEqual([1, 2])
    expect(segmentsAt(360000, 410000)).toEqual([2, 1])
    expect(segmentsAt(409999, 410000)).toEqual([2])
    expect(segmentsAt(719999, 720000)).toEqual([2])
    expect(segmentsAt(720000, 720000)).toEqual([2])
    expect(segmentsAt(720000, 820000)).toEqual([3, 2])
    expect(segmentsAt(380000, 820000, 35000)).toEqual([2, 1])
  })

  test('binary lookup includes all simultaneous arrivals exactly once', () => {
    const list = [0, 10, 10, 12].map(progress => ({progress, mode: 1, color: 1, text: 'hi'}))
    expect(firstAfter(list, -1)).toBe(0)
    expect(firstAfter(list, 0)).toBe(1)
    expect(firstAfter(list, 10)).toBe(3)
    expect(firstAfter(list, 100)).toBe(4)
  })

  test('top and bottom stay fixed, reserve opposite rows and expire', () => {
    const lanes = new Lanes(900, 2)
    expect(lanes.place(5, 0, 200)).toMatchObject({lane: 0, from: 350, to: 350})
    expect(lanes.place(4, 0, 200)).toMatchObject({lane: 1, from: 350, to: 350})
    expect(lanes.place(1, 3900, 50)).toBeUndefined()
    expect(lanes.place(1, 4500, 50)).toBeDefined()
  })

  test('scrolling comments share one lane without touching or overtaking', () => {
    const lanes = new Lanes(800, 1)
    expect(lanes.place(1, 0, 80)).toMatchObject({from: 800, to: -80})
    expect(lanes.place(1, 500, 80)).toBeUndefined()
    expect(lanes.place(1, 900, 2500)).toBeUndefined()
    expect(lanes.place(1, 900, 80)).toBeDefined()
    expect(lanes.place(6, 2000, 80)).toBeUndefined()
    expect(lanes.place(6, 8000, 80)).toMatchObject({from: -80, to: 800})
  })

  test('measured text width increases speed, with a small duration allowance for long lines', () => {
    const lanes = new Lanes(900, 3)
    const short = lanes.place(1, 0, 180)!
    const long = lanes.place(1, 0, 1200)!
    const reverse = lanes.place(6, 0, 1200)!
    expect(short.ms).toBeCloseTo(8100)
    expect(long.ms).toBeGreaterThan(short.ms)
    expect(long.ms).toBeLessThan(8200)
    expect((long.from - long.to) / long.ms).toBeGreaterThan(1.9 * (short.from - short.to) / short.ms)
    expect(reverse).toMatchObject({from: long.to, to: long.from, ms: long.ms})
  })

  test.each([[480, 4500], [888, 7100], [1082, 8100], [1200, 9100], [1280, 10100],
    [1600, 11100], [1920, 13100], [2560, 14100], [3840, 18100]])(
    'player width %d determines crossing time before applying the speed preference', (width, ms) => {
      for (const speed of [0.4, 0.7, 1, 1.3, 1.6]) {
        const lanes = new Lanes(width, 2, speed)
        expect(lanes.place(1, 0, width / 5)?.ms).toBeCloseTo(ms / speed)
        expect(lanes.place(5, 0, width / 5)?.ms).toBe(4500)
      }
    })

  test('different line heights respect the selected area and bottom alignment', () => {
    const lanes = new Lanes(900, 160, 1, 50)
    expect(lanes.place(1, 0, 100, 21)?.lane).toBe(0)
    expect(lanes.place(1, 0, 100, 39)?.lane).toBe(21)
    expect(lanes.place(5, 0, 100, 25)).toBeUndefined()
    expect(lanes.place(5, 0, 100, 20)?.lane).toBe(60)
    expect(lanes.place(4, 0, 100, 30)?.lane).toBe(130)
    expect(lanes.place(4, 0, 100, 50)?.lane).toBe(80)
    expect(lanes.place(4, 0, 100, 1)).toBeUndefined()
    const unlimited = new Lanes(900, 60, 1, 0)
    for (let i = 0; i < 8; i++) expect(unlimited.place(1, 0, 100, 25)).toBeDefined()
  })
})

test('admission is continuous on a wide player even when thousands arrive in a burst', () => {
  const gate = new Admission(250, 16000)
  let previous = 0, largestGap = 0
  for (let ms=0; ms<45000; ms+=5) {
    if (!gate.ready(ms)) continue
    gate.take()
    largestGap = Math.max(largestGap, ms - previous)
    previous = ms
  }
  expect(largestGap).toBeLessThan(100)
  expect(previous).toBeGreaterThan(44900)
})
