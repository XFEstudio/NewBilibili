import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Bell, ChevronRight, CirclePlay, Copy, Eye, ImageOff, LoaderCircle, LogOut, Radio, Star, UserRound,
} from 'lucide-react'
import { onBack } from './phoneNav'
import { api, phone, request } from './bridge'
import { Avatar, Cards } from './Cards'
import { useSession } from './context'
import { cachedUploads } from './exploreHistory'
import { LiveVolume } from './Volume'
import { roomPlayer } from './exploreLive'
import { PageTrail } from './pagination'
import { Follow, type SpaceInfo } from './Creator'
import { Photos, RichText } from './Photos'
import { ReportButton } from './Report'
import type { Creator, Page, Video } from './types'
import { age, formatCount, spaceUrl, thumbnail, videoUrl } from './utils'
import { Preview } from './HoverPreview'
import { Blank, PageEnd, Refresh } from './Views'
import './explore.css'

export type ExplorePage = 'live' | 'bangumi' | 'space' | 'messages' | 'account' | 'room' | 'season' | 'upsearch'
type Source = ExplorePage | 'recent' | 'uploads' | 'posts' | 'collections' | 'collection' | 'series' | 'spacePosts' | 'allPosts' | 'at' | 'like' | 'reply' | 'system'
type Params = { source: Source; id?: number; query?: string }
const seriesUrl = (id: number) => 'https://www.bilibili.com/bangumi/play/ss' + id
const episodeUrl = (id: number) => 'https://www.bilibili.com/bangumi/play/ep' + id
const roomUrl = (id: number) => 'https://live.bilibili.com/' + id

function useResource<T>({source, id, query}: Params) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [version, refresh] = useState(0)
  useLayoutEffect(() => {
    let current = true
    setData(undefined)
    setError('')
    void request<T>('explore', {source, id, query}).then(result => {
      if (current) setData(result)
    }).catch(e => { if (current) setError(e.message) })
    return () => { current = false }
  }, [source, id, query, version])
  return { data, busy: !data && !error, error, reload: () => refresh(n => n + 1) }
}

function Status({error, reload}: {error: string; reload: () => void}) {
  return error ? <Blank message={error} retry={reload}/> :
    <div className="blank" role="status"><LoaderCircle className="spin" aria-label="正在加载" /></div>
}

function Header({title, resource}: {title: string; resource?: {reload: () => void; busy: boolean}}) {
  return <div className="page-head">
    <h1 className="truncate" title={title}>{title}</h1>
    {resource && <Refresh busy={resource.busy} action={resource.reload}/>}
  </div>
}

function Tabs({tabs, value, change}: {tabs: [string, string][]; value: string; change: (key: string) => void}) {
  return <div className="folders">
    {tabs.map(([key, name]) => <button key={key} className={value === key ? 'active' : ''}
      aria-pressed={value === key} onClick={() => change(key)}>{name}</button>)}
  </div>
}

function Paged<T>({source, id, query, rowKey, children, empty = '这里还没有内容', fallback}:
  Params & {rowKey: (row: T) => string | number; children: (items: T[]) => ReactNode; empty?: string
    fallback?: (message: string, retry: () => void) => ReactNode}) {
  const [items, setItems] = useState<T[]>([])
  const [busy, setBusy] = useState(true)
  const [cursor, setCursor] = useState('')
  const [error, setError] = useState('')
  const trail = useRef(new PageTrail())
  const generation = useRef(0)
  const fetching = useRef(false)
  async function load(next: string) {
    if (fetching.current) return
    fetching.current = true
    const guid = ++generation.current
    setBusy(true)
    setError('')
    try {
      const page = await request<Page<T>>('explore', {source, id, query, cursor: next})
      if (generation.current !== guid) return
      const result = trail.current.append(next, next ? items : [], page, rowKey)
      setItems(result.items)
      setCursor(result.next)
      if (result.stalled) setError('连续多页没有新内容，请稍后重试。')
    } catch (e) {
      if (generation.current === guid) setError((e as Error).message)
    } finally {
      if (generation.current === guid) {
        setBusy(false)
        fetching.current = false
      }
    }
  }
  useLayoutEffect(() => {
    trail.current = new PageTrail()
    setItems([])
    setCursor('')
    void load('')
    return () => {
      ++generation.current
      fetching.current = false
    }
  }, [source, id, query])
  const next = () => load(cursor)
  if (!items.length && !busy && fallback && (error || !cursor)) return fallback(error || empty, next)
  if (!items.length && (busy || error)) return <Status error={error} reload={next}/>
  if (!items.length && !cursor) return <Blank message={empty}/>
  return <>
    {children(items)}
    {(busy || error || cursor) && <PageEnd busy={busy} more={!!cursor} progress={cursor} error={error} load={next} retry={next}/>}
  </>
}

