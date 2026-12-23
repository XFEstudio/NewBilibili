import { afterEach, expect, test, vi } from 'vitest'
import { renderDanmaku, type DMSettings } from '../src/danmakuRenderer'
import type { Danmaku } from '../src/danmakuTiming'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function renderer(load: (segment: number) => Promise<Danmaku[]>, settings: Partial<DMSettings> = {}) {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  class Layer {
    textContent = ''
    classList = { add() {}, remove() {} }
    style: Record<string, string> = {}
    animation = {
      playbackRate: 1,
      currentTime: 0,
      playState: 'running',
      pause() { this.playState = 'paused' },
      play() { this.playState = 'running' },
      cancel() { this.playState = 'idle' },
    }
    animate() { return this.animation }
    remove() { visible.delete(this) }
  }
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    hidden: false,
    createElement: (name: string) => name === 'span' ? new Layer() : {
      getContext: () => ({measureText: (t: string) => ({width: t.length * 20})}),
    },
  }))
  const visible = new Set<Layer>()
  const overlay = {clientWidth: 900, clientHeight: 550,
    appendChild: (element: Layer) => visible.add(element), replaceChildren: () => visible.clear()}
  const video = Object.assign(new EventTarget(), {
    currentTime: 0, playbackRate: 1, duration: 1200, readyState: 4, paused: false, seeking: false, ended: false,
  })
  const error = vi.fn()
  const view = renderDanmaku(video as HTMLVideoElement, overlay as unknown as HTMLElement,
    {enabled: true, opacity: 80, area: 50, size: 100, speed: 1, sync: false, ...settings}, load, error)
  const event = (name: string) => video.dispatchEvent(new Event(name))
  return {video, visible, event, error, view}
}

const comment = (progress: number, text: string) => ({progress, text, color: 0xffffff, mode: 1})

