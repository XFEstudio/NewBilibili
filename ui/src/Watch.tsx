import { useEffect, useLayoutEffect, useEffectEvent, useRef, useState } from 'react'
import { ChevronLeft, MessageCircle, Share2, Check, Clock3, Copy, Folder, ChevronDown, LoaderCircle, Play, X } from 'lucide-react'
import { DanmakuIcon } from './DanmakuIcon'
import { DownloadButton } from './Download'
import { Preview } from './HoverPreview'
import { onBack } from './phoneNav'
import { phone, request } from './bridge'
import { CreatorPanel } from './Creator'
import { ReportButton } from './Report'
import { ReactionIcon } from './ReactionIcons'
import { useSession } from './context'
import { rememberVideos } from './exploreHistory'
import { Player, type Part } from './Player'
import { watchTarget } from './routes'
import { Blank } from './Views'
import { Comments } from './Comments'
import { age, duration, formatCount, playbackUrl, thumbnail, videoUrl } from './utils'
import type { Video } from './types'
import type { Folder as FolderInfo } from './types'

type Details = {video: Video; aid: number; parts: Part[]; description: string; epId: number
  likes: number; coins: number; favorites: number; replies: number}

function Reactions({details, part}: {details: Details; part: Part}) {
  const {aid, bvid, epId} = part
  const link = epId ? 'https://www.bilibili.com/bangumi/play/ep' + epId :
    videoUrl(bvid) + (part.part > 1 ? '?p=' + part.part : '')
  const {profile, login, notify, later, setLater} = useSession()
  const [liked, setLiked] = useState(false)
  const [saved, setSaved] = useState(false)
  const [contributed, setContributed] = useState(0)
  const [coins, setCoins] = useState(details.coins ?? 0)
  const [favorites, setFavorites] = useState(details.favorites ?? 0)
  const lock = useRef(false)
  const changed = useRef({liked:false, saved:false, coins:false})
  const [likes, setLikes] = useState(details.likes)
  const [busy, setBusy] = useState(false)
  const [count, setCount] = useState(1)
  const [choice, setChoice] = useState<'coin' | 'favorite'>()
  const [folders, setFolders] = useState<(FolderInfo & {selected: boolean})[]>()
  const modal = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!profile.loggedIn) return
    let active = true
    void request<{liked: boolean; favorited: boolean; coins: number}>('actions', {aid}).then(data => {
      if (!active) return
      if (!changed.current.coins) setContributed(data.coins ?? 0)
      if (!changed.current.liked) setLiked(data.liked)
      if (!changed.current.saved) setSaved(data.favorited)
    }).catch(() => {})
    return () => { active = false }
  }, [aid, profile.loggedIn])
  useEffect(() => {
    if (choice) modal.current?.showModal()
    else modal.current?.close()
  }, [choice])
  async function act(fn: () => Promise<void>) {
    if (!profile.loggedIn) return login()
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try { await fn() } catch (e) { notify((e as Error).message) }
    finally { lock.current = false; setBusy(false) }
  }
  function prepare(kind: 'coin' | 'favorite') {
    void act(async () => {
      if (kind === 'favorite') setFolders(await request('favoriteFolders', {aid, mid: profile.mid}))
      setChoice(kind)
    })
  }
  function like() {
    void act(async () => {
      await request('like', {aid, add: !liked})
      changed.current.liked = true
      setLikes(n => Math.max(0, n + (liked ? -1 : 1)))
      setLiked(!liked)
      notify(liked ? '已取消点赞' : '已点赞')
    })
  }
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (busy || choice || e.repeat || e.isComposing || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey ||
      document.querySelector('dialog[open]') || (e.target instanceof HTMLElement &&
      (e.target.isContentEditable || e.target.closest('input:not([type="range"]),textarea,select,[role=textbox]')))) return
    switch (e.key.toLowerCase()) {
      case 'q': like(); break
      case 'w': prepare('coin'); break
      case 'e': prepare('favorite'); break
      default: return
    }
    e.preventDefault()
  })
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => shortcut(e)
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [])
  return <div className="reactions">
    <button aria-label={liked ? "取消点赞" : "点赞"} className={liked ? 'on' : ''} aria-pressed={liked} title="点赞" aria-keyshortcuts="Q" disabled={busy} onClick={like}>
      <ReactionIcon kind="like"/>{likes ? formatCount(likes) : '点赞'}</button>
    <button aria-label="投币" className={contributed ? 'on' : ''} disabled={busy} title="投币" aria-keyshortcuts="W" onClick={() => prepare('coin')}>
      <ReactionIcon kind="coin"/>{coins ? formatCount(coins) : '投币'}</button>
    <button aria-label="收藏" className={saved ? 'on' : ''} aria-pressed={saved} disabled={busy} title="收藏" aria-keyshortcuts="E" onClick={() => prepare('favorite')}>
      <ReactionIcon kind="star"/>{favorites ? formatCount(favorites) : saved ? '已收藏' : '收藏'}</button>
    {phone && <button aria-label="分享" onClick={()=>void request('share',{query:link}).catch(e=>notify(e.message))}>
      <Share2/>分享</button>}
    <div className="watch-tools">
      <DownloadButton part={part} title={details.video.title}/>
      {bvid && !epId && <button title="稍后再看" onClick={() => void setLater(bvid, !later.has(bvid))}>
        {later.has(bvid) ? <Check/> : <Clock3/>}<span>稍后再看</span></button>}
      <button title="复制链接" onClick={() => void navigator.clipboard.writeText(link).then(
          () => notify('链接已复制'), () => notify('无法访问剪贴板'))}><Copy/><span>复制</span></button>
      <ReportButton target={{source:'video', aid, label:details.video.title}}/>
    </div>
    <dialog className="reaction-dialog" ref={modal} onCancel={() => setChoice(undefined)}>
      <div className="row"><h2>{choice === 'coin' ? '为视频投币' : '选择收藏夹'}</h2>
        <button title="关闭" onClick={() => setChoice(undefined)}><X/></button></div>
      {choice === 'coin' ? <>
        <div className="presets">{[1,2].map(n =>
          <button className={n === count ? 'active' : ''} key={n} onClick={() => setCount(n)}>{n} 枚硬币</button>)}</div>
        <button className="primary" onClick={() => void act(async () => {
          setChoice(undefined)
          await request('coin', {aid, count})
          changed.current.coins = true
          setContributed(n => n + count)
          setCoins(n => n + count)
          notify('投币成功')
        })}>确认消耗 {count} 枚硬币</button>
      </> : <>
        {!folders?.length && <p>还没有可用的收藏夹</p>}
        {folders?.map(f => <button className="folder-option" onClick={() => void act(async () => {
          setChoice(undefined)
          await request('favorite', {aid, id: f.id, add: !f.selected})
          const nowSaved = !f.selected || folders.some(g => f.id !== g.id && g.selected)
          const before = folders.some(g => g.selected)
          setFavorites(n => Math.max(0, n + Number(nowSaved) - Number(before)))
          changed.current.saved = true
          setSaved(nowSaved)
          notify(f.selected ? '已移出收藏夹' : '已加入收藏夹')
        })} key={f.id}><Folder/><span className="truncate">{f.title}</span>{f.selected ? '移出' : '收藏'}</button>)}
      </>}
    </dialog>
  </div>
}

