import type { Page, Video } from './types'

export const DEFAULT_RATIO = 75
export const PAGE_SIZE = 20
const MAX_PAGES_PER_SOURCE = 4
const RECENT_LIMIT = PAGE_SIZE * 6

export type FeedSource = 'following' | 'discover'
type FetchPage = (source: FeedSource, cursor: string) => Promise<Page<Video>>
export type Filters = { hiddenIds: string[]; blockedCreators: number[]; keywords: string[] }
type Options = {
  loggedIn: boolean
  ratio?: number
  filters?: Partial<Filters>
  followingIds?: number[]
  history?: FeedHistory
}
type Card = Video & { followed: boolean }
export type FeedSnapshot = {
  items: Card[]
  ratio: number
  followCount: number
  hasMore: boolean
  loading: boolean
  notice: string
}

function stream() {
  return { cursor: '' as string | null, visited: new Set<string>(), failed: false }
}

function newBatch() {
  return {
    following: stream(),
    discover: stream(),
    videos: new Map<string, Card>(),
    authors: new Set<number>(),
    size: PAGE_SIZE,
    pinned: [] as string[],
    pending: undefined as Promise<FeedSnapshot> | undefined,
  }
}

/** Keep discovery history in memory. Only followed video IDs are saved per account. */
export class FeedHistory {
  private readonly key: string
  private readonly following = new Set<string>()
  private readonly discover = new Set<string>()
  private readonly shown = new Set<string>()

  constructor(account: number) {
    this.key = account > 0 ? 'feed.shown.' + account : ''
    if (!this.key) return
    try {
      const saved = JSON.parse(localStorage.getItem(this.key) ?? '[]')
      if (Array.isArray(saved)) for (const id of saved.slice(-RECENT_LIMIT)) {
        if (typeof id === 'string' && /^BV[a-zA-Z0-9]{1,30}$/.test(id)) this.following.add(id)
      }
    } catch { /* A missing or unavailable store leaves the in-memory list usable. */ }
  }

  record(items: Video[]) {
    let save = false
    for (const item of items) {
      if (this.shown.has(item.bvid)) continue
      this.shown.add(item.bvid)
      const recent = item.followed ? this.following : this.discover
      recent.delete(item.bvid)
      recent.add(item.bvid)
      if (recent.size > RECENT_LIMIT) recent.delete(recent.values().next().value!)
      if (item.followed) save = true
    }
    if (save && this.key) {
      try { localStorage.setItem(this.key, JSON.stringify([...this.following])) }
      catch { /* The current session can still avoid repeats. */ }
    }
  }

  // The page-end observer preloads below the screen. Only count cards that
  // actually enter the visible portion of the scroll container.
  observe(home: HTMLElement, items: Video[]) {
    const cards = new Map<Element, Video>()
    home.querySelectorAll('.cards > .video-card').forEach((element, i) => {
      if (items[i] && !this.shown.has(items[i].bvid)) cards.set(element, items[i])
    })
    if (!cards.size) return
    const observer = new IntersectionObserver(entries => {
      if (document.hidden) return
      const seen: Video[] = []
      for (const entry of entries) {
        const video = cards.get(entry.target)
        if (!video || !entry.isIntersecting || entry.intersectionRatio < .25) continue
        observer.unobserve(entry.target)
        cards.delete(entry.target)
        seen.push(video)
      }
      if (seen.length) this.record(seen)
    }, {root: home.closest('main'), threshold: .25})
    const update = () => {
      observer.disconnect()
      if (!document.hidden) for (const element of cards.keys()) observer.observe(element)
    }
    update()
    document.addEventListener('visibilitychange', update)
    return () => {
      cards.clear()
      observer.disconnect()
      document.removeEventListener('visibilitychange', update)
    }
  }

  startBatch() {
    this.shown.clear()
    return [...this.following, ...this.discover]
  }
}

// One card per creator per round. Within each round put the least recently
// shown creators first, retaining upstream order when there's no history.
function spread(cards: Card[], previous: Card[]) {
  const last = new Map<number, number>()
  previous.forEach((v, index) => { if (v.followed && v.mid > 0) last.set(v.mid, index) })
  const counts = new Map<number, number>()
  return cards.map(card => {
    const round = counts.get(card.mid) ?? 0
    if (card.mid > 0) counts.set(card.mid, round + 1)
    return {card, round, last: last.get(card.mid) ?? -1}
  }).sort((a, b) => a.round - b.round || a.last - b.last).map(entry => entry.card)
}

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().trim()
const clamp = (n: number) => Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : DEFAULT_RATIO

