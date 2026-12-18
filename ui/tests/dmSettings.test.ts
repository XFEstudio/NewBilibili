import { expect, it } from 'vitest'
import { allowed, defaults, parseSettings } from '../src/dmSettings'

it('migrates legacy defaults and preserves custom settings', () => {
  expect(parseSettings('{"enabled":false,"area":50,"opacity":90,"size":100}')).toEqual({...defaults, enabled:false})
  expect(parseSettings('{"area":25,"opacity":65,"size":125}')).toEqual({...defaults, area:25, opacity:65, size:125})
  const custom = {...defaults, opacity:90, speed:1.6, area:10, size:170, bold:false, sync:true}
  expect(parseSettings(JSON.stringify(custom))).toEqual(custom)
})
it('rejects invalid fields without losing valid ones', () => {
  expect(parseSettings('{')).toEqual(defaults)
  expect(parseSettings('{"enabled":"false","speed":100,"area":22,"size":49,"opacity":10}'))
    .toEqual({...defaults, opacity:10})
})
it('filters by mode and color independently', () => {
  const item = {progress:100, mode:1, color:0xffffff, text:'滚动'}
  expect(allowed(item,{...defaults, blockScroll:true})).toBe(false)
  expect(allowed({...item,mode:4},{...defaults,blockTop:true})).toBe(true)
  expect(allowed({...item,mode:5},{...defaults,blockTop:true})).toBe(false)
  expect(allowed({...item,color:0xff0033},{...defaults,blockColor:true})).toBe(false)
})
