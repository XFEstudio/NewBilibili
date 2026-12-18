import type { Video } from './types'
import { DEFAULT_RATIO, type Filters } from './feed'

export function formatCount(n: number) {
  const unit = n >= 1e8 ? 1e8 : n >= 1e4 ? 1e4 : 1
  return unit === 1 ? String(n) : Number((n / unit).toFixed(1)) + (unit === 1e8 ? '亿' : '万')
}

export function duration(n: number) {
  const pad = (v: number) => String(v).padStart(2, '0')
  return (n >= 3600 ? Math.floor(n / 3600) + ':' : '') + pad(Math.floor(n / 60) % 60) + ':' + pad(n % 60)
}

export function age(seconds: number) {
  const delta = Math.max(0, Math.floor(Date.now() / 1000 - seconds))
  if (delta < 60) return '刚刚'
  if (delta < 3600) return Math.floor(delta / 60) + '分钟前'
  if (delta < 86400) return Math.floor(delta / 3600) + '小时前'
  if (delta < 86400 * 7) return Math.floor(delta / 86400) + '天前'
  const date = new Date(seconds * 1000)
  const year = date.getFullYear()
  return (year === new Date().getFullYear() ? '' : year + '-') + (date.getMonth() + 1) + '-' + date.getDate()
}

export const spaceUrl = (mid: number) => 'https://space.bilibili.com/' + mid
export const videoUrl = (bvid: string) => 'https://www.bilibili.com/video/' + bvid + '/'
export function playbackUrl(v: Video) {
  const t = v.progress ?? 0
  const url = new URL(v.epId ? 'https://www.bilibili.com/bangumi/play/ep' + v.epId : videoUrl(v.bvid))
  if (v.part && v.part > 1) url.searchParams.set('p', String(v.part))
  if (t > 0 && t < v.duration) url.searchParams.set('t', String(t))
  return url.toString()
}

export function parseVideo(text: string) {
  const match = /^(?:https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/)?(BV[a-zA-Z0-9]{10})(?:[/?#].*)?$/i.exec(text)
  if (!match) return null
  const url = new URL(videoUrl('BV' + match[1].slice(2)))
  const params = new URLSearchParams(text.split('?')[1])
  for (const field of ['p', 't']) {
    const value = params.get(field)
    if (value && /^\d{1,8}$/.test(value)) url.searchParams.set(field, value)
  }
  return url.toString()
}

export type Prefs = Filters & { ratio: number; names: Record<string, string> }
export const defaultPrefs = (): Prefs => ({
  ratio: DEFAULT_RATIO, hiddenIds: [], blockedCreators: [], keywords: [], names: {},
})
export function readPrefs(key: string): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
    const prefs = defaultPrefs()
    if (Number.isInteger(saved.ratio) && saved.ratio >= 0 && saved.ratio <= 100) prefs.ratio = saved.ratio
    if (Array.isArray(saved.hiddenIds)) prefs.hiddenIds = saved.hiddenIds.filter((v: unknown) => typeof v === 'string')
    if (Array.isArray(saved.blockedCreators)) prefs.blockedCreators = saved.blockedCreators.filter(Number.isSafeInteger)
    if (Array.isArray(saved.keywords)) prefs.keywords = saved.keywords.filter((v: unknown) => typeof v === 'string')
    if (saved.names && typeof saved.names === 'object') prefs.names = saved.names
    return prefs
  } catch { return defaultPrefs() }
}

export function thumbnail(url: string, avatar = false) {
  if (!url) return ''
  return url + (avatar ? '@80w_80h_1c.webp' : '@640w_360h_1c.webp')
}
