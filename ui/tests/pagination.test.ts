import {afterEach, describe, expect, it, vi} from 'vitest'
import {Feed} from '../src/feed'
import {observePageEnd, PageTrail, resolveFolderId} from '../src/pagination'
import type {Video} from '../src/types'

function scrollContainer() {
  const main = {}
  let hidden = false
  const marker = {
    isConnected: true,
    closest: (selector: string) => selector === 'main' ? main : hidden ? {} : null,
  } as HTMLElement
  let notify!: (visible: boolean) => void
  const disconnect = vi.fn()
  const observe = vi.fn()
  const configure = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit) {
      configure(options)
      notify = visible => callback([{isIntersecting: visible} as IntersectionObserverEntry], this as unknown as IntersectionObserver)
    }
    disconnect = disconnect
    observe = observe
  })
  return {main, marker, configure, observe, disconnect, notify: (nearEnd: boolean) => notify(nearEnd), hide: () => { hidden = true }}
}

afterEach(() => { vi.unstubAllGlobals() })

describe('automatic pagination', () => {
  it('continues with the implicit first favorite folder or the selected folder after refresh', () => {
    const folders = [{id: 31, title: '默认', count: 45}, {id: 42, title: '收藏', count: 10}]
    expect(resolveFolderId(folders, 0)).toBe(31)
    expect(resolveFolderId(folders, 42)).toBe(42)
    expect(resolveFolderId(folders.slice(0, 1), 42)).toBe(31)
    expect(resolveFolderId([], 42)).toBe(0)
  })

  it('prefetches once near the bottom of main, rechecking after each completed page', () => {
    const container = scrollContainer()
    const load = vi.fn()
    observePageEnd(container.marker, load)
    expect(container.configure).toHaveBeenCalledWith({root: container.main, rootMargin: '0px 0px 360px 0px'})
    expect(container.observe).toHaveBeenCalledWith(container.marker)
    container.notify(false)
    expect(load).not.toHaveBeenCalled()
    container.notify(true)
    container.notify(true)
    expect(load).toHaveBeenCalledTimes(1)
    expect(container.disconnect).toHaveBeenCalledTimes(1)

    // The new sentinel is still visible if a short page hasn't filled the viewport.
    observePageEnd(container.marker, load)
    container.notify(true)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('discards queued callbacks when the view was hidden, refreshed or unmounted', () => {
    const container = scrollContainer()
    const load = vi.fn()
    const stop = observePageEnd(container.marker, load)
    stop?.()
    container.notify(true)
    observePageEnd(container.marker, load)
    container.hide()
    container.notify(true)
    expect(load).not.toHaveBeenCalled()
  })

  it('appends distinct entries and stops on repeated cursors', () => {
    const trail = new PageTrail()
    const key = (id: number) => id
    const first = trail.append('', [], {items: [1, 1, 2], next: 'a'}, key)
    const second = trail.append(first.next, first.items, {items: [], next: 'b'}, key)
    const third = trail.append(second.next, second.items, {items: [2, 3], next: 'a'}, key)
    expect(second.next).toBe('b')
    expect(third).toEqual({items: [1, 2, 3], next: '', stalled: false})
  })

  it('bounds consecutive empty or duplicate pages, retaining the cursor for a manual retry', () => {
    const trail = new PageTrail()
    const key = (id: number) => id
    for (let n = 0; n < 4; n++) {
      const page = trail.append(String(n), [1], {items: n % 2 ? [1] : [], next: String(n + 1)}, key)
      expect(page.stalled).toBe(n === 3)
      expect(page.next).toBe(String(n + 1))
    }
    expect(trail.append('4', [1], {items: [2], next: '5'}, key)).toEqual({items: [1, 2], next: '5', stalled: false})
  })

  it('leaves existing recommendations in place when a new page fails and can retry the same quota', async () => {
    const cards = (offset: number): Video[] => Array.from({length: 20}, (_, i) => ({
      mid: offset + i, bvid: 'BV' + (offset + i), author: 'UP', title: '视频', cover: '', duration: 1,
    }))
    const fetch = vi.fn()
      .mockResolvedValueOnce({items: cards(1), next: '2'})
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce({items: cards(21), next: '3'})
    const feed = new Feed(fetch, {loggedIn: false})
    const first = await feed.fill()
    const failed = await feed.loadMore()
    expect(failed.items).toEqual(first.items)
    expect(failed.notice).toContain('失败')
    expect(failed.hasMore).toBe(true)
    const retried = await feed.fill()
    expect(retried.items).toHaveLength(40)
    expect(retried.notice).toBe('')
    expect(fetch.mock.calls.map(args => args[1])).toEqual(['', '2', '2'])
  })

  it('stops automatic feed paging when the service provides only duplicates', async () => {
    let cursor = 0
    const fetch = vi.fn(async () => ({
      items: [{mid: 1, bvid: 'BV1', author: 'UP', title: '视频', cover: '', duration: 1}],
      next: String(++cursor),
    }))
    const feed = new Feed(fetch, {loggedIn: false})
    const first = await feed.fill()
    expect(first.items).toHaveLength(1)
    const next = await feed.loadMore()
    expect(next.items).toEqual(first.items)
    expect(next.notice).toContain('没有新视频')
    expect(fetch).toHaveBeenCalledTimes(8)
  })

  it('unblocks automatic paging after moving the ratio away from a failed source', async () => {
    const feed = new Feed(async (source, cursor) => {
      if (source === 'following') throw new Error('offline')
      const offset = Number(cursor)
      return {
        items: Array.from({length: 20}, (_, i) => ({
          mid: offset + i, bvid: 'BV' + (offset + i), title: '视频', author: 'UP', cover: '', duration: 2,
        })),
        next: String(offset + 20),
      }
    }, {loggedIn: true})
    expect((await feed.fill()).notice).toContain('失败')
    expect(feed.setRatio(1).notice).toBe('')
    expect((await feed.loadMore()).items).toHaveLength(40)
  })
})