function makeFilter(filters: Partial<Filters>) {
  const hidden = new Set(filters.hiddenIds)
  const blocked = new Set(filters.blockedCreators)
  const terms = (filters.keywords ?? []).map(normalize).filter(Boolean)
  return (video: Video) => {
    if (hidden.has(video.bvid) || blocked.has(video.mid)) return false
    if (!terms.length) return true
    const text = normalize(video.title + ' ' + video.author)
    return !terms.some(term => text.includes(term))
  }
}

/** One instance per account. The UI can remix cached cards immediately and debounce fill(). */
export class Feed {
  private readonly fetchPage: FetchPage
  private readonly loggedIn: boolean
  private ratio: number
  private filter: (video: Video) => boolean
  private followingIds: Set<number>
  private batch = newBatch()
  private readonly history?: FeedHistory
  private seen: Map<string, number>

  constructor(fetchPage: FetchPage, options: Options) {
    this.fetchPage = fetchPage
    this.loggedIn = options.loggedIn
    this.ratio = clamp(options.ratio ?? DEFAULT_RATIO)
    this.filter = makeFilter(options.filters ?? {})
    this.followingIds = new Set(options.followingIds)
    this.history = options.history
    // Keep ranking stable while the user scrolls. Impressions change the next batch only.
    this.seen = new Map(this.history?.startBatch().map((id, i) => [id, i]))
  }

  setRatio(ratio: number) {
    this.ratio = clamp(ratio)
    this.batch.pinned = []
    return this.snapshot()
  }

  setFilters(filters: Partial<Filters>) {
    this.filter = makeFilter(filters)
    this.batch.pinned = []
    return this.snapshot()
  }

  setFollowing(ids: number[]) {
    this.followingIds = new Set(ids)
    this.batch.pinned = []
    return this.snapshot()
  }

  private get percent() {
    return this.loggedIn ? this.ratio : 0
  }

  private pools() {
    const fresh = { following: [] as Card[], discover: [] as Card[] }
    const repeats = { following: [] as Card[], discover: [] as Card[] }
    const locked = new Map(this.batch.pinned.map((id, i) => [id, i]))
    const pinned: Card[] = []
    for (const video of this.batch.videos.values()) {
      if (!this.filter(video)) continue
      const followed = this.loggedIn && (video.followed || (video.mid > 0 &&
        (this.batch.authors.has(video.mid) || this.followingIds.has(video.mid))))
      const index = locked.get(video.bvid)
      if (index !== undefined) pinned[index] = { ...video, followed }
      else {
        const pool = this.seen.has(video.bvid) ? repeats : fresh
        pool[followed ? 'following' : 'discover'].push({ ...video, followed })
      }
    }
    return { fresh, repeats, pinned: pinned.filter(Boolean) }
  }

  snapshot(): FeedSnapshot {
    const { fresh, repeats, pinned } = this.pools()
    const following = spread(fresh.following, pinned)
    if (repeats.following.length) {
      repeats.following.sort((a, b) => this.seen.get(a.bvid)! - this.seen.get(b.bvid)!)
      following.push(...spread(repeats.following, pinned.concat(following)))
    }
    const discover = fresh.discover.concat(repeats.discover)
    const { pending } = this.batch
    // Don't expose leftover candidates while a more varied page is still loading.
    const size = pending && pinned.length ? pinned.length : this.batch.size
    const p = this.percent
    // Use a cumulative quota. Rounding each page independently drifts at e.g. 33%.
    const quota = (length: number) => Math.round(length * p / 100)
    const items = pinned
    let f = items.filter(item => item.followed).length
    let nextF = 0, nextD = 0
    while (items.length < size) {
      if (f < quota(items.length + 1)) {
        if (nextF < following.length) {
          items.push(following[nextF++])
          f++
          continue
        }
        // Preserve the mix by shortening the batch when a small follow pool runs out.
        // An entirely empty follow pool falls back to discovery except at 100%.
        if (f > 0 || p === 100) break
      }
      if (p < 100 && nextD < discover.length) items.push(discover[nextD++])
      else if (p > 0 && nextF < following.length) {
        items.push(following[nextF++])
        f++
      } else break
    }
    const d = items.length - f
    const moreF = p > 0 && (nextF < following.length || this.batch.following.cursor !== null)
    const moreD = p < 100 && (nextD < discover.length || this.batch.discover.cursor !== null)
    const hasMore = moreF || (moreD && (!f || f >= quota(items.length + 1)))
    let notice = ''
    if (!pending && d < size - quota(size) && this.batch.discover.failed) {
      notice = f && !d ? '发现视频加载失败，暂时只展示关注投稿。' : '发现视频加载失败，请稍后重试。'
    } else if (!pending && f < quota(size) && this.batch.following.failed) {
      notice = !f && d ? '关注投稿加载失败，暂时展示发现视频。' : '关注投稿加载失败，请稍后重试。'
    } else if (!pending && !items.length && !hasMore) {
      notice = p === 100 ? '暂无符合条件的关注投稿。' : '暂无符合条件的视频。'
    } else if (!pending && hasMore && items.length <= this.batch.pinned.length &&
        (this.batch.following.visited.size || this.batch.discover.visited.size)) {
      notice = '连续多页没有新视频，请稍后重试或调整筛选条件。'
    }
    return { items, ratio: this.ratio, followCount: f, hasMore, loading: !!pending, notice }
  }