test('media clock governs pause, buffering, speed, late frames and seeking into a new segment', async () => {
  const load = vi.fn(async (segment: number) =>
    [segment === 1 ? comment(0, '<b>测试</b>') : comment(370000, '第二段')])
  const {video, visible, event, view} = renderer(load, {sync: true})
  await vi.advanceTimersByTimeAsync(0)
  const layer = [...visible][0]
  expect(layer.textContent).toBe('<b>测试</b>')
  video.currentTime = .5
  event('waiting')
  expect(layer.animation.currentTime).toBe(500)
  expect(layer.animation.playState).toBe('paused')
  video.playbackRate = 2
  event('ratechange')
  event('playing')
  expect(layer.animation.playbackRate).toBe(2)
  expect(layer.animation.playState).toBe('running')
  video.paused = true
  event('pause')
  expect(layer.animation.playState).toBe('paused')
  video.seeking = true
  event('seeking')
  expect(visible.size).toBe(0)
  video.currentTime = 370.5
  video.seeking = false
  event('seeked')
  await vi.advanceTimersByTimeAsync(0)
  expect([...visible].map(node => node.textContent)).toEqual(['第二段'])
  expect([...visible][0].animation.currentTime).toBe(500)
  expect(load.mock.calls).toEqual([[1], [2]])
  view.dispose()
  expect(visible.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

test('independent speed uses media deltas and preserves position across rate changes and buffering', async () => {
  const {video, visible, event, view} = renderer(async () => [comment(0, '第一条'), comment(1000, '第二条')])
  await vi.advanceTimersByTimeAsync(0)
  video.currentTime = .5
  video.playbackRate = 2
  event('ratechange')
  const first = [...visible][0]
  expect(first.animation.currentTime).toBe(500)
  expect(first.animation.playbackRate).toBe(1)
  video.currentTime = 1.5
  event('waiting')
  const second = [...visible][1]
  expect(first.animation.currentTime).toBe(1000)
  expect(second.animation.currentTime).toBe(250)
  await vi.advanceTimersByTimeAsync(4000)
  event('playing')
  video.currentTime = 2
  video.playbackRate = 0.5
  event('ratechange')
  expect(first.animation.currentTime).toBe(1250)
  video.currentTime = 2.25
  event('timeupdate')
  expect(first.animation.currentTime).toBe(1750)
  expect(second.animation.currentTime).toBe(1000)
  view.dispose()
})

test.each([true, false])('ending freezes the last visible comments until replay (pause first %s)', async pauseFirst => {
  const {video, visible, event, view} = renderer(async () => [comment(0, '片头'), comment(9100, '片尾')])
  video.duration = 10
  video.currentTime = 9.75
  await vi.advanceTimersByTimeAsync(0)
  const tail = [...visible][0]
  expect(tail.textContent).toBe('片尾')
  video.currentTime = 10
  if (pauseFirst) {
    video.paused = true
    event('pause')
  }
  video.ended = true
  event('ended')
  event('timeupdate')
  video.paused = true
  event('pause')
  await vi.advanceTimersByTimeAsync(20_000)
  expect([...visible]).toEqual([tail])
  expect(tail.animation.playState).toBe('paused')
  expect(tail.animation.currentTime).toBe(900)
  expect(vi.getTimerCount()).toBe(0)

  video.seeking = true
  event('seeking')
  video.seeking = video.ended = false
  video.currentTime = 0
  event('seeked')
  expect(tail.animation.playState).toBe('idle')
  expect([...visible][0].textContent).toBe('片头')
  video.paused = false
  event('playing')
  expect([...visible][0].animation.playState).toBe('running')
  view.dispose()
})

test('seeking beyond a section boundary still recovers slow independent comments at 2x', async () => {
  const load = vi.fn(async (segment: number) => segment === 1 ? [comment(359000, '上一段')] : [])
  const {video, visible, event, view} = renderer(load, {speed: .4})
  video.currentTime = 390
  video.playbackRate = 2
  event('seeked')
  await vi.advanceTimersByTimeAsync(0)
  const layer = [...visible][0]
  expect(layer.textContent).toBe('上一段')
  expect(layer.animation.currentTime).toBe(15500)
  expect(layer.animation.playbackRate).toBe(1)
  view.dispose()
})

test('font preferences preserve per-comment size and keep bottom comments above the subtitles', async () => {
  const {visible, view} = renderer(async () => [
    {...comment(0, '小'), fontSize: 18},
    {...comment(0, '大'), fontSize: 36},
    {...comment(0, '底'), mode: 4},
  ], {size: 150, screenSync: false, bold: false, avoidSubtitle: true})
  await vi.advanceTimersByTimeAsync(0)
  const [small, large, bottom] = [...visible].map(layer => layer.style)
  expect(small.font).toContain('normal 27px')
  expect(large.font).toContain('normal 54px')
  expect(bottom.font).toContain('normal 38px')
  expect(parseInt(large.top)).toBeGreaterThanOrEqual(parseInt(small.top) + parseInt(small.lineHeight))
  expect(parseInt(bottom.top) + parseInt(bottom.lineHeight)).toBeLessThan(550 * .85)
  view.dispose()
})

test('stale segment results cannot affect another video or restart timers', async () => {
  const {visible, view, event, error} = renderer(async () => [comment(0, '旧视频')])
  view.dispose()
  await vi.advanceTimersByTimeAsync(0)
  event('playing')
  expect(visible.size).toBe(0)
  expect(error).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

test('a failed segment does not repeatedly request data or block playback', async () => {
  const load = vi.fn(async () => { throw Error('failed') })
  const {error, view} = renderer(load)
  await vi.advanceTimersByTimeAsync(3000)
  expect(error).toHaveBeenCalledOnce()
  expect(load).toHaveBeenCalledOnce()
  view.dispose()
})

test('hover freezes only its own line and release catches up to the current frame', async () => {
  const {video, visible, event, view} = renderer(async () => [comment(0,'第一条'), comment(0,'第二条')])
  await vi.advanceTimersByTimeAsync(0)
  const [a, b] = [...visible]
  expect(view.hold(a as unknown as HTMLElement)?.text).toBe('第一条')
  video.currentTime = .7
  event('timeupdate')
  expect(a.animation.playState).toBe('paused')
  expect(a.animation.currentTime).toBe(0)
  expect(b.animation.playState).toBe('running')
  expect(b.animation.currentTime).toBe(700)
  view.hold()
  expect(a.animation.currentTime).toBe(700)
  view.dispose()
})

test('a dense seek fills the whole crossing rather than just the last 128 messages', async () => {
  const lines = Array.from({length:12500}, (_, i) => comment(i, '弹' + i))
  const {video, visible, event, view} = renderer(async () => lines)
  await vi.advanceTimersByTimeAsync(0)
  video.currentTime = 12
  event('seeked')
  const positions = Array.from(visible, l => l.animation.currentTime)
  expect(positions.some(pos => pos > 4000)).toBe(true)
  expect(positions.some(pos => pos < 1200)).toBe(true)
  expect(visible.size).toBeLessThanOrEqual(100)
  view.dispose()
})
