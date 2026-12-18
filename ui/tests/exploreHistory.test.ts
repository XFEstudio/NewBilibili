import { describe, expect, it } from 'vitest'
import { cachedUploads, rememberVideos } from '../src/exploreHistory'
import type { Profile, Video } from '../src/types'

const viewer = (): Profile => ({mid: 22, name: 'user', avatar: '', level: 2, loggedIn: true})
const video = (id: number, mid = 11): Video => ({
  mid, author: 'test', bvid: 'BV' + String(id).padStart(10, '0'), title: String(id),
  published: id, cover: '', duration: 30,
})

describe('profile fallback', () => {
  it('matches author id, filters promotions and retains newest card details', () => {
    const user = viewer()
    rememberVideos(user, [video(1), video(2), video(3, 33), {...video(4), isAd: true}])
    rememberVideos(user, [{...video(1), title: 'edited'}])
    expect(cachedUploads(user, 11).map(item => item.title)).toEqual(['2', 'edited'])
    expect(cachedUploads(viewer(), 11)).toEqual([])
  })
  it('bounds metadata even when several large feeds arrive', () => {
    const user = viewer()
    rememberVideos(user, Array.from({length: 500}, (_, i) => video(i)))
    rememberVideos(user, [video(600)])
    expect(cachedUploads(user, 11)).toHaveLength(240)
    expect(cachedUploads(user, 11).at(-1)?.published).toBe(261)
  })
})
