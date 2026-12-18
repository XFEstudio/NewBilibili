import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {activateMp4, prepareMp4, releaseMp4} from '../src/mp4Switch'

class Video extends EventTarget {
  src = ''
  duration = 100
  currentTime = 0
  readyState = 0
  paused = true
  seeking = false
  muted = false
  ended = false
  loop = false
  volume = 1
  playbackRate = 1
  defaultPlaybackRate = 1
  bufferedEnd = 100
  buffered = {length: 1, start: () => 0, end: () => this.bufferedEnd}
  play = vi.fn(async () => { this.paused = false })
  pause = vi.fn(() => { this.paused = true })
  removeAttribute = vi.fn((name: string) => { if (name === 'src') this.src = '' })
  load = vi.fn(() => { this.readyState = 0; this.currentTime = 0 })
  ready() {
    this.readyState = 4
    this.dispatchEvent(new Event('canplay'))
  }
  get element() { return this as unknown as HTMLVideoElement }
}

function fixture() {
  const old = Object.assign(new Video(), {currentTime: 30, paused: false, loop: true, volume: .45,
    src: 'current.mp4', playbackRate: 1.75, defaultPlaybackRate: 1.75, readyState: 4})
  const next = new Video()
  const controller = new AbortController()
  const start = (urls = ['new.mp4']) => prepareMp4(old.element, next.element, urls, controller.signal)
  const commit = () => activateMp4(old.element, next.element)
  return {old, next, start, commit, controller}
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})

it('keeps the active picture and audio until the new slot has decoded and caught up', async () => {
  const {old, next, start, commit} = fixture()
  const ready = start(['new.mp4', 'backup.mp4'])
  expect(next.muted).toBe(true)
  next.readyState = 1
  next.dispatchEvent(new Event('loadedmetadata'))
  expect(next.currentTime).toBe(30)
  old.currentTime = 33
  next.seeking = true
  next.ready()
  await vi.advanceTimersByTimeAsync(100)
  expect(next.play).not.toHaveBeenCalled()
  next.seeking = false
  await vi.advanceTimersByTimeAsync(80)
  expect(await ready).toEqual(['backup.mp4'])
  expect(next.currentTime).toBe(33)
  expect(next.paused).toBe(false)
  expect(next.muted).toBe(true)
  expect(old.muted).toBe(false)
  expect(old.pause).not.toHaveBeenCalled()
  expect(old.load).not.toHaveBeenCalled()
  expect(old.src).toBe('current.mp4')
  old.volume = .72
  commit()
  expect(next.muted).toBe(false)
  expect(old.muted).toBe(true)
  expect([next.loop, next.volume, next.playbackRate]).toEqual([true, .72, 1.75])
  releaseMp4(old.element)
  expect(old.src).toBe('')
  expect(old.paused).toBe(true)
  expect(next.src).toBe('new.mp4')
})

it('follows paused seeks, preserves mute and does not require playback to prepare a still frame', async () => {
  const {old, next, start, commit} = fixture()
  old.paused = true
  old.muted = true
  const ready = start()
  next.ready()
  old.seeking = true
  old.currentTime = 61
  await vi.advanceTimersByTimeAsync(100)
  old.seeking = false
  next.readyState = 2
  await vi.advanceTimersByTimeAsync(80)
  await ready
  commit()
  expect(next.play).not.toHaveBeenCalled()
  expect(next.paused).toBe(true)
  expect(next.muted).toBe(true)
  expect(next.currentTime).toBe(61)
})

it('uses a short muted correction for small clock drift and never persists a temporary boost', async () => {
  const {old, next, start, commit} = fixture()
  const ready = start()
  next.ready()
  old.currentTime = 30.12
  old.playbackRate = 3
  await vi.advanceTimersByTimeAsync(40)
  expect(next.currentTime).toBe(30)
  expect(next.playbackRate).toBeGreaterThan(3)
  next.currentTime = 30.11
  await vi.advanceTimersByTimeAsync(40)
  await ready
  commit()
  expect(next.playbackRate).toBe(3)
  expect(next.defaultPlaybackRate).toBe(1.75)
})

it('waits for forward data and honors pausing the foreground during preparation', async () => {
  const {old, next, start, commit} = fixture()
  const ready = start()
  next.bufferedEnd = 30.1
  next.ready()
  await vi.advanceTimersByTimeAsync(120)
  expect(next.paused).toBe(false)
  expect(next.muted).toBe(true)
  expect(old.muted).toBe(false)
  old.pause()
  await vi.advanceTimersByTimeAsync(40)
  await ready
  expect(next.paused).toBe(true)
  commit()
  expect(next.paused).toBe(true)
})

it('falls back to a backup CDN while keeping the old slot and returns only untried URLs', async () => {
  const {old, next, start} = fixture()
  const ready = start(['bad.mp4','slow.mp4','ok.mp4','spare.mp4'])
  next.dispatchEvent(new Event('error'))
  await vi.advanceTimersByTimeAsync(6001)
  expect(next.src).toBe('ok.mp4')
  next.ready()
  await vi.advanceTimersByTimeAsync(80)
  expect(await ready).toEqual(['spare.mp4'])
  expect(old.load).not.toHaveBeenCalled()
  expect(old.paused).toBe(false)
})

it('leaves the old source completely untouched if standby playback fails', async () => {
  const {old, next, start} = fixture()
  next.play.mockRejectedValueOnce(Error('decoder unavailable'))
  const result = expect(start()).rejects.toThrow('新画质加载失败')
  next.ready()
  await vi.advanceTimersByTimeAsync(100)
  await result
  expect(next.src).toBe('')
  expect(old.src).toBe('current.mp4')
  expect(old.muted).toBe(false)
  expect(old.pause).not.toHaveBeenCalled()
})

it('cancels immediately and ignores a delayed failure from an obsolete preparation', async () => {
  const {old, next, controller, start} = fixture()
  let lateFailure!: () => void
  next.play.mockImplementationOnce(() => new Promise<void>((_, reject) => { lateFailure = () => reject(Error()) }))
  const canceled = expect(start(['obsolete.mp4','backup.mp4'])).rejects.toMatchObject({name:'AbortError'})
  next.ready()
  await vi.advanceTimersByTimeAsync(40)
  controller.abort()
  expect(next.src).toBe('')
  const latest = prepareMp4(old.element, next.element, ['latest.mp4'], new AbortController().signal)
  lateFailure()
  next.ready()
  await vi.advanceTimersByTimeAsync(100)
  await canceled
  expect(await latest).toEqual([])
  expect(next.src).toBe('latest.mp4')
  expect(old.muted).toBe(false)
})
