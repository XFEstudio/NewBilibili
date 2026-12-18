import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, CircleAlert, FolderOpen, LoaderCircle, LockKeyhole, RefreshCw, Sparkles, VideoOff } from 'lucide-react'
import { api } from './bridge'
import { Feed } from './feed'
import { observePageEnd, PageTrail, resolveFolderId } from './pagination'
import { Avatar, Cards, Skeleton } from './Cards'
import { useSession } from './context'
import { spaceUrl } from './utils'
import type { Creator, Folder, Video } from './types'

function Refresh({action, busy, mix}: {action: () => void; busy: boolean; mix?: boolean}) {
  return <button className="secondary" disabled={busy} onClick={action}>
    <RefreshCw size={16} className={busy ? 'spin' : ''} />{mix ? '换一批' : '刷新'}
  </button>
}

function PageEnd({busy, more, progress, load, error, retry}: {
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

function Blank({message, retry, signedOut, children}: {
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

export function Home({visible}: {visible: boolean}) {
  const {profile, prefs, open} = useSession()
  const [feed] = useState(() => new Feed((source, cursor) => api.videos(source, cursor), {
    loggedIn: profile.loggedIn, ratio: prefs.ratio, filters: prefs,
  }))
  const [view, setView] = useState(() => feed.snapshot())
  const applied = useRef<typeof prefs | null>(null)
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

  const total = view.items.length
  const refresh = () => {
    document.querySelector('main')!.scrollTop = 0
    run('refresh')
  }
  return <div hidden={!visible}>
    <div className="page-head home-head">
      <h1>为你推荐<Sparkles className="spark" size={21}/></h1>
      <Refresh busy={view.loading} action={refresh} mix />
    </div>
    {total ? <>
      <Cards videos={view.items} home />
      {visible && <PageEnd busy={view.loading} more={view.hasMore} progress={total}
        load={() => run('loadMore')} error={view.notice} retry={() => run('fill')} />}
    </> : view.loading || !applied.current ? <Skeleton /> :
      <Blank message={view.notice || '本批视频均已过滤，请调整偏好。'} retry={view.hasMore ? () => run('fill') : refresh}>
        <button className="text-btn" onClick={() => open('https://t.bilibili.com/')}>查看站内动态<ArrowUpRight size={15}/></button>
      </Blank>}
  </div>
}

export const names = {
  popular: '热门视频', rank: '全站排行', following: '关注动态', search: '搜索结果',
  history: '观看历史', later: '稍后再看', favorites: '我的收藏', creators: '我的关注',
}
export type Library = keyof typeof names
type LibraryProps = { source: Library; query: string }

function officialUrl(source: Library, query: string, mid: number) {
  const site = 'https://www.bilibili.com/'
  return {
    popular: site + 'v/popular/all', rank: site + 'v/popular/rank/all',
    following: 'https://t.bilibili.com/', history: site + 'account/history',
    later: site + 'watchlater/list', favorites: spaceUrl(mid) + '/favlist',
    creators: spaceUrl(mid) + '/fans/follow', search: 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(query),
  }[source]
}

export function Collection({source, query}: LibraryProps) {
  const {profile, open} = useSession()
  const needLogin = !profile.loggedIn && !['popular','rank','search'].includes(source)
  const [version, setVersion] = useState(0)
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

  function refresh() { setVersion(n => n + 1) }
  useEffect(() => api.on('siteClosed', () => {
    if (['history', 'favorites', 'later', 'creators'].includes(source)) refresh()
  }), [source])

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
        page = trail.current.append(next, next ? videos : [], result, v => v.bvid)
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
    void load()
    return () => { generation.current++ }
  }, [version, folderId, source, query, profile.mid, needLogin])

  const hasRows = videos.length > 0 || creators.length > 0
  const empty = source === 'search' ? '没有找到相关视频，请尝试其他关键词。' : '这里还没有内容'
  return <>
    <div className="page-head">
      <h1 className="truncate">{source === 'search' ? '“' + query + '” 的搜索结果' : names[source]}</h1>
      <div className="row">
        {source === 'search' && <button className="text-btn" onClick={() =>
          open('https://search.bilibili.com/upuser?keyword=' + encodeURIComponent(query))}>搜 UP 主<ArrowUpRight size={16}/></button>}
        {!needLogin && <button className="text-btn" onClick={() => open(officialUrl(source, query, profile.mid))}>
          {source === 'following' ? '全部动态' : '站内查看'}<ArrowUpRight size={16}/>
        </button>}
        {!needLogin && <Refresh action={refresh} busy={busy}/>}
      </div>
    </div>
    {folders.length > 0 && <div className="folders">
      {folders.map(f => <button key={f.id} className={f.id === activeFolder ? 'active' : ''}
        onClick={() => setFolderId(f.id)}><FolderOpen size={16} />{f.title} · {f.count}</button>)}
    </div>}
    {needLogin ? <Blank message={'登录后查看' + names[source]} signedOut/> :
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
