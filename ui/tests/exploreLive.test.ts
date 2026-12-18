import { beforeEach, describe, expect, it, vi } from 'vitest'
import { playRoom } from '../src/exploreLive'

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

describe('live playback', () => {
  beforeEach(() => { players.length = 0 })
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
