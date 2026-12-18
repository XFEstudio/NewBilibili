import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { playRoom, roomPlayer } from '../src/exploreLive'

const { players } = vi.hoisted(() => ({players: [] as {
  source: string
  destroyed: boolean
  events: Record<string, (name?: string, data?: {fatal: boolean}) => void>
}[]}))
vi.mock('hls.js', () => ({
  default: class {
    static isSupported() { return true }
    static Events = {MANIFEST_PARSED: 'ready', ERROR: 'error'}
    events: Record<string, (name?: string, data?: {fatal: boolean}) => void> = {}
    source = ''
    destroyed = false
    constructor() { players.push(this) }
    on(type: string, listener: typeof this.events[string]) { this.events[type] = listener }
    attachMedia() {}
    loadSource(url: string) { this.source = url }
    destroy() { this.destroyed = true }
  },
}))

function media() {
  return {
    removeAttribute: vi.fn(), load: vi.fn(), pause: vi.fn(), play: vi.fn().mockResolvedValue(undefined),
  } as unknown as HTMLVideoElement
}

function session() {
  const videos: HTMLVideoElement[] = []
  vi.stubGlobal('document', {
    createElement: () => Object.assign(new EventTarget(), {
      paused: false, muted: false, readyState: 3, volume: 1, playbackRate: 1,
      removeAttribute: vi.fn(), setAttribute: vi.fn(), remove: vi.fn(), load: vi.fn(),
      pause() { this.paused = true },
      async play() { this.paused = false },
    }),
  })
  const host = {appendChild(video: HTMLVideoElement) { videos.push(video); return video }}
  const failed = vi.fn()
  const player = roomPlayer(host as unknown as HTMLElement, ['primary'], failed)
  return {player, videos, failed, commit: vi.fn(), reject: vi.fn()}
}

describe('live playback', () => {
  beforeEach(() => { players.length = 0 })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
  it.each([false, true])('waits for playable frames and preserves current controls, paused=%s', async paused => {
    const {player, videos, failed, commit, reject} = session()
    await vi.dynamicImportSettled()
    players[0].events.ready()
    if (paused) videos[0].pause()
    player.switchTo(['better'], commit, reject)
    await vi.dynamicImportSettled()
    players[1].events.ready()
    expect(videos[1].muted).toBe(true)
    expect(videos[0].remove).not.toHaveBeenCalled()
    expect(players[0].destroyed).toBe(false)
    videos[0].volume = .32
    videos[0].playbackRate = 1.2
    videos[0].muted = paused
    videos[1].dispatchEvent(new Event('canplay'))
    if (!paused) expect(commit).not.toHaveBeenCalled()
    videos[1].dispatchEvent(new Event('playing'))
    expect(commit).toHaveBeenCalledOnce()
    expect(reject).not.toHaveBeenCalled()
    expect(videos[1]).toMatchObject({paused, volume: .32, playbackRate: 1.2, muted: paused})
    expect(players[0].destroyed).toBe(true)
    expect(videos[0].remove).toHaveBeenCalledOnce()
    expect(failed).not.toHaveBeenCalled()
    player.dispose()
    expect(players[1].destroyed).toBe(true)
  })
  it('keeps the current stream on rejection, superseding requests and timeout', async () => {
    const {player, videos, failed, commit, reject} = session()
    await vi.dynamicImportSettled()
    players[0].events.ready()
    player.switchTo(['unavailable'], commit, reject)
    await vi.dynamicImportSettled()
    players[1].events.error('error', {fatal:true})
    expect(reject).toHaveBeenCalledOnce()
    player.switchTo(['slow'], commit, reject)
    await vi.dynamicImportSettled()
    vi.useFakeTimers()
    player.switchTo(['late'], commit, reject)
    expect(players[2].destroyed).toBe(true)
    videos[2].dispatchEvent(new Event('playing'))
    vi.advanceTimersByTime(16000)
    expect(reject).toHaveBeenCalledTimes(2)
    expect(commit).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
    expect(players[0].destroyed).toBe(false)
    expect(videos[0].paused).toBe(false)
    player.dispose()
  })
  it('ignores recoverable errors, switches on fatal errors and releases the source on navigation', async () => {
    const video = media()
    const fail = vi.fn()
    const leave = playRoom(video, ['primary', 'backup'], fail)
    await vi.dynamicImportSettled()
    expect(players[0].source).toEqual('primary')
    players[0].events.error('error', {fatal: false})
    expect(players).toHaveLength(1)
    players[0].events.error('error', {fatal: true})
    expect(players[0].destroyed).toBe(true)
    expect(players[1].source).toEqual('backup')
    players[0].events.ready()
    expect(video.play).not.toHaveBeenCalled()
    players[1].events.ready()
    expect(video.play).toHaveBeenCalledOnce()
    leave()
    expect(players[1].destroyed).toBe(true)
    expect(video.removeAttribute).toHaveBeenCalledWith('src')
    players[1].events.error('error', {fatal: true})
    expect(fail).not.toHaveBeenCalled()
  })

  it('does not start a late import after leaving and stops at the last known URL', async () => {
    const video = media()
    const fail = vi.fn()
    playRoom(video, ['stale'], fail)()
    await vi.dynamicImportSettled()
    expect(players).toHaveLength(0)
    const leave = playRoom(video, ['sole'], fail)
    await vi.dynamicImportSettled()
    players[0].events.error('error', {fatal: true})
    expect(fail).toHaveBeenCalledOnce()
    expect(players).toHaveLength(1)
    leave()
  })
})
