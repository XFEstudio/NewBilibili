import { Reports } from './Report'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { DesktopDialogs } from './DesktopOptions'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import {
  ArrowUp, Bell, ChevronLeft, ChevronRight, Clapperboard, Clock3, Flame, Heart,
  History, House, LoaderCircle, LogIn, LogOut, Menu, Minus, Moon, PanelLeftClose, Radio,
  Search, Settings2, Square, Star, Sun, Trophy, UserRound, UsersRound, X, type LucideIcon,
} from 'lucide-react'
import { api, request } from './bridge'
import { Avatar } from './Cards'
import { SessionContext } from './context'
import { Settings } from './preferences'
import { LoginDialog } from './LoginDialog'
import type { Profile } from './types'
import { readPrefs, spaceUrl, type Prefs } from './utils'
import { Collection, Home, names } from './Views'
import { Explore } from './Explore'
import { Watch } from './Watch'
import { browseHistory, localRoute, playbackPage, playerRoute, type PageName, type Route } from './routes'
import logo from './logo.svg'
import './styles.css'
import { phone } from './bridge'
import { Phone } from './Phone'

const playerWindow = playerRoute(location.hash)
const first: Route = playerWindow ?? (location.hash === '#settings' ? {page: 'settings', query: ''} :
  localRoute(location.hash.slice(1)) ?? {page: 'home', query: ''})
const guest: Profile = { loggedIn: false, name: '', avatar: '', level: 0, mid: 0 }
const pages: Record<PageName, string> = {...names, home: '首页推荐', settings: '偏好设置', watch: '播放',
  live: '直播', bangumi: '番剧影视', space: '个人空间', messages: '消息中心', account: '账号管理',
  season: '选集', room: '直播间', upsearch: '搜索 UP 主'}
const mainNav: [PageName, LucideIcon][] = [['home', House], ['following', Heart], ['popular', Flame], ['rank', Trophy]]
const personalNav: [PageName, LucideIcon][] = [['later', Clock3], ['history', History], ['favorites', Star], ['creators', UsersRound]]

function WindowButtons() {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    const sync = () => { void api.isMaximized().then(setMaximized).catch(() => {}) }
    const off = api.on('windowState', sync)
    sync()
    return off
  }, [])
  return <div className="window-buttons" role="group" aria-label="窗口控制">
    <button title="最小化" onClick={() => void api.windowCommand('minimize')}><Minus size={16}/></button>
    <button title={maximized ? '还原' : '最大化'} onClick={() => void api.windowCommand('toggleMaximize')}>
      {maximized ? <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor">
        <path d="M5 5V2.5H13.5V11H11"/><rect x="2.5" y="5" width="8.5" height="8.5" rx=".5"/>
      </svg> : <Square size={13}/>}
    </button>
    <button className="close" title="关闭" onClick={() => void api.windowCommand('close')}><X size={17}/></button>
  </div>
}

function App() {
  const [profile, setProfile] = useState<Profile>()
  const [error, setError] = useState('')
  const navigation = useRef({routes: [first], index: 0})
  const seq = useRef(0)
  const load = useCallback(() => {
    const id = ++seq.current
    setProfile(undefined)
    setError('')
    void api.profile().then(result => {
      if (seq.current === id) setProfile(result)
    }).catch(e => {
      if (seq.current === id) {
        setProfile(guest)
        setError(e.message)
      }
    })
  }, [])
  useEffect(() => {
    const off = api.on('authChanged', load)
    load()
    return off
  }, [load])
  if (!profile) return <div className="splash">{!phone && <WindowButtons/>}<img src={logo} alt="NewBilibili"/><LoaderCircle className="spin"/></div>
  if (phone) return <Phone key={profile.mid} profile={profile} error={error} retry={load}/>
  return <Desktop key={profile.mid} navigation={navigation} profile={profile} error={error} retry={load} />
}

