import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, CircleAlert, FolderOpen, LoaderCircle, LockKeyhole, RefreshCw, Sparkles, VideoOff } from 'lucide-react'
import { api } from './bridge'
import { Feed, FeedHistory } from './feed'
import { AllPosts } from './Explore'
import { observePageEnd, PageTrail, resolveFolderId } from './pagination'
import { Avatar, Cards, Skeleton } from './Cards'
import { useSession } from './context'
import { spaceUrl } from './utils'
import type { Creator, Folder, Video } from './types'

export function Refresh({action, busy, mix}: {action: () => void; busy: boolean; mix?: boolean}) {
  return <button className="secondary" disabled={busy} onClick={action}>
    <RefreshCw size={16} className={busy ? 'spin' : ''} />{mix ? '换一批' : '刷新'}
  </button>
}

export function PageEnd({busy, more, progress, load, error, retry}: {
  busy: boolean; more: boolean; progress: string | number; load: () => void; error: string; retry: () => void
}) {
  const marker = useRef<HTMLDivElement>(null)
  const requestNext = useEffectEvent(load)
  useLayoutEffect(() => {
    if (!busy && more && !error && marker.current) return observePageEnd(marker.current, requestNext)
  }, [busy, more, error, progress])
  return <div ref={marker} className="more-row" role="status">
    {busy ? <LoaderCircle className="spin" size={21} aria-label="正在加载"/> :
      error ? <div className="row">{error}<button className="text-btn" onClick={retry}>重试</button></div> :
      !more && '没有更多了'}
  </div>
}

export function Blank({message, retry, signedOut, children}: {
  message: string; retry?: () => void; signedOut?: boolean; children?: ReactNode
}) {
  const {login} = useSession()
  const Icon = signedOut ? LockKeyhole : retry ? CircleAlert : VideoOff
  return <div className="blank">
    <span><Icon size={35}/></span>
    <p>{message}</p>
    <div className="row">
      {signedOut && <button className="primary" onClick={login}>登录哔哩哔哩</button>}
      {retry && <button className="secondary" onClick={retry}>重新加载</button>}
      {children}
    </div>
  </div>
}

export function Home({visible, refreshId = 0}: {visible: boolean; refreshId?: number}) {
  const {profile, prefs, open} = useSession()
  const home = useRef<HTMLDivElement>(null)
  const [history] = useState(() => new FeedHistory(profile.loggedIn ? profile.mid : 0))
  const [feed] = useState(() => new Feed((source, cursor) => api.videos(source, cursor), {
    loggedIn: profile.loggedIn, ratio: prefs.ratio, filters: prefs, history,
  }))
  const [view, setView] = useState(() => feed.snapshot())
  const applied = useRef<typeof prefs | null>(null)
  const batchDay = useRef(new Date().toDateString())
  const generation = useRef(0)
  function run(action: 'fill' | 'refresh' | 'loadMore') {
    const id = ++generation.current
    const result = feed[action]()
    setView(feed.snapshot())
    void result.then(() => {
      if (id === generation.current) setView(feed.snapshot())
    })
  }

  useLayoutEffect(() => {
    if (!visible || prefs === applied.current) return
    generation.current++
    feed.setRatio(prefs.ratio)
    setView({...feed.setFilters(prefs), loading: true})
    const timer = window.setTimeout(() => {
      applied.current = prefs
      run('fill')
    }, applied.current ? 210 : 0)
    return () => clearTimeout(timer)
  }, [feed, prefs, visible])

  useLayoutEffect(() => {
    if (visible && home.current && view.items.length) return history.observe(home.current, view.items)
  }, [visible, view.items, history])

  const total = view.items.length
  const refresh = () => {
    document.querySelector('main')!.scrollTop = 0
    batchDay.current = new Date().toDateString()
    run('refresh')
  }
  const userRefresh = useEffectEvent(refresh)
  useLayoutEffect(() => { if (refreshId) userRefresh() }, [refreshId])
  const resume = useEffectEvent(() => {
    if (!document.hidden && applied.current && batchDay.current !== new Date().toDateString()) refresh()
  })
  useLayoutEffect(() => {
    if (!visible) return
    const checkDay = () => resume()
    checkDay()
    document.addEventListener('visibilitychange', checkDay)
    window.addEventListener('focus', checkDay)
    return () => {
      document.removeEventListener('visibilitychange', checkDay)
      window.removeEventListener('focus', checkDay)
    }
  }, [visible])
  return <div ref={home} hidden={!visible}>
    <div className="page-head home-head">
      <h1>为你推荐<Sparkles className="spark" size={21}/></h1>
      <Refresh busy={view.loading} action={refresh} mix />
    </div>
    {total ? <>
      <Cards videos={view.items} home previewEnabled={visible} />
      {visible && <PageEnd busy={view.loading} more={view.hasMore} progress={total}
        load={() => run('loadMore')} error={view.notice} retry={() => run('fill')} />}
    </> : view.loading || !applied.current ? <Skeleton /> :
      <Blank message={view.notice || '本批视频均已过滤，请调整偏好。'} retry={view.hasMore ? () => run('fill') : refresh}>
        <button className="text-btn" onClick={() => open('https://t.bilibili.com/')}>查看关注动态<ArrowUpRight size={15}/></button>
      </Blank>}
  </div>
}

