import type { DMSettings } from './danmakuRenderer'
import type { Danmaku } from './danmakuTiming'

export const areas = [10, 25, 50, 75, 100]
export const speeds = [.4, .7, 1, 1.3, 1.6]
export const blocks = {blockScroll: '滚动', blockTop: '顶部', blockBottom: '底部', blockColor: '彩色'}
export const switches = {sync: '跟随播放倍速', screenSync: '随屏幕缩放', bold: '粗体', avoidSubtitle: '防挡字幕'}
export type DMPreferences = Required<DMSettings> & Record<keyof typeof blocks, boolean> & {blocked?: string[]}
export const defaults: DMPreferences = {
  enabled: true, opacity: 80, area: 50, size: 100, speed: 1,
  sync: false, screenSync: true, bold: true, avoidSubtitle: false,
  blockScroll: false, blockTop: false, blockBottom: false, blockColor: false,
}

export function parseSettings(stored: string | null) {
  const p = {...defaults}
  if (!stored) return p
  try {
    const saved = JSON.parse(stored)
    if (!saved || typeof saved !== 'object') return p
    for (const field of ['enabled', ...Object.keys(blocks), ...Object.keys(switches)] as const) {
      if (typeof saved[field] === 'boolean') Object.assign(p, {[field]: saved[field]})
    }
    if (Array.isArray(saved.blocked))
      p.blocked = saved.blocked.filter((key: unknown) => typeof key === 'string' && /^[A-F0-9]{24}$/.test(key)).slice(-500)
    if (areas.includes(saved.area)) p.area = saved.area
    if (speeds.includes(saved.speed)) p.speed = saved.speed
    if (Number.isInteger(saved.size) && saved.size >= 50 && saved.size <= 170) p.size = saved.size
    // 0.2 wrote 90% even for people who never opened the panel.
    const oldDefault = !('speed' in saved) && saved.opacity === 90 && saved.area === 50 && saved.size === 100
    if (!oldDefault && Number.isInteger(saved.opacity) && saved.opacity >= 10 && saved.opacity <= 100)
      p.opacity = saved.opacity
  } catch { /* Discard invalid saved settings. */ }
  return p
}

export function allowed(item: Danmaku, p: DMPreferences) {
  if (item.sender && p.blocked?.includes(item.sender)) return false
  if (p.blockColor && item.color !== 0xffffff) return false
  return !(item.mode === 5 ? p.blockTop : item.mode === 4 ? p.blockBottom : p.blockScroll)
}
