import type { Creator, Folder, Page, Profile, Source, Video } from './types'

interface Bridge {
  postMessage(message: unknown): void
  addEventListener(type: 'message', handler: (event: MessageEvent) => void): void
}
const host = (window as Window & { chrome?: { webview?: Bridge } }).chrome?.webview
let sequence = 0
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number }>()
const events = new EventTarget()

host?.addEventListener('message', ({data}) => {
  if (data.event) {
    events.dispatchEvent(new Event(data.event))
    return
  }
  const request = pending.get(data.id)
  if (!request) return
  pending.delete(data.id)
  clearTimeout(request.timer)
  if (data.error) request.reject(new Error(data.error))
  else request.resolve(data.result)
})

function request<T>(method: string, params: object = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!host) return reject(new Error('请在 NewBilibili 桌面客户端中打开。'))
    const id = ++sequence
    const timer = window.setTimeout(() => {
      pending.delete(id)
      reject(new Error(method === 'later' ? '操作结果未确认，请刷新稍后再看列表。' : '请求超时，请检查网络连接。'))
    }, method === 'later' ? 35_000 : 25_000)
    pending.set(id, {resolve: result => resolve(result as T), reject, timer})
    host.postMessage({id, method, params})
  })
}

export const api = {
  isMaximized: () => request<boolean>('windowState'),
  windowCommand: (action: 'minimize' | 'toggleMaximize' | 'close') => request<boolean>(action),
  profile: () => request<Profile>('profile'),
  startLogin: (attempt: string) => request<string>('startLogin', {attempt}),
  pollLogin: (attempt: string) => request<'waiting' | 'scanned' | 'expired' | 'confirmed'>('pollLogin', {attempt}),
  cancelLogin: (attempt: string) => request<boolean>('cancelLogin', {attempt}),
  logout: () => request<boolean>('logout'),
  theme: (dark: boolean) => request<boolean>('theme', {dark}),
  open: (url: string, external = false) => request<boolean>(external ? 'external' : 'open', {url}),
  later: (bvid: string, add: boolean) => request<boolean>('later', {bvid, add}),
  videos: (source: Source, cursor = '', query = '', id = 0) =>
    request<Page<Video>>('videos', {source, cursor, query, id}),
  folders: (mid: number) => request<Folder[]>('folders', {mid}),
  following: (mid: number, cursor = '') => request<Page<Creator>>('following', {mid, cursor}),
  on(name: 'authChanged' | 'siteClosed' | 'windowState', callback: () => void) {
    events.addEventListener(name, callback)
    return () => events.removeEventListener(name, callback)
  },
}