function Cover({src, poster = false}: {src: string; poster?: boolean}) {
  const [failed, setFailed] = useState(false)
  const [raw, setRaw] = useState(false)
  if (failed || !src) return <ImageOff size={28}/>
  return <img className="cover" loading="lazy" alt="" src={raw ? src : poster ? src + '@360w_480h_1c.webp' : thumbnail(src)}
    onError={() => raw ? setFailed(true) : setRaw(true)}/>
}

type LiveCard = {
  id: number; title: string; cover: string; area: string; category: string; author: string; avatar: string; watched?: number
}
function Live() {
  const {open} = useSession()
  const rooms = useResource<LiveCard[]>({source: 'live'})
  const [filter, setFilter] = useState('')
  const sections = Array.from(new Set(rooms.data?.map(item => item.category).filter(Boolean)))
  const active = sections.includes(filter) ? filter : ''
  return <>
    <Header title="直播" resource={rooms}/>
    {!rooms.data ? <Status {...rooms}/> : !rooms.data.length ? <Blank message="暂无直播" retry={rooms.reload}/> : <>
      <Tabs tabs={[['', '全部'], ...sections.map((name): [string, string] => [name, name])]} value={active} change={setFilter}/>
      <div className="cards">
        {rooms.data.filter(room => !active || room.category === active).map(room =>
          <button className="ex-live-card" key={room.id} onClick={() => open(roomUrl(room.id))} title={room.title}>
            <span className="thumbnail watch">
              <Cover src={room.cover}/>
              <span className="follow-label"><Radio size={13}/>直播中</span>
              <span className="stats">
                {room.watched != null && <span><Eye/>{formatCount(room.watched)} 看过</span>}
                <time>{room.area}</time>
              </span>
            </span>
            <span className="truncate">{room.title}</span>
            <span className="row"><Avatar name={room.author} url={room.avatar}/><span className="truncate">{room.author}</span></span>
          </button>)}
      </div>
    </>}
  </>
}

