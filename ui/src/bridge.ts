import type { Creator, Folder, Page, Profile, Source, Video } from './types'

import type { Route } from './routes'

interface Bridge {
  postMessage(message: unknown): void
  addEventListener(type: 'message', handler: (event: MessageEvent) => void): void
}
declare global {
  interface Window {
    newBiliAndroid?: {postMessage(data: string): void}
    newBiliReceive?: (data: unknown) => void
    newBiliBack?: () => void
  }
}
export const phone = typeof window !== 'undefined' && !!window.newBiliAndroid
const android: Bridge = {
  postMessage: data => window.newBiliAndroid!.postMessage(JSON.stringify(data)),
  addEventListener: (_, handle) => { window.newBiliReceive = data => handle(new MessageEvent('message',{data})) }
}
const host = phone ? android : typeof window === 'undefined' ? undefined : (window as Window & { chrome?: { webview?: Bridge } }).chrome?.webview
let sequence = 0
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number }>()
const events = new EventTarget()
let receiveRoute: ((route: Route) => void) | undefined
let queued: Route | undefined

host?.addEventListener('message', ({data}) => {
  if (data.event === 'route' && data.route) {
    if (receiveRoute) receiveRoute(data.route)
    else queued = data.route
    return
  }
  if (data.event) {
    events.dispatchEvent(new CustomEvent(data.event, {detail:data}))
    return
  }
  const request = pending.get(data.id)
  if (!request) return
  pending.delete(data.id)
  clearTimeout(request.timer)
  if (data.error) request.reject(new Error(data.error))
  else request.resolve(data.result)
})

export function request<T>(method: string, params: object = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!host) return reject(new Error('请在 NewBilibili 桌面客户端中打开。'))
    const id = ++sequence
    const posting = ['later', 'like', 'favorite', 'follow', 'coin', 'danmakuLike', 'sendDanmaku', 'liveSend', 'comment', 'commentLike', 'deleteComment', 'blockUser', 'submitReport'].includes(method)
    const timer = window.setTimeout(() => {
      pending.delete(id)
      reject(new Error(posting ? '操作结果未确认，请先刷新查看，避免重复提交。' : '请求超时，请检查网络连接。'))
    }, method === 'downloadVideo' ? 86_400_000 : method === 'saveImage' ? 180_000 : method === 'danmaku' ? 50_000 : method === 'pinTaskbar' ? 120_000 : posting ? 35_000 : 25_000)
    pending.set(id, {resolve: result => resolve(result as T), reject, timer})
    host.postMessage({id, method, params})
  })
}

export const api = {
  downloadProgress(callback: (cid:number, percent:number) => void) {
    events.addEventListener('download', event => {
      const {cid, percent} = (event as CustomEvent).detail
      callback(cid, percent)
    })
  },
  openPlayer: (route: Route) => request<boolean>('openPlayer', route),
  openMain: (route?: Route) => request<boolean>('openMain', route),
  closePlayer: () => request<boolean>('closePlayer'),
  onRoute(callback: (route: Route) => void) {
    receiveRoute = callback
    if (queued) { callback(queued); queued = undefined }
    void request('routeReady').catch(() => {})
    return () => { receiveRoute = undefined }
  },
  isMaximized: () => request<boolean>('windowState'),
  windowCommand: (action: 'minimize' | 'toggleMaximize' | 'close') => request<boolean>(action),
  profile: () => request<Profile>('profile'),
  startLogin: (attempt: string) => request<string>('startLogin', {attempt}),
  pollLogin: (attempt: string) => request<'waiting' | 'scanned' | 'expired' | 'confirmed'>('pollLogin', {attempt}),
  cancelLogin: (attempt: string) => request<boolean>('cancelLogin', {attempt}),
  logout: () => request<boolean>('logout'),
  theme: (dark: boolean) => request<boolean>('theme', {dark}),
  compact: (add: boolean) => request<boolean>('compact', {add}),
  later: (bvid: string, add: boolean) => request<boolean>('later', {bvid, add}),
  videos: (source: Source, cursor = '', query = '', id = 0) =>
    request<Page<Video>>('videos', {source, cursor, query, id}),
  folders: (mid: number) => request<Folder[]>('folders', {mid}),
  following: (mid: number, cursor = '') => request<Page<Creator>>('following', {mid, cursor}),
  on(name: 'authChanged' | 'windowState' | 'closeRequested' | 'closeDismissed', callback: () => void) {
    events.addEventListener(name, callback)
    return () => events.removeEventListener(name, callback)
  },
}
