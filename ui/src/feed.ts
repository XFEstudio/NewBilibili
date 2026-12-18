import type { Page, Video } from './types'

export const DEFAULT_RATIO = 75
export const PAGE_SIZE = 20
const MAX_PAGES_PER_SOURCE = 4

export type FeedSource = 'following' | 'discover'
type FetchPage = (source: FeedSource, cursor: string) => Promise<Page<Video>>
export type Filters = { hiddenIds: string[]; blockedCreators: number[]; keywords: string[] }
type Options = {
  loggedIn: boolean
  ratio?: number
  filters?: Partial<Filters>
  followingIds?: number[]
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
    pending: undefined as Promise<FeedSnapshot> | undefined,
  }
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
  private seen = new Set<string>()

  constructor(fetchPage: FetchPage, options: Options) {
    this.fetchPage = fetchPage
    this.loggedIn = options.loggedIn
    this.ratio = clamp(options.ratio ?? DEFAULT_RATIO)
    this.filter = makeFilter(options.filters ?? {})
    this.followingIds = new Set(options.followingIds)
  }

  setRatio(ratio: number) {
    this.ratio = clamp(ratio)
    return this.snapshot()
  }

  setFilters(filters: Partial<Filters>) {
    this.filter = makeFilter(filters)
    return this.snapshot()
  }

  setFollowing(ids: number[]) {
    this.followingIds = new Set(ids)
    return this.snapshot()
  }

  private get percent() {
    return this.loggedIn ? this.ratio : 0
  }

  private pools() {
    const fresh = { following: [] as Card[], discover: [] as Card[] }
    const repeats = { following: [] as Card[], discover: [] as Card[] }
    for (const video of this.batch.videos.values()) {
      if (!this.filter(video)) continue
      const followed = this.loggedIn && (video.followed || (video.mid > 0 &&
        (this.batch.authors.has(video.mid) || this.followingIds.has(video.mid))))
      const pool = this.seen.has(video.bvid) ? repeats : fresh
      pool[followed ? 'following' : 'discover'].push({ ...video, followed })
    }
    return {
      fresh,
      following: fresh.following.concat(repeats.following),
      discover: fresh.discover.concat(repeats.discover),
    }
  }

  snapshot(): FeedSnapshot {
    const { following, discover } = this.pools()
    const { size, pending } = this.batch
    const p = this.percent
    // Use a cumulative quota. Rounding each page independently drifts at e.g. 33%.
    const quota = (length: number) => Math.round(length * p / 100)
    const items: Card[] = []
    let f = 0, d = 0
    while (items.length < size) {
      if (f < quota(items.length + 1)) {
        if (f < following.length) {
          items.push(following[f++])
          continue
        }
        // Preserve the mix by shortening the batch when a small follow pool runs out.
        // An entirely empty follow pool falls back to discovery except at 100%.
        if (f > 0 || p === 100) break
      }
      if (p < 100 && d < discover.length) items.push(discover[d++])
      else if (p > 0 && f < following.length) items.push(following[f++])
      else break
    }
    const moreF = p > 0 && (f < following.length || this.batch.following.cursor !== null)
    const moreD = p < 100 && (d < discover.length || this.batch.discover.cursor !== null)
    const hasMore = moreF || (moreD && (!f || f >= quota(items.length + 1)))
    let notice = ''
    if (!pending && p < 100 && this.batch.discover.failed && !d) {
      notice = f ? '发现视频加载失败，暂时只展示关注投稿。' : '视频加载失败，请稍后重试。'
    } else if (!this.loggedIn) {
      notice = '登录后按关注占比推荐，目前展示发现视频。'
    } else if (!pending && p > 0 && this.batch.following.failed) {
      notice = !f && d ? '关注投稿加载失败，暂时展示发现视频。' : '关注投稿加载失败，请稍后重试。'
    } else if (!pending && !items.length && !hasMore) {
      notice = p === 100 ? '暂无符合条件的关注投稿。' : '暂无符合条件的视频。'
    } else if (!pending && d && !f && quota(size) > 0) {
      notice = '暂无符合条件的关注投稿，目前展示发现视频。'
    } else if (!pending && !items.length && (this.batch.following.visited.size || this.batch.discover.visited.size)) {
      notice = '本批没有符合条件的视频，可继续加载。'
    } else if (!pending && p < 100 && f && f < quota(size)) {
      notice = '关注投稿较少，已按比例减少发现视频。'
    } else if (!pending && f > quota(size)) {
      notice = '发现视频不足，已用关注投稿补充。'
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
    if (!this.batch.pending && this.snapshot().hasMore) this.batch.size += PAGE_SIZE
    return this.fill()
  }

  refresh() {
    for (const item of this.snapshot().items) this.seen.add(item.bvid)
    this.seen = new Set([...this.seen].slice(-PAGE_SIZE * 6))
    this.batch = newBatch()
    return this.fill()
  }

  private async pull(batch: ReturnType<typeof newBatch>) {
    const remaining = { following: MAX_PAGES_PER_SOURCE, discover: MAX_PAGES_PER_SOURCE }
    const available = (source: FeedSource) => remaining[source] > 0 && batch[source].cursor !== null
    while (batch === this.batch) {
      const { fresh, following, discover } = this.pools()
      const target = Math.round(batch.size * this.percent / 100)
      // If discovery is short, prefer filling gaps with followed creators.
      const needF = available('discover') ? target : Math.max(target, batch.size - discover.length)
      const needD = available('following') || following.length ? batch.size - target : batch.size
      const sources: FeedSource[] = []
      if (this.percent > 0 && fresh.following.length < needF && available('following')) sources.push('following')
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