function Related({items}: {items: Video[]}) {
  const {open} = useSession()
  if (!items.length) return null
  return <section className="related">
    <h2>相关推荐</h2>
    {items.map(v => <button key={v.bvid} onClick={() => open(playbackUrl(v))}>
      <div><img src={thumbnail(v.cover)} loading="lazy" alt=""/><Preview video={v}/><time>{duration(v.duration)}</time></div>
      <div><strong title={v.title}>{v.title}</strong><small className="truncate">{v.author}</small>
        {v.views != null && <small><Play size={11}/>{formatCount(v.views)}</small>}</div>
    </button>)}
  </section>
}

type MobilePlayer = {back:()=>void;story?:()=>void;detect?:(portrait:boolean)=>void;poster?:string;remember?:(cover:string,title:string)=>void;move?:(step:number)=>void}
export function Watch({query,mobile}: {query: string;mobile?:MobilePlayer}) {
  const story=!!mobile?.move
  const [wide,setWide]=useState(false)
  const [fill,zoom]=useState(false)
  const [comments,showComments]=useState(false)
  const scroll=useRef<HTMLDivElement>(null)
  const [commentsLoaded,loadComments]=useState(false)
  const selectedTab=useRef(0)
  useEffect(()=>{if(story) {showComments(false);selectedTab.current=0}},[story])
  useEffect(()=>{
    if(!mobile) return
    const source=wide?'wide':story?'story':'normal'
    void request('display',{source}).catch(()=>{})
  },[wide,story,!!mobile])
  useEffect(()=>{
    if(!mobile) return
    return onBack(()=>{
      if(comments && story){showComments(false);return true}
      if(wide){setWide(false);return true}
      return false
    })
  },[wide,story,comments,!!mobile])
  const {open, profile} = useSession()
  const [details, setDetails] = useState<Details>()
  const [autoNext, setAutoNext] = useState(() => localStorage.getItem('autoNext') === 'true')
  const [related, setRelated] = useState<Video[]>([])
  const relatedId = details && !details.epId ? details.video.bvid : ''
  useEffect(() => {
    if (!relatedId) return
    let active = true
    void request<Video[]>('related', {bvid: relatedId})
      .then(items => { if (active) setRelated(items) }).catch(() => {})
    return () => { active = false }
  }, [relatedId])
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let canceled = false
    setError('')
    void request<Details>('details', watchTarget(query)).then(data => {
      if (!canceled) {
        if (!data.epId) rememberVideos(profile, [data.video])
        setDetails(data)
      }
    }).catch(e => { if (!canceled) setError(e.message) })
    return () => { canceled = true }
  }, [query, retry, profile])
  const target = watchTarget(query)
  const part = details && (details.parts.find(item => details.epId ? item.epId === details.epId : item.part === target.part) ?? details.parts[0])
  useLayoutEffect(()=>{
    if(details) mobile?.remember?.(details.video.cover,details.video.title)
    if(part?.portrait!=null) mobile?.detect?.(part.portrait)
  },[part])
  useEffect(()=>{
    const pane=scroll.current
    if(!pane) return
    const resize=new ResizeObserver(()=>{if(pane.clientWidth) pane.scrollLeft=selectedTab.current*pane.clientWidth})
    resize.observe(pane)
    return ()=>resize.disconnect()
  },[story,part])
  if (error) return <Blank message={error} retry={() => setRetry(n => n + 1)}>{mobile && <button className="text-btn" onClick={mobile.move?()=>mobile.move!(1):mobile.back}>{story?"下一条":"返回"}</button>}</Blank>
  if (!details || !part) return <div className="blank m-loading">
    {mobile?.poster && <><img className="m-haze" alt="" src={mobile.poster}/><img alt="" src={mobile.poster}/></>}<LoaderCircle className="spin"/></div>
  const {video: v, parts, epId} = details
  const next = parts[parts.indexOf(part) + 1]
  function play(p: Part) {
    open(p.epId ? 'https://www.bilibili.com/bangumi/play/ep' + p.epId : videoUrl(p.bvid) + '?p=' + p.part)
  }
  const chapters = parts.length > 1 && <section className="chapters">
        <h2>选集 <small>{parts.indexOf(part) + 1} / {parts.length}</small>
          <label><input type="checkbox" checked={autoNext} onChange={e => {
            localStorage.setItem('autoNext', String(e.target.checked))
            setAutoNext(e.target.checked)
          }}/>自动连播</label>
        </h2>
        <div>{parts.map(item => <button className={item === part ? 'selected' : ''} key={item.cid} onClick={() => play(item)}>
          <span className="truncate">{epId ? '' : 'P' + item.part + '  '}{item.title}</span>
          <time>{duration(item.duration)}</time><Preview video={item} floating/></button>)}</div>
      </section>
  if(mobile) return <div className={'m-watch'+(story?' story':'')+(wide?' wide':'')+(fill?' fit':'')}>
    <div className="m-stage">
      <Player autoNext={!story && autoNext} part={part} related={related} title={v.title} poster={v.cover} start={target.start}
        next={next && (()=>play(next))} mobile={{wide,flip:()=>setWide(!wide),move:mobile.move,story:mobile.story,detect:mobile.detect}}/>
      <div className="m-overlay">
        <button aria-label="返回" onClick={mobile.back}><ChevronLeft size={27}/></button>
        {wide && <span className="truncate">{v.title}</span>}
        {!wide && story && <button className="m-zoom" onClick={()=>zoom(!fill)}>{fill?'完整画面':'铺满屏幕'}</button>}
      </div>
    </div>
    {story ? <>
      <div className="m-caption">
        {!!v.mid && <CreatorPanel video={v} story/>}
        <button onClick={()=>open(query)}>{v.title}</button>
      </div>
      <div className="m-stack">
        <Reactions details={details} part={part}/>
        <button onClick={()=>showComments(true)} aria-label="评论"><MessageCircle fill="white"/>{formatCount(details.replies)}</button>
      </div>
      {comments && <div className="m-scrim" onClick={e=>{if(e.target===e.currentTarget)showComments(false)}}>
        <section className="m-sheet"><button aria-label="关闭评论" onClick={()=>showComments(false)}><X size={20}/></button>
          <Comments aid={part.aid} total={details.replies}/></section></div>}
    </> : <>
      <div className="m-tabs m-switch">{['简介','评论 '+formatCount(details.replies)].map((tab,i)=>
        <button key={tab} aria-pressed={comments===!!i} onClick={()=>{
          const pane=scroll.current
          if(i)loadComments(true)
          if(pane)pane.scrollTo({left:pane.clientWidth*i,behavior:'smooth'})
        }}>{tab}</button>)}</div>
      <div className="m-panes" ref={scroll} onScroll={e=>{
        const pane=e.currentTarget
        if(!pane.clientWidth)return
        if(pane.scrollLeft>0)loadComments(true)
        selectedTab.current=Number(pane.scrollLeft>=pane.clientWidth/2)
        showComments(!!selectedTab.current)
      }}>
        <div className="m-details">
          {v.mid>0 && <CreatorPanel video={v}/>}
          <details className="m-desc"><summary>{v.title}<ChevronDown size={17}/></summary>
            <p>{details.description}</p><small>{v.bvid}</small></details>
          <div className="watch-stats">
            {v.views!=null && <span><Play size={13}/>{formatCount(v.views)}</span>}
            {v.danmaku!=null && <span><DanmakuIcon size={15}/>{formatCount(v.danmaku)}</span>}
            {!!v.published && <span>{age(v.published)}</span>}
          </div>
          <Reactions details={details} part={part}/>
          {chapters}
          {!epId && <Related items={related}/>}
        </div>
        <div className="m-details">{commentsLoaded && <Comments aid={part.aid} total={details.replies}/>}</div>
      </div>
    </>}
  </div>
  return <div className="watch-page">
    <section className="watch-main">
      <div className="watch-stage">
        <Player autoNext={autoNext} part={part} related={related} title={v.title} poster={v.cover} start={target.start} next={next && (() => play(next))}/>
        <button className="watch-boundary" aria-label="查看视频简介和评论" title="查看视频简介和评论"
          onClick={e => e.currentTarget.parentElement?.nextElementSibling?.scrollIntoView({behavior:'smooth'})}><ChevronDown size={14}/></button>
      </div>
      <div className="watch-below">
        {details.description && <details className="intro" open><summary>视频简介</summary><p>{details.description}</p></details>}
        <Comments aid={part.aid} total={details.replies}/>
      </div>
    </section>
    <div className="watch-side">
      {v.mid > 0 && <CreatorPanel key={v.mid + ":" + profile.mid} video={v}/>}
      <div className="watch-info">
        <h1 title={v.title}>{v.title}</h1>
        <div className="watch-stats">
          {v.views != null && <span><Play size={14}/>{formatCount(v.views)} 播放</span>}
          {v.danmaku != null && <span><DanmakuIcon size={16}/>{formatCount(v.danmaku)} 弹幕</span>}
          {!!v.published && <span>{age(v.published)}</span>}
          {v.bvid && <span>{v.bvid}</span>}
        </div>
        <Reactions key={part.aid + ":" + profile.mid} details={details} part={part}/>
      </div>
      {chapters}
      {!epId && <Related items={related}/>}
    </div>
  </div>
}
