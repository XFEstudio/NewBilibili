import type { PageName } from './routes'
export type Screen = PageName | 'mine' | 'find' | 'story' | 'categories' | 'downloads'
export type Entry = {page:Screen; query:string}
export type Go = (page:Screen, query?:string) => void
export const initial:Entry = {page:'home',query:''}
export const channels: [Screen,string][] = [['live','直播'],['home','推荐'],['popular','热门'],['bangumi','追番'],['rank','排行']]
export function pushScreen(stack:Entry[], target:Entry) {
  const top = stack.at(-1)!
  if (top.page === target.page && top.query === target.query) return stack
  if (target.page === 'home') return [initial]
  const tab = (p:Screen) => channels.some(([key])=>key===p) || ['mine','following','categories'].includes(p)
  if (tab(target.page)) return [initial,target]
  const results = (p:Screen) => p === 'search' || p === 'upsearch'
  const replace = (results(top.page) && results(target.page)) || (top.page==='find' && results(target.page))
  const base = replace ? stack.slice(0,-1) : stack
  return [initial,...base.slice(1).slice(-28),target]
}
export const updateHistory = (old:string[], term:string) => [term,...old.filter(t=>t !== term)].slice(0,20)
export function swipe(dx:number, dy:number) {
  if (Math.abs(dy)<55 || Math.abs(dy)<Math.abs(dx)*1.25) return 0
  return dy<0 ? 1 : -1
}
export function onBack(handler:()=>boolean) {
  const respond = (event:Event) => { if (!event.defaultPrevented && handler()) event.preventDefault() }
  window.addEventListener('phoneBack',respond)
  return ()=>window.removeEventListener('phoneBack',respond)
}
