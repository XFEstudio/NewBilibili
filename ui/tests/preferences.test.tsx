import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionContext } from '../src/context'
import { Feed } from '../src/feed'
import { Settings } from '../src/preferences'
import { defaultPrefs } from '../src/utils'
import { Home } from '../src/Views'

vi.mock('../src/bridge', () => ({api: {},phone:false}))
afterEach(() => { vi.restoreAllMocks() })

describe('following ratio placement', () => {
  it.each([false, true])('keeps controls and statistics off home, loggedIn=%s', loggedIn => {
    const session = {
      profile: {loggedIn, mid: loggedIn ? 1 : 0, name: '', avatar: '', level: 0},
      prefs: defaultPrefs(), later: new Set<string>(), save: vi.fn(), login: vi.fn(),
      open: vi.fn(), notify: vi.fn(), setLater: vi.fn(),
    }
    vi.spyOn(Feed.prototype, 'snapshot').mockReturnValue({
      items: [{bvid: 'BV1oxmZz4EPL', title: '测试', author: 'UP', mid: 2, duration: 45,
        cover: '', followed: loggedIn}],
      ratio: 75, followCount: Number(loggedIn), notice: '', hasMore: false, loading: false,
    })
    const home = renderToStaticMarkup(
      <SessionContext.Provider value={session}><Home visible /></SessionContext.Provider>
    )
    expect(home).toContain('为你推荐')
    expect(home).toContain('换一批')
    expect(home).not.toMatch(/type="range"|feed-summary|占比|比例|75%|发现/)
    expect(home.includes('已关注')).toBe(loggedIn)
  })

  it.each([0, 42, 75, 100])('shows the saved value of %i%% in settings', ratio => {
    const prefs = {...defaultPrefs(), ratio}
    const settings = renderToStaticMarkup(<Settings prefs={prefs} save={vi.fn()} />)
    expect(settings).toContain('关注占比')
    expect(settings).toMatch(/<input type="range" min="0" max="100"/)
    expect(settings).toContain('<output>' + ratio + '%</output>')
  })
})