  fill(): Promise<FeedSnapshot> {
    const batch = this.batch
    // Coalesce concurrent requests. A refresh detaches this batch so a slow response
    // cannot insert cards into the next one or replace its loading state.
    batch.pending ??= Promise.resolve()
      .then(() => this.pull(batch))
      .finally(() => { batch.pending = undefined })
      .then(() => this.snapshot())
    return batch.pending
  }

  loadMore() {
    if (!this.batch.pending) {
      const {items, hasMore} = this.snapshot()
      if (hasMore) {
        this.batch.pinned = items.map(v => v.bvid)
        this.batch.size += PAGE_SIZE
      }
    }
    return this.fill()
  }

  refresh() {
    const recent = this.history?.startBatch() ??
      [...this.seen.keys(), ...this.snapshot().items.map(v => v.bvid)].slice(-RECENT_LIMIT)
    this.seen = new Map(recent.map((id, i) => [id, i]))
    this.batch = newBatch()
    return this.fill()
  }

  private async pull(batch: ReturnType<typeof newBatch>) {
    const remaining = { following: MAX_PAGES_PER_SOURCE, discover: MAX_PAGES_PER_SOURCE }
    const available = (source: FeedSource) => remaining[source] > 0 && batch[source].cursor !== null
    let lookedAhead = false
    while (batch === this.batch) {
      const { fresh, repeats, pinned } = this.pools()
      const f = pinned.filter(v => v.followed).length
      const d = pinned.length - f
      const target = Math.round(batch.size * this.percent / 100)
      // If discovery is short, prefer filling gaps with followed creators.
      const availableD = d + fresh.discover.length + repeats.discover.length
      const availableF = f + fresh.following.length + repeats.following.length
      const needF = (available('discover') ? target : Math.max(target, batch.size - availableD)) - f
      const needD = (available('following') || availableF ? batch.size - target : batch.size) - d
      const sources: FeedSource[] = []
      if (this.percent > 0 && available('following') && needF > 0) {
        if (fresh.following.length < needF) sources.push('following')
        else if (!lookedAhead && pinned.length && fresh.following.length < PAGE_SIZE * 2) {
          // If a handful of creators dominate the next page, try at most one
          // extra page within the same request budget. Never require diversity.
          const recent = new Set(pinned.filter(v => v.followed).slice(-PAGE_SIZE).map(v => v.mid))
          const alternatives = new Set(fresh.following.filter(v => !recent.has(v.mid)).map(v => v.mid))
          if (alternatives.size < needF / 2) {
            lookedAhead = true
            sources.push('following')
          }
        }
      }
      if (this.percent < 100 && fresh.discover.length < needD && available('discover')) sources.push('discover')
      if (!sources.length) return

      const results = await Promise.allSettled(sources.map(async s => this.fetchPage(s, batch[s].cursor!)))
      if (batch !== this.batch) return
      results.forEach((result, index) => {
        const source = sources[index]
        const stream = batch[source]
        stream.failed = result.status === 'rejected'
        if (result.status === 'rejected') {
          // Keep the cursor so an explicit retry can resume the failed page.
          remaining[source] = 0
          return
        }
        remaining[source]--
        stream.visited.add(stream.cursor!)
        const { items, next } = result.value
        stream.cursor = next && !stream.visited.has(next) ? next : null
        for (const video of items) {
          if (!video.bvid?.trim() || video.isAd) continue
          const followed = source === 'following' || video.followed === true
          if (followed && video.mid > 0) batch.authors.add(video.mid)
          if (followed || !batch.videos.has(video.bvid)) {
            batch.videos.set(video.bvid, { ...video, followed })
          }
        }
      })
    }
  }
}
