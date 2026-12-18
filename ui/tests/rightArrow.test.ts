import {afterEach, expect, it, vi} from 'vitest'
import {holdDelay, rightArrow} from '../src/rightArrow'

afterEach(() => vi.useRealTimers())

function fixture(paused = false) {
  vi.useFakeTimers()
  const v = {src: 'blob:media', currentTime: 32, duration: 99, playbackRate: 1.75, paused, ended: false,
    play: vi.fn(async () => { v.paused = false }), pause: vi.fn(() => { v.paused = true })}
  const indicator = vi.fn()
  return {v, keys: rightArrow(v as unknown as HTMLVideoElement, indicator), indicator}
}

it('skips forward once only on release of a short right press, clamped at the end', () => {
  const {v, keys, indicator} = fixture()
  keys.down(false)
  expect(v.currentTime).toBe(32)
  vi.advanceTimersByTime(holdDelay - 1)
  keys.up()
  keys.up()
  expect(v.currentTime).toBe(37)
  expect(indicator).not.toHaveBeenCalled()
  v.currentTime = 97
  keys.down(false)
  keys.up()
  expect(v.currentTime).toBe(99)
})
it('leaves the final frame alone and does not seek while duration is unavailable', () => {
  const {v, keys, indicator} = fixture(true)
  v.currentTime = 99
  v.ended = true
  keys.down(false)
  vi.advanceTimersByTime(holdDelay)
  keys.up()
  expect(v.play).not.toHaveBeenCalled()
  v.ended = false
  v.duration = NaN
  keys.down(false)
  v.duration = 110
  keys.up()
  expect(v.currentTime).toBe(99)
  expect(indicator).not.toHaveBeenCalled()
})
it('boosts while held, ignores OS repeats and restores a fractional rate without seeking', () => {
  const {v, keys, indicator} = fixture()
  keys.down(false)
  vi.advanceTimersByTime(holdDelay)
  for (let i=0; i<20; i++) keys.down(true)
  expect(v.playbackRate).toBe(3)
  expect(v.currentTime).toBe(32)
  expect(indicator).toHaveBeenCalledWith(true)
  keys.up()
  expect(v.currentTime).toBe(32)
  expect(v.playbackRate).toBe(1.75)
  expect(indicator).toHaveBeenLastCalledWith(false)
})
it('restores pause after a hold and cancels a pending tap on deactivation', () => {
  const {v, keys} = fixture(true)
  keys.down(false)
  keys.cancel()
  vi.advanceTimersByTime(550)
  expect(v.play).not.toHaveBeenCalled()
  keys.down(false)
  vi.advanceTimersByTime(550)
  expect(v.paused).toBe(false)
  keys.cancel()
  keys.down(true)
  keys.up()
  expect([v.currentTime, v.paused, v.playbackRate]).toEqual([32,true,1.75])
})
it('restores the saved rate when playback pauses during a hold, with no seek on keyup', () => {
  const {v, keys, indicator} = fixture()
  keys.down(false)
  vi.advanceTimersByTime(holdDelay)
  v.pause()
  keys.cancel()
  keys.up()
  expect([v.currentTime, v.paused, v.playbackRate]).toEqual([32, true, 1.75])
  expect(indicator.mock.calls).toEqual([[true], [false]])
})