function Desktop({profile, error, retry, navigation}: {
  navigation: React.RefObject<{routes: Route[]; index: number}>
  profile: Profile; error: string; retry: () => void}) {
  const key = 'preferences.' + profile.mid
  const [prefs, setPrefs] = useState<Prefs>(() => {
    const values = readPrefs(key)
    if (!localStorage.getItem(key)) values.ratio = readPrefs('preferences.0').ratio
    return values
  })
  const [dark, setDark] = useState(() => localStorage.getItem('dark') === 'true')
  const [separate, setSeparate] = useState(() => localStorage.getItem('separatePlayer') === 'true')
  const [compact, setCompact] = useState(() => localStorage.getItem('compact') === 'true')
  const [watchCompact, setWatchCompact] = useState(true)
  const [routes, setRoutes] = useState(navigation.current.routes)
  const [index, setIndex] = useState(navigation.current.index)
  const {page, query} = routes[index]
  const railCompact = page === 'watch' ? watchCompact : compact
  const [search, setSearch] = useState('')
  const [hot, setHot] = useState<string[]>([])
  const [suggest, showSuggest] = useState(false)
  const [highlight, highlightAt] = useState(-1)
  const expires = useRef(0)
  const words = suggest ? hot.filter(word => word.includes(search.trim())) : []
  function suggestHot() {
    showSuggest(true)
    highlightAt(-1)
    if (Date.now() < expires.current) return
    expires.current = Date.now() + 300000
    void request<string[]>('explore', {source:'hot'}).then(data => {
      if (Array.isArray(data)) setHot(data)
    }).catch(() => { expires.current = 0 })
  }
  function searchHot(term: string) {
    input.current?.blur()
    setSearch(term)
    go('search', term)
  }
  const [profileMenu, setProfileMenu] = useState(false)
  const [loginOpen, setLoginOpen] = useState(false)
  const [toast, setToast] = useState('')
  const [isScrolled, setScrolled] = useState(false)
  const [later, updateLater] = useState(new Set<string>())
  const busyLater = useRef(new Set<string>())
  const main = useRef<HTMLElement>(null)
  const homeScroll = useRef(0)
  const input = useRef<HTMLInputElement>(null)
  const account = useRef<HTMLDivElement>(null)
  const timer = useRef(0)

  const notify = useCallback((text: string) => {
    clearTimeout(timer.current)
    setToast(text)
    timer.current = window.setTimeout(() => setToast(''), 3000)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('dark', String(dark))
    void api.theme(dark).catch(() => {})
  }, [dark])
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key === 'dark') setDark(e.newValue === 'true')
      if (playerWindow && e.key === key) setPrefs(readPrefs(key))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])
  useEffect(() => { if (!playerWindow) localStorage.setItem('compact', String(compact)) }, [compact])
  useEffect(() => {
    if (playerWindow) return
    try { localStorage.setItem(key, JSON.stringify(prefs)) }
    catch { notify('本地存储空间不足，偏好仅在本次运行生效。') }
  }, [key, prefs, notify])
  useEffect(() => {
    function dismiss(e: PointerEvent) {
      if (!account.current?.contains(e.target as Node)) setProfileMenu(false)
    }
    function shortcuts(e: KeyboardEvent) {
      if (document.querySelector('dialog[open]') || document.fullscreenElement) return
      if (e.key === 'Escape') {
        setProfileMenu(false)
        input.current?.blur()
      }
      if (input.current && ((e.ctrlKey && e.key === 'k') || (e.key === '/' &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)))) {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', shortcuts)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', shortcuts)
      clearTimeout(timer.current)
    }
  }, [])

  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = page === 'home' ? homeScroll.current : 0
    navigation.current = {routes, index}
    setSearch(page === 'search' || page === 'upsearch' ? query : '')
    setProfileMenu(false)
  }, [index, page, query, routes, navigation])
  function changeWindowMode(enabled: boolean) {
    if (enabled === separate) return
    localStorage.setItem('separatePlayer', String(enabled))
    setSeparate(enabled)
    if (enabled) {
      const trail = browseHistory(routes, index)
      setRoutes(trail.routes)
      setIndex(trail.index)
    } else void api.closePlayer().catch(showError)
  }
  function go(next: PageName, term = '') {
    if (playerWindow && !playbackPage(next)) {
      void api.openMain({page: next, query: term}).catch(showError)
      return
    }
    if (!playerWindow && separate && playbackPage(next)) {
      void api.openPlayer({page: next, query: term}).catch(showError)
      return
    }
    if (page === next && query === term) {
      main.current?.scrollTo({top: 0, behavior: 'smooth'})
      return
    }
    const trail = [...routes.slice(0, index + 1), {page: next, query: term}].slice(-40)
    setRoutes(trail)
    setIndex(trail.length - 1)
  }
  const receive = useEffectEvent((route: Route) => {
    if (!!playerWindow === playbackPage(route.page)) go(route.page, route.query)
  })
  useEffect(() => api.onRoute(route => receive(route)), [])
  const save = (values: Partial<Prefs>) => setPrefs(p => ({...p, ...values}))
  const showError = (e: Error) => notify(e.message)
  function open(url: string) {
    const route = localRoute(url)
    if (!route) { notify('暂不支持该内容'); return }
    go(route.page, route.query)
  }
  const login = () => setLoginOpen(true)
  async function setLater(bvid: string, add: boolean) {
    if (!profile.loggedIn) { login(); return false }
    if (busyLater.current.has(bvid)) return false
    busyLater.current.add(bvid)
    try {
      await api.later(bvid, add)
      updateLater(items => {
        const copy = new Set(items)
        if (add) copy.add(bvid)
        else copy.delete(bvid)
        return copy
      })
      notify(add ? '已加入稍后再看' : '已移出稍后再看')
      return true
    } catch (e) {
      showError(e as Error)
      return false
    } finally { busyLater.current.delete(bvid) }
  }
  function navButton([name, Icon]: [PageName, LucideIcon]) {
    return <button key={name} className={'nav-item' + (page === name ? ' selected' : '')} title={pages[name]}
      aria-current={page === name ? 'page' : undefined} onClick={() => go(name)}>
      <Icon/><span>{pages[name]}</span>
    </button>
  }

  const currentView = () => {
    const id = page + ':' + query
    switch (page) {
      case 'home': return null
      case 'settings': return <Settings {...{prefs, save, separate}} setSeparate={changeWindowMode}/>
      case 'watch': return <Watch key={id} query={query}/>
      case 'live': case 'room': case 'bangumi': case 'space': case 'season':
      case 'messages': case 'account': case 'upsearch':
        return <Explore key={id} page={page} query={query}/>
      default: return <Collection key={id} source={page} query={query}/>
    }
  }

  return <SessionContext.Provider value={{profile, prefs, save, login, open, notify, later, setLater}}>
    <div className={'desktop' + (railCompact ? ' compact' : '')}>
      {!playerWindow && <aside>
        <button className="brand" onClick={() => go('home')} title="NewBilibili">
          <img src={logo} alt=""/><strong>NewBilibili</strong>
        </button>
        <nav>
          {mainNav.map(navButton)}
          {navButton(['live', Radio])}
          {navButton(['bangumi', Clapperboard])}
          <div className="rule" />
          <div className="nav-label">我的</div>
          {personalNav.map(navButton)}
        </nav>
        <div className="nav-foot">
          {navButton(['settings', Settings2])}
        </div>
      </aside>}
      <div className="workspace">
        <header className="titlebar">
          <div className="controls">
            {playerWindow ? <button className="show-main" title="显示主窗口" onClick={() => void api.openMain().catch(showError)}>
              <img src={logo} alt=""/>主窗口
            </button> : <button className="icon collapse" onClick={() => (page === 'watch' ? setWatchCompact : setCompact)(!railCompact)} title={railCompact ? '展开侧边栏' : '收起侧边栏'}>
              {railCompact ? <Menu/> : <PanelLeftClose/>}
            </button>}
            <button className="icon" disabled={!index} onClick={() => setIndex(index - 1)} title="后退"><ChevronLeft/></button>
            <button className="icon" disabled={index + 1 === routes.length} onClick={() => setIndex(index + 1)} title="前进"><ChevronRight/></button>
          </div>
          {playerWindow ? <span className="window-caption">NewBilibili · {page === 'room' ? '直播间' : '播放窗口'}</span> :
          <form className="search" onSubmit={e => {
            e.preventDefault()
            const term = words[highlight] ?? search.trim()
            if (!term) { input.current?.focus(); return }
            input.current?.blur()
            const route = localRoute(term)
            if (route) go(route.page, route.query)
            else go('search', term)
          }}>
            <button title="搜索"><Search size={19}/></button>
            <input ref={input} maxLength={256} value={search} placeholder="搜索视频、UP 主或粘贴 BV 号" aria-label="搜索视频"
              onFocus={suggestHot} onBlur={() => showSuggest(false)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') { showSuggest(false); highlightAt(-1) }
                if (words.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                  e.preventDefault()
                  highlightAt((highlight + (e.key === 'ArrowDown' ? 1 : highlight < 0 ? 0 : -1) + words.length) % words.length)
                }
              }}
              onChange={e => { setSearch(e.target.value); showSuggest(true); highlightAt(-1) }}/>
            {!!words.length && <div className="popup hot-search" onMouseDown={e => e.preventDefault()}>
              <strong>哔哩哔哩热搜</strong>
              {words.map((word,i) => <button type="button" key={word} className={i === highlight ? 'highlight' : ''}
                onClick={() => searchHot(word)}><b>{hot.indexOf(word)+1}</b><span className="truncate">{word}</span></button>)}
            </div>}
            {search ? <button type="button" title="清空" onClick={() => { setSearch(''); input.current?.focus() }}><X size={16}/></button> :
              <kbd>/</kbd>}
          </form>}
          <div className="actions">
            <button className="icon" title={dark ? '浅色模式' : '深色模式'} onClick={() => setDark(!dark)}>{dark ? <Sun/> : <Moon/>}</button>
            <button className="icon" title="消息中心" onClick={() => profile.loggedIn ? open('https://message.bilibili.com/') : login()}><Bell/></button>
            <span className="divider"/>
            {!profile.loggedIn ? <button className="login" onClick={login}><LogIn size={17}/>登录</button> :
              <div ref={account} className="account">
                <button title={profile.name} onClick={() => setProfileMenu(!profileMenu)}>
                  <Avatar url={profile.avatar} name={profile.name}/>
                </button>
                {profileMenu && <div className="popup user-menu" onClick={() => setProfileMenu(false)}>
                  <div className="user-name truncate">{profile.name} · LV{profile.level}</div>
                  <button onClick={() => open(spaceUrl(profile.mid))}><UserRound/>个人空间</button>
                  <button onClick={() => open('https://account.bilibili.com/')}><Settings2/>账号管理</button>
                  <hr/>
                  <button onClick={() => void api.logout().catch(showError)}><LogOut/>退出本机登录</button>
                </div>}
              </div>}
          </div>
          <WindowButtons/>
        </header>
        {error && <div className="notice session-error">账号状态获取失败，已进入游客模式。{error}<button onClick={retry}>重试</button></div>}
        <main ref={main} onScroll={e => {
          const top = e.currentTarget.scrollTop
          if (page === 'home') homeScroll.current = top
          setScrolled(top > 480)
        }}>
          {!playerWindow && <Home visible={page === 'home'} />}
          {currentView()}
        </main>
        {isScrolled && <button className="up" title="回到顶部" onClick={() => main.current?.scrollTo({top: 0, behavior: 'smooth'})}><ArrowUp/></button>}
        {toast && (document.fullscreenElement
          ? createPortal(<div className="toast" role="status">{toast}</div>, document.fullscreenElement)
          : <div className="toast" role="status">{toast}</div>)}
      </div>
      <Reports/>
      {loginOpen && <LoginDialog onDismiss={() => setLoginOpen(false)}/>}
    </div>
  </SessionContext.Provider>
}

createRoot(document.getElementById('root')!).render(<><App />{!phone && !playerWindow && <DesktopDialogs/>}</>)
