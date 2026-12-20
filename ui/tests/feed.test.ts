import { afterEach, describe, expect, it, vi } from 'vitest'
import { Feed, FeedHistory, type FeedSource, PAGE_SIZE } from '../src/feed'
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
afterEach(() => { vi.unstubAllGlobals() })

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
    expect(items).toHaveLength(4)
    expect(new Set(items.map(v => v.mid)).size).toBe(4)
    expect(followCount).toBe(3)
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

  it('does not recycle impressions to fill an exhausted feed', async () => {
    const feed = new Feed(pages, signedIn)
    const first = new Set((await feed.fill()).items.map(v => v.bvid))
    const next = await feed.refresh()
    expect(next.items).toHaveLength(20)
    expect(next.items.some(v => first.has(v.bvid))).toBe(false)
    const finite = new Feed(async () => ({ items: [card(1)] }), { ...signedIn, ratio: 100 })
    await finite.fill()
    expect((await finite.refresh()).items).toEqual([])
  })

  it('holds the old order during pagination and rotates new creators ahead of recent ones', async () => {
    const uploads = (mid: number, count: number) =>
      Array.from({length: count}, (_, i) => card(mid, {bvid: 'BV' + mid + 'x' + i}))
    const fetch = vi.fn(async (source: FeedSource, cursor: string) => {
      if (source === 'discover') return {items: videos(1000, 20)}
      if (!cursor) return {items: [...videos(1, 15), ...uploads(15, 5)], next: '2'}
      if (cursor === '2') return {items: [card(15), ...uploads(14, 12)], next: '3'}
      return {items: [...uploads(20, 4), ...uploads(21, 4), ...videos(22, 8)], next: '4'}
    })
    const feed = new Feed(fetch, signedIn)
    const first = await feed.fill()
    const loading = feed.loadMore()
    expect(feed.snapshot().items).toEqual(first.items)
    const second = await loading
    expect(second.items.slice(0, 20)).toEqual(first.items)
    expect(second.followCount).toBe(29) // The 30th subscription would repeat the same author within 12 slots.
    expect(new Set(second.items.map(v => v.bvid)).size).toBe(40)
    const authors = second.items.slice(20).filter(v => v.followed).map(v => v.mid)
    expect(authors.slice(0, 10)).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28, 29])
    expect(new Set(authors.slice(0,12)).size).toBe(12)
    expect(fetch.mock.calls).toEqual([['following', ''], ['discover', ''], ['following', '2'], ['following', '3'], ['following', '4']])
  })

  it('keeps the same BV prefix when a discovery creator turns out to be followed', async () => {
    const feed = new Feed(async (source, cursor) => {
      if (source === 'discover') return {items: videos(100, 20)}
      if (!cursor) return {items: videos(1, 15), next: '2'}
      return {items: [card(100), ...videos(16, 20)]}
    }, signedIn)
    const first = await feed.fill()
    const second = await feed.loadMore()
    expect(second.items.slice(0, 20).map(v => v.bvid)).toEqual(first.items.map(v => v.bvid))
    expect(second.items.filter(v => v.mid === 100)).toMatchObject([{followed: true}])
    expect(second.followCount).toBe(30)
    expect(second.items).toHaveLength(40)
  })

  it('paces a dominant creator across page boundaries and bounds lookahead', async () => {
    const fetch = vi.fn(async (source: FeedSource, cursor: string) => {
      const page = await pages(source, cursor)
      if (source === 'following') page.items.forEach(v => { v.mid = 1 })
      return page
    })
    const feed = new Feed(fetch, signedIn)
    await feed.fill()
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(5)
    const result = await feed.loadMore()
    expect(result.items.length).toBeGreaterThan(20)
    for (let i = 0; i < result.items.length; i++) {
      expect(result.items.slice(i, i+12).filter(v => v.mid === 1).length).toBeLessThanOrEqual(1)
    }
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(10)
    const strict = new Feed(fetch, {...signedIn, ratio:100})
    expect((await strict.fill()).items).toHaveLength(1)
  })

  it('looks past a full page of the same creator for enough distinct subscriptions', async () => {
    const feed = new Feed(async (source, cursor) => source === 'following' && !cursor ?
      {items: videos(1, 50).map(v => ({...v,mid:1})),next:'50'} : pages(source, cursor), signedIn)
    const result = await feed.fill()
    expect(result.followCount).toBe(15)
    expect(new Set(result.items.map(v => v.mid)).size).toBe(20)
  })
})

describe('recommendation impressions', () => {
  function storage() {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    })
    return store
  }

  it('records visible cards only, ignoring prefetch, hidden windows and stale observers', async () => {
    storage()
    const doc = Object.assign(new EventTarget(), {hidden: false})
    vi.stubGlobal('document', doc)
    const cards = [{}, {}, {}, {}] as Element[]
    const home = {querySelectorAll: () => cards, closest: () => null} as unknown as HTMLElement
    let notify!: (index: number, fraction: number) => void
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: IntersectionObserverCallback) {
        notify = (index, fraction) => cb([{target: cards[index], isIntersecting: fraction > 0,
          intersectionRatio: fraction} as IntersectionObserverEntry], this as unknown as IntersectionObserver)
      }
      disconnect() {}
      observe() {}
      unobserve() {}
    })
    const history = new FeedHistory(1)
    const feed = new Feed(pages, {...signedIn, history, ratio: 100})
    const first = await feed.fill()
    const stop = history.observe(home, first.items)
    notify(0, .5)
    notify(1, .1)
    doc.hidden = true
    notify(2, 1)
    stop?.()
    doc.hidden = false
    notify(3, 1)
    expect(new FeedHistory(1).startBatch()).toEqual(['BV1'])
    expect(feed.snapshot().items).toEqual(first.items)
    expect((await feed.refresh()).items.slice(0, 3).map(v => v.mid)).toEqual([2, 3, 4])
  })

  it('remembers both pools for seven days per account, including legacy IDs', async () => {
    const store = storage()
    const now = vi.spyOn(Date, 'now').mockReturnValue(2_000_000_000_000)
    try {
      store.set('feed.shown.42', JSON.stringify(['BV9999']))
      const history = new FeedHistory(42)
      history.record(videos(1, 140).map(v => ({...v, followed: true})))
      history.record([card(141)])
      new FeedHistory(0).record([card(142)])
      now.mockReturnValue(2_000_086_400_000)
      const saved = new FeedHistory(42).startBatch()
      expect(saved).toHaveLength(142)
      expect(saved[0]).toBe('BV9999')
      expect(new FeedHistory(43).startBatch()).toEqual([])
      expect(new FeedHistory(0).startBatch()).toEqual(['BV142'])
      const feed = new Feed(async () => ({items: [card(140), card(21), card(141), card(200)]}),
        {...signedIn, ratio: 100, history: new FeedHistory(42)})
      expect((await feed.fill()).items.map(v => v.mid)).toEqual([200])
      now.mockReturnValue(2_000_604_800_000)
      expect(new FeedHistory(42).startBatch()).toEqual([])
    } finally { now.mockRestore() }
  })

  it('keeps in-session preferences when local storage is inaccessible', () => {
    const blocked = () => { throw Error('storage disabled') }
    vi.stubGlobal('localStorage', {getItem: blocked, setItem: blocked})
    const history = new FeedHistory(123)
    history.record([card(1, {followed: true})])
    expect(history.startBatch()).toEqual(['BV1'])
  })
})