type ChatLine = {name: string; text: string; time: string}
const lineKey = (line: ChatLine) => JSON.stringify([line.time, line.name, line.text])
function LiveChat({id}: {id: number}) {
  const {profile, login, notify} = useSession()
  const [lines, setLines] = useState<ChatLine[]>([])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [version, retry] = useState(0)
  const log = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  useEffect(() => {
    if (!profile.loggedIn) return
    let active = true, timer = 0, pending = false
    async function poll() {
      if (!active || pending || document.hidden) return
      pending = true
      try {
        const incoming = await request<ChatLine[]>('explore', {source: 'liveChat', id})
        if (!active) return
        if (incoming.length) setLines(previous => {
          const seen = new Set(previous.map(lineKey))
          const extra = incoming.filter(row => !seen.has(lineKey(row)))
          return extra.length ? [...previous, ...extra].slice(-80) : previous
        })
        timer = window.setTimeout(poll, incoming.length ? 12000 : 30000)
      } catch (e) {
        if (active) setError((e as Error).message)
        active = false
      } finally { pending = false }
    }
    function visibility() {
      clearTimeout(timer)
      if (!document.hidden) void poll()
    }
    document.addEventListener('visibilitychange', visibility)
    setError('')
    void poll()
    return () => {
      active = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [profile.loggedIn, id, version])
  useLayoutEffect(() => {
    if (log.current && atEnd.current) log.current.scrollTop = log.current.scrollHeight
  }, [lines])
  async function send() {
    if (!profile.loggedIn) return login()
    if (sending || !text.trim()) return
    setSending(true)
    try {
      await request<boolean>('liveSend', {id, text: text.trim()})
      notify('直播弹幕已提交')
      setText('')
    } catch (e) { notify((e as Error).message) }
    finally { setSending(false) }
  }
  return <section className="ex-chat">
    <div className="row">
      <strong>近期弹幕</strong>
      {profile.loggedIn ? <form onSubmit={e => { e.preventDefault(); void send() }}>
        <input aria-label="直播弹幕" placeholder="发送直播弹幕" maxLength={100} readOnly={sending}
          value={text} onChange={e => setText(e.target.value)}/>
        <button className="primary" disabled={sending || !text.trim()}>发送</button>
      </form> : <button className="text-btn" onClick={login}>登录后查看和发送直播弹幕</button>}
    </div>
    {profile.loggedIn && <div ref={log} className="ex-log" onScroll={e => {
      const list = e.currentTarget
      atEnd.current = list.scrollTop + list.clientHeight >= list.scrollHeight - 16
    }}>
      {lines.map(line => <p key={lineKey(line)} title={line.time}><b>{line.name}</b> {line.text}</p>)}
      {!lines.length && !error && <span className="ex-sub">暂未获取到近期弹幕</span>}
      {error && <span className="ex-sub">{error} <button className="text-btn" onClick={() => retry(n => n + 1)}>重试</button></span>}
    </div>}
  </section>
}

type Stream = {roomId: number; mid: number; current: number; urls: string[]; qualities: {id: number; label: string}[]}
function Room({id}: {id: number}) {
  const {open, notify} = useSession()
  const [target, setTarget] = useState('')
  const [active, setActive] = useState<Stream>()
  const about = useResource<{title: string; cover: string; area: string}>({source: 'live', id})
  const stream = useResource<Stream>({source: 'room', id, query: ''})
  const [error, setError] = useState('')
  const host = useRef<HTMLDivElement>(null)
  const [media, setMedia] = useState<HTMLVideoElement>()
  const player = useRef<ReturnType<typeof roomPlayer> | null>(null)
  const data = active ?? stream.data
  const [wide,setWide]=useState(false)
  useEffect(()=>{
    if(!wide) return
    void request('display',{source:'wide'})
    const off=onBack(()=>{setWide(false);return true})
    return ()=>{off();void request('display',{source:'normal'})}
  },[wide])
  useLayoutEffect(() => {
    setError('')
    setActive(undefined)
    setTarget('')
    if (!host.current || !stream.data) return
    const session = player.current = roomPlayer(host.current, stream.data.urls, setError)
    setMedia(session.video)
    return () => { session.dispose(); player.current = null }
  }, [stream.data])
  useEffect(() => {
    if (about.data?.cover) player.current?.poster(about.data.cover)
  }, [stream.data, about.data])
  useLayoutEffect(() => {
    const session = player.current
    if (!target || !session) return
    let canceled = false, cancel: (() => void) | undefined
    function reject() {
      if (canceled) return
      setTarget('')
      notify('所选直播画质暂不可用，已保留当前画质。')
    }
    void request<Stream>('explore', {source: 'room', id, query: target}).then(next => {
      if (canceled) return
      if (next.current !== Number(target) || !next.urls.length) return reject()
      cancel = session.switchTo(next.urls, () => {
        setMedia(session.video)
        setActive(next)
        setTarget('')
        setError('')
      }, reject)
    }).catch(reject)
    return () => { canceled = true; cancel?.() }
  }, [id, target, notify, stream.data])
  return <div className="ex-room">
    <Header title={about.data?.title || '直播间 ' + id} resource={stream}/>
    {!data ? <Status {...stream}/> : <>
      <div className={'ex-broadcast'+(wide?' expanded':'')}>
        {phone && <button className="m-file-zoom" onClick={()=>setWide(!wide)}>{wide?'退出全屏':'全屏'}</button>}
        <div className="ex-stream" ref={host}/>
        {error && <div role="alert">{error}<button className="primary" onClick={stream.reload}>重新连接</button></div>}
      </div>
      <div className="row ex-room-info">
        <span><Radio size={17}/>直播中</span>
        <span className="truncate">{about.data?.area} · 房间号 {id}</span>
        {data.mid > 0 && <button className="text-btn" onClick={() => open(spaceUrl(data.mid))}>主播空间<ChevronRight size={14}/></button>}
        {data.mid > 0 && <ReportButton target={{source:'user',mid:data.mid,label:'主播 UID ' + data.mid}} compact/>}
        {media && <LiveVolume video={media}/>}
        {target && <LoaderCircle size={15} className="spin" aria-label="正在切换画质"/>}
        <Tabs tabs={data.qualities.map(q => [String(q.id), q.label])} value={String(data.current)}
          change={next => setTarget(Number(next) === data.current ? '' : next)}/>
      </div>
      {!error && <LiveChat id={data.roomId || id}/>}
    </>}
  </div>
}

type Show = {id: number; title: string; tag: string; status: string; score: string; cover: string}
function Catalog() {
  const {open} = useSession()
  const [category, setCategory] = useState('1')
  return <>
    <Header title="番剧影视"/>
    <Tabs value={category} change={setCategory}
      tabs={[['1','番剧'], ['4','国创'], ['2','电影'], ['5','电视剧'], ['3','纪录片'], ['7','综艺']]}/>
    <Paged<Show> source="bangumi" query={category} rowKey={show => show.id}>
      {items => <div className="ex-posters">
        {items.map(show => <button key={show.id} onClick={() => open(seriesUrl(show.id))} title={show.title}>
          <span className="watch"><Cover src={show.cover} poster/><Preview video={{bvid:"",seasonId:show.id}}/>
            {show.tag && <span className="follow-label">{show.tag}</span>}
            {show.score && <span className="ex-score"><Star size={13}/>{show.score}</span>}
          </span>
          <span className="truncate">{show.title}</span>
          <span className="ex-sub truncate">{show.status}</span>
        </button>)}
      </div>}
    </Paged>
  </>
}

type Series = Pick<Show,'title' | 'cover' | 'status' | 'score'> & {
  description: string; seasons: {id: number; name: string}[]
  episodes: {id: number; name: string; title: string; tag: string}[]
}
function Season({id}: {id: number}) {
  const {open} = useSession()
  const series = useResource<Series>({source: 'season', id})
  const show = series.data
  const [expand, setExpand] = useState(false)
  if (!show) return <Status {...series}/>
  return <>
    <section className="ex-series">
      <div className="watch"><Cover src={show.cover} poster/><Preview video={{bvid:"",epId:show.episodes[0]?.id}}/></div>
      <div>
        <h1>{show.title}</h1>
        <p className="row ex-sub">{show.score && <strong><Star size={15}/>{show.score}</strong>}{show.status}</p>
        <p className={expand ? '' : 'ex-synopsis'}>{show.description}</p>
        {show.description.length > 90 && <button className="text-btn" onClick={() => setExpand(!expand)}>{expand ? '收起' : '展开简介'}</button>}
        {!!show.episodes.length && <div><button className="primary" onClick={() => open(episodeUrl(show.episodes[0].id))}>
          <CirclePlay size={17}/>立即播放
        </button></div>}
      </div>
    </section>
    {show.seasons.length > 1 && <Tabs tabs={show.seasons.map(item => [String(item.id), item.name])}
      value={String(id)} change={key => open(seriesUrl(Number(key)))}/>}
    <h2 className="ex-h2">选集</h2>
    {!show.episodes.length ? <Blank message="暂无可播放的剧集"/> : <div className="ex-episodes">
      {show.episodes.map(ep => <button key={ep.id} title={ep.title || ep.name} onClick={() => open(episodeUrl(ep.id))}>
        <span className="truncate">{ep.name} {ep.title}</span>
        <Preview floating video={{bvid:'', epId:ep.id}}/>
        {ep.tag && <small>{ep.tag}</small>}
      </button>)}
    </div>}
  </>
}

type Collection = {id: number; kind: 'collection' | 'series'; title: string; cover: string; count: number; description: string}

function Collections({user}: {user: SpaceInfo}) {
  const [selected, select] = useState<Collection>()
  if (selected) return <>
    <div className="row collection-head">
      <button className="text-btn" onClick={() => select(undefined)}>返回合集列表</button>
      <h2 className="truncate">{selected.title}</h2><small>{selected.count} 个视频</small>
    </div>
    <Paged<Video> key={selected.kind + selected.id} source={selected.kind} id={user.mid} query={String(selected.id)}
      rowKey={video => video.bvid} empty="暂无可见视频">
      {items => <Cards videos={items.map(v => ({...v, author:user.name, avatar:user.avatar}))} parts/>}
    </Paged>
  </>
  return <Paged<Collection> source="collections" id={user.mid} rowKey={item => item.kind + item.id} empty="暂无公开合集或系列">
    {items => <div className="cards">{items.map(item =>
      <button key={item.kind + item.id} className="collection-card" onClick={() => select(item)}>
        <span className="watch"><Cover src={item.cover}/>
          <span className="follow-label">{item.kind === 'series' ? '系列' : '合集'} · {item.count} 个视频</span>
        </span>
        <strong className="truncate">{item.title}</strong>
        {item.description && <small className="truncate">{item.description}</small>}
      </button>)}</div>}
  </Paged>
}

function Space({id}: {id: number}) {
  const {profile} = useSession()
  const user = useResource<SpaceInfo>({source: 'space', id})
  const [tab, setTab] = useState(profile.loggedIn ? 'uploads' : 'recent')
  const [order, setOrder] = useState('pubdate')
  const [cached] = useState(() => cachedUploads(profile, id))
  const fallback = cached.length === 0 ? undefined : (message: string, retry: () => void) => <>
    <div className="notice row">
      <span>{message} 以下仅显示本次在客户端加载过的作品。</span>
      <button className="text-btn" onClick={retry}>重试</button>
    </div>
    <Cards videos={[...cached].sort((a,b) => order === 'click' ? (b.views ?? 0) - (a.views ?? 0) : (b.published ?? 0) - (a.published ?? 0))} parts/>
  </>
  if (user.error && fallback) return <>
    <Header title={cached[0].author}/>
    {fallback(user.error, user.reload)}
  </>
  if (!user.data) return <Status {...user}/>
  const info = user.data
  return <>
    <section className="ex-profile">
      <Avatar name={info.name} url={info.avatar}/>
      <div>
        <h1>{info.name}</h1>
        {info.bio && <p>{info.bio}</p>}
        <div className="row ex-sub">
          <span>{formatCount(info.fans)} 粉丝</span><span>{formatCount(info.likes)} 获赞</span>
          <span>{formatCount(info.uploads)} 投稿</span><span>UID {info.mid}</span>
        </div>
      </div>
      <Follow user={info}/>
      <ReportButton target={{source:"user", mid:id, label:info.name}} compact/>
    </section>
    <div className="space-tools"><Tabs tabs={[['recent', '近期作品'], ['uploads', '全部投稿'], ['collections', '合集和系列'], ['spacePosts', '动态']]} value={tab} change={setTab}/>
      {(tab === 'uploads' || tab === 'recent') && <div className="space-sort">
        {['pubdate','click'].map(o => <button key={o} aria-pressed={tab === 'uploads' && o === order}
          onClick={() => { setTab('uploads'); setOrder(o) }}>{o === 'pubdate' ? '最新发布' : '最多播放'}</button>)}
      </div>}
    </div>
    {tab === 'collections' ? <Collections user={info}/> : tab === 'spacePosts' ? <AllPosts mid={id}/> : <Paged<Video> key={tab+order} source={tab as Source} id={id} query={tab === 'uploads' ? order : info.name} rowKey={v => v.bvid} fallback={fallback}
      empty={tab === 'recent' ? '暂时没有近期作品，可查看全部投稿或动态。' : '暂无视频'}>
      {items => <Cards videos={items} parts/>}
    </Paged>}
  </>
}

type Post = Creator & {
  id: string; action: string; published?: number; text: string; images: string[]; emotes?: Record<string, string>; original?: Post
  media?: {title: string; cover: string; bvid?: string; roomId?: number; seasonId?: number; episodeId?: number}
}

function PostCard({post}: {post: Post}) {
  const {open} = useSession()
  const {media} = post
  const target = media?.bvid ? videoUrl(media.bvid) : media?.roomId ? roomUrl(media.roomId) :
    media?.episodeId ? episodeUrl(media.episodeId) : media?.seasonId ? seriesUrl(media.seasonId) : ''
  return <article className="ex-post">
    <div className="row">
      <button disabled={!post.mid} onClick={() => open(spaceUrl(post.mid))}>
        <Avatar name={post.name} url={post.avatar}/><strong className="truncate">{post.name || '哔哩哔哩'}</strong>
      </button>
      <span className="ex-sub">{post.action}</span>
      {!!post.published && <time className="ex-sub">{age(post.published)}</time>}
      {!!post.mid && <ReportButton target={{source:'postAuthor',mid:post.mid,label:post.name + ' · ' + post.text}} compact/>}
    </div>
    {post.text && <p><RichText text={post.text} emotes={post.emotes}/></p>}
    {!!post.images.length && <Photos images={post.images}/>}
    {media && target && <button className="ex-attachment" onClick={() => open(target)}>
      <span className="watch"><Cover src={media.cover}/>
        {!media.roomId && <Preview video={{bvid:media.bvid ?? '', epId:media.episodeId, seasonId:media.seasonId}}/>}</span>
      <span>{media.title || '播放'}<small>{media.roomId ? <Radio size={16}/> : <CirclePlay size={16}/>}
        {media.roomId ? '进入直播间' : media.bvid ? '播放视频' : '查看剧集'}</small>
      </span>
    </button>}
    {post.original && <PostCard post={post.original}/>}
  </article>
}

export function AllPosts({mid}: {mid?: number} = {}) {
  return <div className="ex-posts">
    <Paged<Post> source={mid ? 'spacePosts' : 'allPosts'} id={mid} rowKey={post => post.id} empty="暂无动态">
      {posts => posts.map(post => <PostCard key={post.id} post={post}/>)}
    </Paged>
  </div>
}

function UserSearch({term}: {term: string}) {
  const {open} = useSession()
  return <>
    <Header title={'“' + term + '” 的 UP 主'}/>
    <Paged<Creator> source="upsearch" query={term} rowKey={c => c.mid} empty="没有找到相关 UP 主">
      {items => <div className="creators">{items.map(c =>
        <button key={c.mid} onClick={() => open(spaceUrl(c.mid))}>
          <Avatar url={c.avatar} name={c.name}/><span className="truncate">{c.name}</span><ChevronRight size={16}/>
        </button>)}</div>}
    </Paged>
  </>
}

type Message = {id: string; name: string; text: string; time?: number; avatar?: string; mid?: number; quote?: string; bvid?: string}
function Messages() {
  const {profile, open} = useSession()
  const [tab, setTab] = useState('reply')
  const [reload, setReload] = useState(0)
  if (!profile.loggedIn) return <Blank message="登录后查看消息" signedOut/>
  return <div className="ex-inbox">
    <Header title="消息中心" resource={{busy: false, reload: () => setReload(n => n + 1)}}/>
    <Tabs tabs={[['reply','回复我的'], ['at','@ 我的'], ['like','收到的赞'], ['system','系统通知']]} value={tab} change={setTab}/>
    <Paged<Message> key={reload} source={tab as Source} rowKey={m => m.id || m.name + m.text} empty="暂无消息">
      {items => items.map(m => <article key={m.id || m.name + m.text} className="ex-note">
        {m.mid ? <button title={m.name} onClick={() => open(spaceUrl(m.mid!))}><Avatar name={m.name} url={m.avatar}/></button> : <Bell size={19}/>}
        <div><div className="row">
          <strong>{m.name || '哔哩哔哩'}</strong>{!!m.time && <time className="ex-sub">{age(m.time)}</time>}
        </div>
        <p>{m.text}</p>
        {m.quote && m.quote !== m.text && <blockquote>{m.quote}</blockquote>}
        {m.bvid && <button className="text-btn" onClick={() => open(videoUrl(m.bvid!))}>查看视频<ChevronRight size={14}/></button>}</div>
      </article>)}
    </Paged>
  </div>
}

function Account() {
  const {profile, open, notify} = useSession()
  const state = useResource<{level: number; exp: number; nextExp?: number; coins: string; member: string; emailBound: boolean; phoneBound: boolean}>({source: 'account'})
  const data = state.data
  return <div className="settings">
    <Header title="账号管理" resource={state}/>
    <section>
      <div className="ex-identity row">
        <Avatar name={profile.name} url={profile.avatar}/>
        <div><h2>{profile.name} · LV{profile.level}</h2>
          <button className="text-btn" title="复制 UID" onClick={() => void navigator.clipboard.writeText(String(profile.mid)).then(
            () => notify('已复制 UID'), () => notify('无法访问剪贴板'))}>UID {profile.mid}<Copy size={13}/></button>
        </div>
        <button className="secondary" onClick={() => open(spaceUrl(profile.mid))}><UserRound size={16}/>个人空间</button>
      </div>
      {data ? <>
        <div className="row"><span>会员状态</span><b>{data.member || '普通用户'}</b></div>
        <div className="row"><span>等级经验</span><b>{data.exp}{!!data.nextExp && ' / ' + data.nextExp}</b></div>
        <div className="row"><span>硬币</span><b>{data.coins}</b></div>
        <div className="row"><span>手机绑定</span><b>{data.phoneBound ? '已绑定' : '未绑定'}</b></div>
        <div className="row"><span>邮箱绑定</span><b>{data.emailBound ? '已绑定' : '未绑定'}</b></div>
      </> : <Status {...state}/>}
    </section>
    <section>
      <h2>登录状态</h2>
      <p>退出后会清除此客户端的登录凭据。下次使用时可重新扫码登录。</p>
      <div className="row"><button className="secondary" onClick={() => void api.logout().catch(e => notify(e.message))}>
        <LogOut size={16}/>退出本机登录
      </button></div>
    </section>
  </div>
}

export function Explore({page, query}: {page: ExplorePage; query: string}) {
  const {profile} = useSession()
  const id = Number(query)
  if (['room', 'space', 'season'].includes(page) && (!Number.isSafeInteger(id) || id < 1))
    return <Blank message="内容编号无效"/>
  switch (page) {
    case 'live': return <Live/>
    case 'room': return <Room id={id}/>
    case 'bangumi': return <Catalog/>
    case 'season': return <Season id={id}/>
    case 'space': return <Space id={id}/>
    case 'upsearch': return <UserSearch term={query}/>
    case 'messages': return <Messages/>
    case 'account': return profile.loggedIn ? <Account/> : <Blank message="登录后管理账号" signedOut/>
  }
}
