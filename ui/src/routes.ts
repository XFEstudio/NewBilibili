import type { Library } from './Views'
import type { ExplorePage } from './Explore'
import { parseVideo } from './utils'

export type PageName = Library | ExplorePage | 'home' | 'settings' | 'watch'
export type Route = { page: PageName; query: string }
const route = (page: PageName, query = ''): Route => ({page, query})

// Turn known Bilibili identifiers into local screens. Never navigate the document.
export function localRoute(raw: string): Route | undefined {
  const video = parseVideo(raw)
  if (video) return route('watch', video)
  let url: URL
  try { url = new URL(raw) } catch { return }
  if (!['https:', 'http:'].includes(url.protocol) || url.port || url.username || url.password) return
  const path = url.pathname.replace(/\/$/, '')
  const positive = /^\/([1-9]\d{0,15})$/.exec(path)?.[1]
  switch (url.hostname) {
    case 'live.bilibili.com': return positive ? route('room', positive) : !path ? route('live') : undefined
    case 'space.bilibili.com': return positive ? route('space', positive) : undefined
    case 't.bilibili.com': return route('following')
    case 'account.bilibili.com': return route('account')
    case 'message.bilibili.com': return route('messages')
    case 'search.bilibili.com': return route(path === '/upuser' ? 'upsearch' : 'search', url.searchParams.get('keyword') ?? '')
    case 'm.bilibili.com':
    case 'www.bilibili.com':
    case 'bilibili.com': {
      if (path === '/bangumi') return route('bangumi')
      const id = /^\/bangumi\/play\/(ep|ss)([1-9]\d{0,13})$/.exec(path)
      if (id) {
        const time = url.searchParams.get('t') ?? ''
        return id[1] === 'ss' ? route('season', id[2]) : route('watch', 'ep' + id[2] + (/^\d{1,8}$/.test(time) ? '?t=' + time : ''))
      }
    }
  }
}

export function watchTarget(query: string) {
  const episode = /^ep(\d+)(?:\?t=(\d+))?$/.exec(query)
  if (episode) return {epId: Number(episode[1]), part: 1, start: Number(episode[2]) || 0}
  const url = new URL(query)
  return {bvid: url.pathname.split('/')[2], part: Number(url.searchParams.get('p')) || 1,
    start: Number(url.searchParams.get('t')) || 0}
}