export const names = {
  popular: '热门视频', rank: '全站排行', following: '关注动态', search: '搜索结果',
  history: '观看历史', later: '稍后再看', favorites: '我的收藏', creators: '我的关注',
}
export type Library = keyof typeof names
type LibraryProps = { source: Library; query: string }

export function Collection({source, query}: LibraryProps) {
  const {profile, open} = useSession()
  const needLogin = !profile.loggedIn && !['popular','rank','search'].includes(source)
  const [version, setVersion] = useState(0)
  const [showPosts, setShowPosts] = useState(source === 'following')
  const [postsVersion, setPostsVersion] = useState(0)
  const [folderId, setFolderId] = useState(0)
  const [folders, setFolders] = useState<Folder[]>([])
  const activeFolder = resolveFolderId(folders, folderId)
  const [busy, setBusy] = useState(false)
  const [videos, setVideos] = useState<Video[]>([])
  const [creators, setCreators] = useState<Creator[]>([])
  const [cursor, setCursor] = useState('')
  const [error, setError] = useState('')
  const generation = useRef(0)
  const trail = useRef(new PageTrail())
  const inFlight = useRef(false)

  function refresh() {
    if (showPosts) setPostsVersion(n => n + 1)
    else setVersion(n => n + 1)
  }

  async function load(next = '') {
    if (needLogin || (next && inFlight.current)) return
    const id = ++generation.current
    const current = () => generation.current === id
    inFlight.current = true
    setBusy(true)
    setError('')
    if (!next) {
      trail.current = new PageTrail()
      setVideos([])
      setCreators([])
      setCursor('')
    }
    try {
      let folder = activeFolder
      if (source === 'favorites' && !next) {
        const options = await api.folders(profile.mid)
        if (!current()) return
        setFolders(options)
        if (!options.length) return
        folder = resolveFolderId(options, folderId)
      }
      let page
      if (source === 'creators') {
        const result = await api.following(profile.mid, next)
        if (!current()) return
        page = trail.current.append(next, next ? creators : [], result, v => v.mid)
        setCreators(page.items)
      } else {
        const result = await api.videos(source, next, query, folder)
        if (!current()) return
        page = trail.current.append(next, next ? videos : [], result, v => v.epId ?? v.bvid)
        setVideos(page.items)
      }
      setCursor(page.next)
      if (page.stalled) setError('连续多页没有新内容，请稍后重试。')
    } catch (e) {
      if (current()) setError((e as Error).message)
    } finally {
      if (current()) {
        inFlight.current = false
        setBusy(false)
      }
    }
  }

  useLayoutEffect(() => {
    if (!showPosts) void load()
    return () => { generation.current++; inFlight.current = false }
  }, [version, folderId, source, query, profile.mid, needLogin, showPosts])

  const hasRows = videos.length > 0 || creators.length > 0
  const empty = source === 'search' ? '没有找到相关视频，请尝试其他关键词。' : '这里还没有内容'
  return <>
    <div className="page-head">
      <h1 className="truncate">{source === 'search' ? '“' + query + '” 的搜索结果' : names[source]}</h1>
      <div className="row">
        {source === 'search' && <button className="text-btn" onClick={() =>
          open('https://search.bilibili.com/upuser?keyword=' + encodeURIComponent(query))}>搜 UP 主<ArrowUpRight size={16}/></button>}
        {!needLogin && <Refresh action={refresh} busy={!showPosts && busy}/>}
      </div>
    </div>
    {source === 'following' && !needLogin && <div className="folders" role="group" aria-label="动态类型">
      <button className={showPosts ? 'active' : ''} aria-pressed={showPosts} onClick={() => setShowPosts(true)}>全部动态</button>
      <button className={!showPosts ? 'active' : ''} aria-pressed={!showPosts} onClick={() => setShowPosts(false)}>视频投稿</button>
    </div>}
    {folders.length > 0 && <div className="folders">
      {folders.map(f => <button key={f.id} className={f.id === activeFolder ? 'active' : ''}
        onClick={() => setFolderId(f.id)}><FolderOpen size={16} />{f.title} · {f.count}</button>)}
    </div>}
    {needLogin ? <Blank message={'登录后查看' + names[source]} signedOut/> : showPosts ? <AllPosts key={postsVersion}/> :
      busy && !hasRows ? <Skeleton/> : <>
        {source === 'creators' ? <div className="creators">
          {creators.map(c => <button key={c.mid} onClick={() => open(spaceUrl(c.mid))}>
            <Avatar url={c.avatar} name={c.name}/><span className="truncate">{c.name}</span><ArrowUpRight size={16}/>
          </button>)}
        </div> : <Cards videos={videos} ranking={source === 'rank'}
          onRemove={source === 'later' ? id => setVideos(rows => rows.filter(v => v.bvid !== id)) : undefined}/>}
        {!hasRows && error ? <Blank message={error} retry={() => load(cursor)} /> :
          hasRows || cursor ? <PageEnd busy={busy} more={!!cursor} progress={cursor}
            load={() => load(cursor)} error={error} retry={() => load(cursor)} /> : <Blank message={empty} />}
      </>}
  </>
}
