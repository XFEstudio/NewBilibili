import { afterEach, expect, test, vi } from 'vitest'
import { renderDanmaku } from '../src/danmakuRenderer'
import type { Danmaku } from '../src/danmakuTiming'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function renderer(load: (segment: number) => Promise<Danmaku[]>) {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  class Layer {
    textContent = ''
    classList = { add() {} }
    style = {}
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
    currentTime: 0, playbackRate: 1, duration: 1200, readyState: 4, paused: false, seeking: false,
  })
  const error = vi.fn()
  const view = renderDanmaku(video as HTMLVideoElement, overlay as unknown as HTMLElement,
    {enabled: true, opacity: 90, area: 50, size: 100}, load, error)
  const event = (name: string) => video.dispatchEvent(new Event(name))
  return {video, visible, event, error, view}
}

const comment = (progress: number, text: string) => ({progress, text, color: 0xffffff, mode: 1})

test('media clock governs pause, buffering, speed, late frames and seeking into a new segment', async () => {
  const load = vi.fn(async (segment: number) =>
    [segment === 1 ? comment(0, '<b>测试</b>') : comment(370000, '第二段')])
  const {video, visible, event, view} = renderer(load)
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
