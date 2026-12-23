import { describe, it, expect } from 'vitest'
import { initial, pushScreen, swipe, updateHistory, type Entry, type Screen } from '../src/phoneNav'

const route = (page: Screen, query = ''): Entry => ({page, query})

describe('Android navigation', () => {
  it('replaces the search form and previous results without losing the starting page', () => {
    const base = [initial,route('categories')]
    const video = pushScreen(pushScreen(base,route('find')),route('search','猫'))
    expect(video).toEqual([...base,route('search','猫')])
    const users = pushScreen(video,route('upsearch','猫'))
    expect(users).toEqual([...base,route('upsearch','猫')])
    expect(pushScreen(users,route('watch','BV1234567890')).slice(0,-1)).toEqual(users)
  })
  it('avoids duplicate entries and resets at a primary tab', () => {
    const story = pushScreen([initial],route('story'))
    expect(pushScreen(story,route('story'))).toBe(story)
    expect(pushScreen(story,route('mine'))).toEqual([initial,route('mine')])
    expect(pushScreen(story,initial)).toEqual([initial])
  })
  it('keeps back navigation bounded with home at the bottom', () => {
    let stack = [initial]
    for(let n=0;n<100;n++) stack=pushScreen(stack,route('watch',String(n)))
    expect(stack.length).toBe(30)
    expect(stack[0]).toBe(initial)
    expect(stack.at(-1)?.query).toBe('99')
  })
  it('keeps the latest 20 distinct terms first', () => {
    const old = Array.from({length:20},(_,i)=>String(i))
    expect(updateHistory(old,'14').slice(0,2)).toEqual(['14','0'])
    expect(updateHistory(old,'14').filter(t=>t==='14')).toHaveLength(1)
    expect(updateHistory(old,'新')).not.toContain('19')
  })
  it('separates vertical story swipes from taps and horizontal seeking', () => {
    expect(swipe(8,-93)).toBe(1)
    expect(swipe(-7,80)).toBe(-1)
    expect(swipe(0,51)).toBe(0)
    expect(swipe(83,90)).toBe(0)
    expect(swipe(-137,-61)).toBe(0)
  })
})
