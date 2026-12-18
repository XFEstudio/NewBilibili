import { describe, expect, it, vi, afterEach } from 'vitest'
import { defaultPrefs, duration, formatCount, parseVideo, playbackUrl, readPrefs } from '../src/utils'

const bvid = 'BV1oxmZz4EPL'
const url = 'https://www.bilibili.com/video/' + bvid + '/'
const video = {bvid, duration: 300, title: '标题', mid: 1, author: 'up', cover: ''}

describe('app routes', () => {
  it('opens video IDs and Bilibili links while dropping tracking parameters', () => {
    expect(parseVideo(bvid)).toBe(url)
    expect(parseVideo(url + '?p=2&t=15&share_source=copy_web')).toBe(url + '?p=2&t=15')
    expect(parseVideo('https://example.org/video/' + bvid)).toBeNull()
    expect(parseVideo('javascript:alert(1)')).toBeNull()
  })
  it('resumes at the correct part, replaying finished videos from the start', () => {
    expect(playbackUrl({...video, progress: 12, part: 4})).toBe(url + '?p=4&t=12')
    expect(playbackUrl({...video, progress: 300})).toBe(url)
    expect(playbackUrl({...video, progress: -1})).toBe(url)
  })
  it('formats long durations and view counts', () => {
    expect(duration(7324)).toEqual('2:02:04')
    expect(formatCount(203001)).toEqual('20.3万')
    expect(formatCount(101000000)).toEqual('1亿')
  })
})

describe('saved preferences', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('preserves 0 and 100 independently for each account', () => {
    const db: Record<string, string> = {one: '{"ratio":0}', two: '{"ratio":100}', bad: '{'}
    vi.stubGlobal('localStorage', {getItem: (key: string) => db[key]})
    expect(readPrefs('one').ratio).toBe(0)
    expect(readPrefs('two').ratio).toBe(100)
    expect(readPrefs('bad')).toEqual(defaultPrefs())
    expect(readPrefs('new').ratio).toBe(75)
  })
})
