import { describe, expect, it } from 'vitest'
import { byteRange, findSegment, readSidx, selectTrack, type Track } from '../src/dash'
import { localRoute, watchTarget } from '../src/routes'
import { playbackUrl } from '../src/utils'

describe('internal routes', () => {
  it.each([
    ['https://www.bilibili.com/bangumi/play/ss271', 'season', '271'],
    ['https://www.bilibili.com/bangumi/play/ep12345?t=42', 'watch', 'ep12345?t=42'],
    ['https://live.bilibili.com/4567?from=nav', 'room', '4567'],
    ['https://live.bilibili.com/', 'live', ''],
    ['https://space.bilibili.com/222', 'space', '222'],
    ['https://account.bilibili.com/', 'account', ''],
    ['https://t.bilibili.com/', 'following', ''],
    ['https://message.bilibili.com/', 'messages', ''],
    ['https://search.bilibili.com/upuser?keyword=测试', 'upsearch', '测试'],
  ])('%s maps to a client page', (url, page, query) => {
    expect(localRoute(url)).toEqual({page, query})
  })
  it('resumes multi-part and episodic videos by their own IDs', () => {
    const video = {bvid: 'BV1234567890', title: '题', mid: 77, author: 'UP', cover: '', duration: 300, progress: 75}
    expect(watchTarget(localRoute(playbackUrl({...video, part: 5}))!.query))
      .toEqual({bvid: video.bvid, part: 5, start: 75})
    expect(watchTarget(localRoute(playbackUrl({...video, epId: 98}))!.query))
      .toEqual({epId: 98, part: 1, start: 75})
  })
  it('does not use arbitrary jump URLs', () => {
    for (const url of ['javascript:alert(1)', 'file:///z', 'https://example.com/', 'https://live.bilibili.com.evil/1',
      'https://evil@space.bilibili.com/6', 'https://www.bilibili.com/bangumi/play/ep7/inject'])
      expect(localRoute(url)).toBeUndefined()
  })
})

describe('DASH byte ranges', () => {
  function fixture(version: number) {
    const header = version ? 40 : 32
    const count = 3, start = 92, size = header + 12 * count
    const bytes = new ArrayBuffer(start + size)
    const index = {start, end: bytes.byteLength - 1}
    const view = new DataView(bytes, start)
    view.setUint32(0, size)
    view.setUint32(4, 0x73696478)
    view.setUint8(8, version)
    view.setUint32(16, 1000)
    if (version) view.setBigUint64(28, 4_294_967_300n)
    else view.setUint32(24, 4)
    view.setUint16(header-2, count)
    for (let i=0; i<count; ++i) {
      view.setUint32(header + 12*i, 500 + i)
      view.setUint32(header + 12*i + 4, 4500 + i*500)
    }
    return {bytes, index, view}
  }
  it.each([0, 1])('maps time to a random access point in sidx v%d', version => {
    const {bytes, index} = fixture(version)
    const segments = readSidx(bytes, index)
    expect(segments[0].start).toBe(bytes.byteLength + (version ? 4_294_967_300 : 4))
    expect(segments[2].start).toBe(segments[0].start + 1001)
    expect(segments[2].time).toBe(9.5)
    expect(segments[1].end + 1).toBe(segments[2].start)
    expect(findSegment(segments, 4.499)).toBe(0)
    expect(findSegment(segments, 4.5)).toBe(1)
    expect(findSegment(segments, 15)).toBe(2)
  })
  it('rejects oversized or invalid ranges, nested indexes and missing segments', () => {
    for (const r of ['2-1', '0-9999999999', '8-9,3-4']) expect(() => byteRange(r)).toThrow()
    const {bytes, index, view} = fixture(1)
    view.setUint32(40, 0x80000001)
    expect(() => readSidx(bytes, index)).toThrow()
    view.setUint16(38, 50)
    expect(() => readSidx(bytes, index)).toThrow()
  })
  it('honors explicit selection and falls back within the available tracks', () => {
    const rows = [{id: 80, bandwidth: 5000}, {id: 64, bandwidth: 2000}, {id: 32, bandwidth: 500}] as Track[]
    expect(selectTrack(rows, 0, 2200).id).toBe(64)
    expect(selectTrack(rows, 80, 100).id).toBe(80)
    expect(selectTrack(rows, 0, 100).id).toBe(32)
  })
})
