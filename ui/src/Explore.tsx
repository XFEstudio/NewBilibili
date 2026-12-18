import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Bell, Check, ChevronLeft, ChevronRight, CirclePlay, Copy, Eye, ImageOff, LoaderCircle, LogOut, Plus, Radio, Star, UserRound, X,
} from 'lucide-react'
import { api, request } from './bridge'
import { Avatar, Cards } from './Cards'
import { useSession } from './context'
import { cachedUploads } from './exploreHistory'
import { LiveVolume } from './Volume'
import { roomPlayer } from './exploreLive'
import { PageTrail } from './pagination'
import type { Creator, Page, Video } from './types'
import { age, formatCount, spaceUrl, thumbnail, videoUrl } from './utils'
import { Blank, PageEnd, Refresh } from './Views'
import './explore.css'

export type ExplorePage = 'live' | 'bangumi' | 'space' | 'messages' | 'account' | 'room' | 'season' | 'upsearch'
type Source = ExplorePage | 'recent' | 'uploads' | 'posts' | 'allPosts' | 'at' | 'like' | 'reply' | 'system'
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
      <div className="ex-broadcast">
        <div className="ex-stream" ref={host}/>
        {error && <div role="alert">{error}<button className="primary" onClick={stream.reload}>重新连接</button></div>}
      </div>
      <div className="row ex-room-info">
        <span><Radio size={17}/>直播中</span>
        <span className="truncate">{about.data?.area} · 房间号 {id}</span>
        {data.mid > 0 && <button className="text-btn" onClick={() => open(spaceUrl(data.mid))}>主播空间<ChevronRight size={14}/></button>}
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
          <span className="watch"><Cover src={show.cover} poster/>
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
      <div className="watch"><Cover src={show.cover} poster/></div>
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
        {ep.tag && <small>{ep.tag}</small>}
      </button>)}
    </div>}
  </>
}

type SpaceInfo = Creator & {bio: string; fans: number; likes: number; uploads: number; following: boolean}
function Follow({user}: {user: SpaceInfo}) {
  const {profile, notify, login} = useSession()
  const [following, setFollowing] = useState(user.following)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  async function change() {
    if (!profile.loggedIn) return login()
    if (following && !confirm) return setConfirm(true)
    if (busy) return
    setBusy(true)
    try {
      await request<boolean>('follow', {id: user.mid, add: !following})
      setFollowing(!following)
      notify(following ? '已取消关注' : '已关注 ' + user.name)
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setBusy(false)
      setConfirm(false)
    }
  }
  if (profile.mid === user.mid) return null
  return <div className="row">
    {confirm && <button className="text-btn" disabled={busy} onClick={() => setConfirm(false)}>返回</button>}
    <button className={following ? 'secondary' : 'primary'} disabled={busy} onClick={change}>
      {busy ? <LoaderCircle className="spin" size={16}/> : following ? <Check size={16}/> : <Plus size={16}/>}
      {confirm ? '确认取消关注' : following ? '已关注' : '关注'}
    </button>
  </div>
}

function Space({id}: {id: number}) {
  const {profile} = useSession()
  const user = useResource<SpaceInfo>({source: 'space', id})
  const [tab, setTab] = useState(profile.loggedIn ? 'uploads' : 'recent')
  const [cached] = useState(() => cachedUploads(profile, id))
  const fallback = cached.length === 0 ? undefined : (message: string, retry: () => void) => <>
    <div className="notice row">
      <span>{message} 以下仅显示本次在客户端加载过的作品。</span>
      <button className="text-btn" onClick={retry}>重试</button>
    </div>
    <Cards videos={cached}/>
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
    </section>
    <Tabs tabs={[['recent', '近期作品'], ['uploads', '全部投稿'], ['posts', '视频动态']]} value={tab} change={setTab}/>
    <Paged<Video> source={tab as Source} id={id} query={info.name} rowKey={v => v.bvid} fallback={fallback}
      empty={tab === 'recent' ? '暂时没有近期作品，可查看全部投稿或视频动态。' : '暂无视频'}>
      {items => <Cards videos={items}/>}
    </Paged>
  </>
}

type Post = Creator & {
  id: string; action: string; published?: number; text: string; images: string[]; original?: Post
  media?: {title: string; cover: string; bvid?: string; roomId?: number; seasonId?: number; episodeId?: number}
}

function Photos({images}: {images: string[]}) {
  const [index, setIndex] = useState<number>()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (index == null) dialog.current?.close()
    else if (!dialog.current?.open) dialog.current?.showModal()
  }, [index])
  const move = (step: number) => setIndex(current => ((current ?? 0) + images.length + step) % images.length)
  return <>
    <div className="ex-photos" data-size={images.length}>
      {images.map((src, i) => <button key={src} className="watch" onClick={() => setIndex(i)} aria-label={'查看图片 ' + (i + 1)}>
        <Cover src={src}/>
      </button>)}
    </div>
    <dialog ref={dialog} className="ex-lightbox" aria-label="动态图片" onCancel={() => setIndex(undefined)}
      onClick={e => { if (e.target === e.currentTarget) setIndex(undefined) }}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft') move(-1)
        if (e.key === 'ArrowRight') move(1)
      }}>
      {index != null && <>
        <button className="ex-close" aria-label="关闭图片" onClick={() => setIndex(undefined)}><X/></button>
        <img src={images[index]} alt={'动态图片 ' + (index + 1)}/>
        {images.length > 1 && <>
          <button className="ex-prev" aria-label="上一张" onClick={() => move(-1)}><ChevronLeft/></button>
          <button className="ex-next" aria-label="下一张" onClick={() => move(1)}><ChevronRight/></button>
          <span>{index + 1} / {images.length}</span>
        </>}
      </>}
    </dialog>
  </>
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
    </div>
    {post.text && <p>{post.text}</p>}
    {!!post.images.length && <Photos images={post.images}/>}
    {media && target && <button className="ex-attachment" onClick={() => open(target)}>
      <span className="watch"><Cover src={media.cover}/></span>
      <span>{media.title || '播放'}<small>{media.roomId ? <Radio size={16}/> : <CirclePlay size={16}/>}
        {media.roomId ? '进入直播间' : media.bvid ? '播放视频' : '查看剧集'}</small>
      </span>
    </button>}
    {post.original && <PostCard post={post.original}/>}
  </article>
}

export function AllPosts() {
  return <div className="ex-posts">
    <Paged<Post> source="allPosts" rowKey={post => post.id} empty="暂无动态">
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
