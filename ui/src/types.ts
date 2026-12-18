export interface Video {
  bvid: string
  title: string
  cover: string
  mid: number
  author: string
  duration: number
  views?: number | null
  danmaku?: number | null
  published?: number | null
  followed?: boolean
  progress?: number | null
  part?: number | null
  epId?: number | null
  avatar?: string | null
  category?: string | null
  isAd?: boolean
}
export type Profile = { loggedIn: boolean; mid: number; name: string; avatar: string; level: number }
export type Folder = { id: number; title: string; count: number }
export type Creator = { mid: number; name: string; avatar: string }
export type Page<T> = { items: T[]; next?: string | null }
export type Source = 'following' | 'discover' | 'popular' | 'rank' | 'search' | 'history' | 'later' | 'favorites'
