import { describe, expect, it, vi } from 'vitest'
import { Feed, type FeedSource, PAGE_SIZE } from '../src/feed'
import type { Page, Video } from '../src/types'

function card(mid: number, options: Partial<Video> = {}): Video {
  return { bvid: 'BV' + mid, mid, author: 'UP' + mid, title: '视频' + mid, cover: '', duration: 60, ...options }
}

function videos(start: number, count: number) {
  return Array.from({ length: count }, (_, i) => card(start + i))
}

async function pages(source: FeedSource, cursor: string): Promise<Page<Video>> {
  const offset = Number(cursor)
  return {
    items: videos((source === 'following' ? 1 : 10001) + offset, PAGE_SIZE),
    next: String(offset + PAGE_SIZE),
  }
}

const signedIn = { loggedIn: true }

describe('personalized recommendations', () => {
  it('defaults to 75%, evenly interleaved and stable across pagination', async () => {
    const feed = new Feed(pages, signedIn)
    const first = await feed.fill()
    expect(first.ratio).toBe(75)
    expect(first.followCount).toBe(15)
    expect(first.notice).toBe('')
    expect(first.items.map(v => v.followed)).toEqual(Array(5).fill([true, true, false, true]).flat())
    const next = await feed.loadMore()
    expect(next.items).toHaveLength(40)
    expect(next.items.slice(0, 20)).toEqual(first.items)
    expect(next.followCount).toBe(30)
    expect(new Set(next.items.map(v => v.bvid)).size).toBe(40)
  })

  it('uses cumulative rounding even at non-integral per-page targets', async () => {
    const feed = new Feed(pages, { ...signedIn, ratio: 33 })
    const result = [await feed.fill(), await feed.loadMore(), await feed.loadMore()]
    expect(result.map(r => r.followCount)).toEqual([7, 13, 20])
    expect(result[2].items).toHaveLength(60)
  })

  it('keeps every integer ratio on target with 12-item upstream pages', async () => {
    for (let ratio = 0; ratio <= 100; ratio++) {
      const feed = new Feed(async (source, cursor) => {
        const first = Number(cursor)
        return { items: videos((source === 'following' ? 1 : 10001) + first, 12), next: String(first + 12) }
      }, { ...signedIn, ratio })
      for (let page = 1; page <= 5; page++) {
        const result = await (page === 1 ? feed.fill() : feed.loadMore())
        expect(result.items).toHaveLength(page * PAGE_SIZE)
        expect(result.followCount).toBe(Math.round(page * PAGE_SIZE * ratio / 100))
      }
    }
  })

  it('adjusts the mix immediately and clamps invalid settings', async () => {
    const fetch = vi.fn(pages)
    const feed = new Feed(fetch, signedIn)
    await feed.fill()
    expect(feed.setRatio(25).followCount).toBe(5)
    expect(feed.setRatio(1e6).followCount).toBe(20)
    expect(feed.setRatio(-1).followCount).toBe(0)
    expect(feed.setRatio(Number.NaN).ratio).toBe(75)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('never fetches the private stream as a guest, and preserves the saved setting', async () => {
    const fetch = vi.fn(pages)
    const result = await new Feed(fetch, { loggedIn: false, ratio: 100 }).fill()
    expect(fetch.mock.calls).toEqual([['discover', '']])
    expect(result.ratio).toBe(100)
    expect(result.followCount).toBe(0)
    expect(result.items).toHaveLength(20)
    expect(result.notice).toBe('')
  })

  it('deduplicates and reclassifies known creators even when discovery lists them', async () => {
    const feed = new Feed(async source => ({
      items: source === 'following' ? [card(1)] :
        [card(1), card(1, { bvid: 'BVextra' }), card(2, { followed: true }), card(3), card(4)],
    }), { ...signedIn, followingIds: [3] })
    const { items, followCount } = await feed.fill()
    expect(items).toHaveLength(5)
    expect(followCount).toBe(4)
    expect(feed.setRatio(0).items.map(v => v.mid)).toEqual([4])
    expect(feed.setFollowing([3, 4]).items).toHaveLength(0)
    expect(feed.setFollowing([]).items.map(v => v.mid)).toEqual([3, 4])
  })

  it('applies ad, not-interested, blocked-author and normalized text filters before mixing', async () => {
    const items = [
      card(1, { isAd: true }), card(2, { bvid: '' }), card(3), card(4),
      card(5, { title: 'ＴＥＳＴ' }), card(6, { author: 'XX直播' }), card(7),
    ]
    const feed = new Feed(async () => ({ items }), {
      ...signedIn, ratio: 0,
      filters: { hiddenIds: ['BV3'], blockedCreators: [4], keywords: [' test ', '直播', ' '] },
    })
    const result = await feed.fill()
    expect(result.items.map(v => v.mid)).toEqual([7])
    expect(result.hasMore).toBe(false)
    expect(feed.setFilters({}).items.map(v => v.mid)).toEqual([3, 4, 5, 6, 7])
  })

  it('shortens the feed rather than drowning a small following pool in discovery', async () => {
    const feed = new Feed(async source => ({
      items: source === 'following' ? videos(1, 6) : videos(100, 20),
    }), signedIn)
    const result = await feed.fill()
    expect(result.followCount).toBe(6)
    expect(result.items).toHaveLength(8)
    expect(result.hasMore).toBe(false)
    expect(result.notice).toBe('')
  })

  it('keeps short supply off the homepage and respects the strict 100% setting', async () => {
    const feed = new Feed(async source => ({
      items: source === 'following' ? [] : videos(100, 20),
    }), signedIn)
    const result = await feed.fill()
    expect(result.items).toHaveLength(20)
    expect(result.notice).toBe('')
    expect(feed.setRatio(100).items).toEqual([])
    const empty = await feed.fill()
    expect(empty.hasMore).toBe(false)
    expect(empty.notice).toContain('暂无')
  })

  it('retries a failed page on demand without discarding the healthy source', async () => {
    let fail = true
    const fetch = vi.fn(async (source: FeedSource, cursor: string) => {
      if (source === 'following' && fail) throw Error('temporary')
      return pages(source, cursor)
    })
    const feed = new Feed(fetch, signedIn)
    const partial = await feed.fill()
    expect(partial.notice).toContain('失败')
    expect(partial.items).toHaveLength(20)
    fail = false
    const recovered = await feed.fill()
    expect(recovered.notice).toBe('')
    expect(recovered.followCount).toBe(15)
    expect(fetch.mock.calls).toEqual([['following', ''], ['discover', ''], ['following', '']])
  })

  it('backfills missing discovery with followed cards', async () => {
    const feed = new Feed(async (source, cursor) => {
      if (source === 'discover') return { items: [] }
      return { items: videos(cursor ? 16 : 1, 15), next: cursor ? null : 'next' }
    }, signedIn)
    const result = await feed.fill()
    expect(result.followCount).toBe(20)
    expect(result.notice).toBe('')
  })

  it('also handles synchronous bridge errors and does not expose their contents', async () => {
    const feed = new Feed(() => { throw Error('internal') }, signedIn)
    const result = await feed.fill()
    expect(result.loading).toBe(false)
    expect(result.notice).toContain('失败')
    expect(result.notice).not.toContain('internal')
    expect(result.hasMore).toBe(true)
  })

  it('bounds reads on endless filtered pages and stops on cursor cycles', async () => {
    const endless = vi.fn(async (_source: FeedSource, cursor: string) => ({
      items: [card(1, { isAd: true })], next: String(Number(cursor) + 1),
    }))
    expect((await new Feed(endless, { ...signedIn, ratio: 100 }).fill()).hasMore).toBe(true)
    expect(endless).toHaveBeenCalledTimes(4)
    const cycle = vi.fn(async (_source: FeedSource, cursor: string) => ({
      items: [], next: cursor === 'b' ? 'a' : 'b',
    }))
    expect((await new Feed(cycle, { ...signedIn, ratio: 0 }).fill()).hasMore).toBe(false)
    expect(cycle).toHaveBeenCalledTimes(3)
  })

  it('coalesces calls, follows an in-flight slider change and ignores stale refreshes', async () => {
    let release!: (page: Page<Video>) => void
    const slow = new Promise<Page<Video>>(resolve => { release = resolve })
    const fetch = vi.fn(pages).mockImplementationOnce(() => slow)
    const feed = new Feed(fetch, { ...signedIn, ratio: 100 })
    const pending = feed.fill()
    expect(feed.loadMore()).toBe(pending)
    await Promise.resolve()
    expect(feed.setRatio(0).loading).toBe(true)
    release({ items: [card(1)] })
    expect((await pending).followCount).toBe(0)
    expect(fetch.mock.calls).toEqual([['following', ''], ['discover', '']])

    fetch.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const stale = feed.refresh()
    await Promise.resolve()
    const fresh = await feed.refresh()
    release({ items: [card(99)] })
    expect(await stale).toEqual(fresh)
    expect(feed.snapshot()).toEqual(fresh)
  })

  it('prefers unseen items on refresh, retaining repeats only when necessary', async () => {
    const feed = new Feed(pages, signedIn)
    const first = new Set((await feed.fill()).items.map(v => v.bvid))
    const next = await feed.refresh()
    expect(next.items).toHaveLength(20)
    expect(next.items.some(v => first.has(v.bvid))).toBe(false)
    const finite = new Feed(async () => ({ items: [card(1)] }), { ...signedIn, ratio: 100 })
    await finite.fill()
    expect((await finite.refresh()).items.map(v => v.mid)).toEqual([1])
  })
})
