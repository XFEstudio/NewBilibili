import {renderToStaticMarkup} from 'react-dom/server'
import {expect, it, vi} from 'vitest'
import {Settings} from '../src/preferences'
import {browseHistory, localRoute, playerRoute, type Route} from '../src/routes'
import {defaultPrefs} from '../src/utils'
import {EndScreen, endLayout} from '../src/EndScreen'
import {SessionContext} from '../src/context'

it('accepts only canonical playback routes for a second window', () => {
  const encode = (route: Route) => '#player=' + encodeURIComponent(JSON.stringify(route))
  for (const url of ['BV1oxmZz4EPL?p=5&t=12','https://www.bilibili.com/bangumi/play/ep342?t=7',
    'https://live.bilibili.com/508']) {
    const route = localRoute(url)!
    expect(playerRoute(encode(route))).toEqual(route)
  }
  for (const route of [{page:'home',query:''},{page:'room',query:'-3'},
    {page:'watch',query:'https://example.org/video/BV1oxmZz4EPL/'},{page:'watch',query:'BV1oxmZz4EPL'}] as Route[])
    expect(playerRoute(encode(route))).toBeUndefined()
  expect(playerRoute('#player=%zz')).toBeUndefined()
})
it('keeps settings selected when stripping playback routes from both directions', () => {
  const routes = ['home','watch','space','room','settings','watch','popular'].map(page=>({page,query:''})) as Route[]
  const trail = browseHistory(routes,4)
  expect(trail.routes.map(r=>r.page)).toEqual(['home','space','settings','popular'])
  expect(trail.index).toBe(2)
})
it.each([false,true])('shows the selected playback mode when separate=%s', separate => {
  const markup = renderToStaticMarkup(<Settings prefs={defaultPrefs()} save={vi.fn()} separate={separate}/>)
  expect(markup.split('window-mode')[1].split('</button>')[0]).toContain('aria-pressed="' + !separate + '"')
})
it('adapts recommendation count to both width and height', () => {
  expect(endLayout(960,540).perPage).toBe(6)
  expect(endLayout(800,290).perPage).toBe(3)
  expect(endLayout(380,195).perPage).toBe(2)
})
it('uses the sidebar order for the final screen and offers replay without recommendations', () => {
  const items = Array.from({length:9}, (_,i) => ({title:'视频'+i,bvid:'BV'+i,cover:'cover',duration:60,mid:10,author:'UP'}))
  const session = {profile:{loggedIn:false,mid:0,name:'',avatar:'',level:0},prefs:defaultPrefs(),
    save:vi.fn(),login:vi.fn(),open:vi.fn(),notify:vi.fn(),later:new Set<string>(),setLater:vi.fn()}
  const markup = (videos: typeof items) => renderToStaticMarkup(<SessionContext.Provider value={session}>
    <EndScreen items={videos} replay={vi.fn()}/>
  </SessionContext.Provider>)
  const html = markup(items)
  expect(html).toMatch(/视频0.*视频1.*视频2.*视频3.*视频4.*视频5/)
  expect(html).not.toContain('视频6')
  expect(html).toContain('下一页推荐')
  expect(markup([])).toContain('重新播放')
  expect(markup([])).not.toContain('相关推荐')
})
