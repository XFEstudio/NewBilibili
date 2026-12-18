import { describe, expect, test } from 'vitest'
import { firstAfter, Lanes, segmentsAt } from '../src/danmakuTiming'

describe('danmaku timing', () => {
  test('preloads adjacent six-minute sections and preserves tails on seeks', () => {
    expect(segmentsAt(0, 410000)).toEqual([1])
    expect(segmentsAt(359900, 410000)).toEqual([1, 2])
    expect(segmentsAt(360000, 410000)).toEqual([2, 1])
    expect(segmentsAt(409999, 410000)).toEqual([2])
    expect(segmentsAt(719999, 720000)).toEqual([2])
    expect(segmentsAt(720000, 820000)).toEqual([3, 2])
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
})
