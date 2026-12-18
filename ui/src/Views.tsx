import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, CircleAlert, FolderOpen, LoaderCircle, LockKeyhole, RefreshCw, Sparkles, VideoOff } from 'lucide-react'
import { api } from './bridge'
import { Feed } from './feed'
import { Ratio } from './preferences'
import { Avatar, Cards, Skeleton } from './Cards'
import { useSession } from './context'
import { spaceUrl } from './utils'
import type { Creator, Folder, Page, Source, Video } from './types'

function Refresh({action, busy, mix}: {action: () => void; busy: boolean; mix?: boolean}) {
  return <button className="secondary" disabled={busy} onClick={action}>
    <RefreshCw size={16} className={busy ? 'spin' : ''} />{mix ? '换一批' : '刷新'}
  </button>
}

function More({busy, more, load}: {busy: boolean; more: boolean; load: () => void}) {
  return <div className="more-row">
    {busy ? <LoaderCircle className="spin" size={21}/> : more ?
      <button className="secondary" onClick={load}>加载更多</button> : '没有更多了'}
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
  const {profile, prefs, save, login, open} = useSession()
  const [feed] = useState(() => new Feed((source, cursor) => api.videos(source, cursor), {
    loggedIn: profile.loggedIn, ratio: prefs.ratio, filters: prefs,
  }))
  const [view, setView] = useState(() => feed.snapshot())
  const initial = useRef(true)
  function run(action: 'fill' | 'refresh' | 'loadMore') {
    const result = feed[action]()
    setView(feed.snapshot())
    void result.then(() => setView(feed.snapshot()))
  }

  useEffect(() => {
    feed.setRatio(prefs.ratio)
    setView(feed.setFilters(prefs))
    const timer = window.setTimeout(() => run('fill'), initial.current ? 0 : 210)
    initial.current = false
    return () => clearTimeout(timer)
  }, [feed, prefs])

  const total = view.items.length
  const refresh = () => {
    document.querySelector('main')!.scrollTop = 0
    run('refresh')
  }
  return <div hidden={!visible}>
    <div className="page-head home-head">
      <div>
        <h1>为你推荐<Sparkles className="spark" size={21}/></h1>
        <div className="feed-summary">
          {!profile.loggedIn ?
            <><button onClick={login}>登录</button> 后按关注比例推荐，当前展示发现视频</> :
            <>{total ? <>已关注 <b>{view.followCount}</b> &nbsp;·&nbsp; 发现 <b>{total - view.followCount}</b></> : '来自关注动态与发现'}</>}
        </div>
      </div>
      <div className="row">
        <Ratio prefs={prefs} save={save} />
        <Refresh busy={view.loading} action={refresh} mix />
      </div>
    </div>
    {profile.loggedIn && total > 0 && view.notice && <p className="notice" role="status">{view.notice}</p>}
    {total ? <>
      <Cards videos={view.items} home />
      <More busy={view.loading} more={view.hasMore} load={() => run('loadMore')} />
    </> : view.loading || initial.current ? <Skeleton /> :
      <Blank message={view.notice || '本批视频均已过滤，请继续加载或调整偏好。'} retry={view.hasMore ? () => run('fill') : refresh}>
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
  const [busy, setBusy] = useState(false)
  const [videos, setVideos] = useState<Video[]>([])
  const [creators, setCreators] = useState<Creator[]>([])
  const [cursor, setCursor] = useState('')
  const [error, setError] = useState('')
  const generation = useRef(0)

  function refresh() { setVersion(n => n + 1) }
  useEffect(() => api.on('siteClosed', () => {
    if (['history', 'favorites', 'later', 'creators'].includes(source)) refresh()
  }), [source])

  async function load(next = '') {
    if (needLogin) return
    const id = ++generation.current
    const current = () => generation.current === id
    setBusy(true)
    setError('')
    if (!next) {
      setVideos([])
      setCreators([])
      setCursor('')
    }
    try {
      let folder = folderId
      if (source === 'favorites' && !next) {
        const options = await api.folders(profile.mid)
        if (!current()) return
        setFolders(options)
        if (!options.length) return
        if (!options.some(f => f.id === folder)) folder = options[0].id
      }
      if (source === 'creators') {
        const result = await api.following(profile.mid, next)
        if (!current()) return
        setCreators(rows => merge(rows, result, v => v.mid))
        setCursor(result.next || '')
      } else {
        const result = await api.videos(source satisfies Source, next, query, folder)
        if (!current()) return
        setVideos(rows => merge(rows, result, v => v.bvid))
        setCursor(result.next || '')
      }
    } catch (e) {
      if (current()) setError((e as Error).message)
    } finally {
      if (current()) setBusy(false)
    }
  }

  useEffect(() => {
    void load()
    return () => { generation.current++ }
  }, [version, folderId])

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
      {folders.map(f => <button key={f.id} className={f.id === (folderId || folders[0].id) ? 'active' : ''}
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
        {error ? <Blank message={error} retry={() => load(cursor)} /> :
          hasRows || cursor ? <More busy={busy} more={!!cursor} load={() => load(cursor)} /> : <Blank message={empty} />}
      </>}
  </>
}

function merge<T>(prev: T[], result: Page<T>, key: (item: T) => string | number) {
  return [...new Map([...prev, ...result.items].map(item => [key(item), item])).values()]
}
