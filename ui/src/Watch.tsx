import { useEffect, useRef, useState } from 'react'
import { Check, Clock3, Coins, Copy, Folder, ListVideo, LoaderCircle, MessageCircle, Play, Star, ThumbsUp, X } from 'lucide-react'
import { request } from './bridge'
import { Avatar } from './Cards'
import { useSession } from './context'
import { rememberVideos } from './exploreHistory'
import { Player, type Part } from './Player'
import { watchTarget } from './routes'
import { Blank, PageEnd } from './Views'
import { age, duration, formatCount, playbackUrl, spaceUrl, thumbnail, videoUrl } from './utils'
import type { Page, Video } from './types'
import type { Folder as FolderInfo } from './types'
import { PageTrail } from './pagination'

type Details = {video: Video; aid: number; parts: Part[]; description: string; epId: number
  likes: number; favorites: number; replies: number}
type Comment = {mid: number; name: string; avatar: string; text: string; likes: number; time: number; id: string}

function Comments({aid, total}: {aid: number; total: number}) {
  const {profile, login, open, notify} = useSession()
  const [rows, setRows] = useState<Comment[]>([])
  const [cursor, setCursor] = useState('1')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [text, setText] = useState('')
  const trail = useRef(new PageTrail())
  async function load() {
    if (busy || !cursor) return
    setError('')
    setBusy(true)
    try {
      const data = await request<Page<Comment>>('comments', {aid, page: Number(cursor)})
      const result = trail.current.append(cursor, rows, data, item => item.id)
      setRows(result.items)
      setCursor(result.next)
      if (result.stalled) setError('暂时没有新评论。')
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  async function submit() {
    if (!profile.loggedIn) return login()
    if (!text.trim() || sending) return
    setSending(true)
    try {
      await request('comment', {aid, text: text.trim()})
      notify('评论已发送')
      setText('')
    } catch (e) { notify((e as Error).message) }
    finally { setSending(false) }
  }
  return <section className="watch-comments">
    <h2>评论 <small>{formatCount(total)}</small></h2>
    <form onSubmit={e => {e.preventDefault(); void submit()}}>
      {profile.loggedIn ? <>
        <input placeholder="写下你的评论" maxLength={1000} aria-label="评论内容" value={text}
          readOnly={sending} onChange={e => setText(e.target.value)}/>
        <button className="primary" disabled={sending || !text.trim()}>发布评论</button>
      </> : <button className="text-btn" type="button" onClick={login}><MessageCircle size={16}/>登录后发表评论</button>}
    </form>
    {rows.map(c => <article key={c.id}>
      <button className="comment-name" disabled={!c.mid} onClick={() => open(spaceUrl(c.mid))}>
        <Avatar url={c.avatar} name={c.name}/>{c.name}</button>
      <p>{c.text}</p><small>{age(c.time)} · {formatCount(c.likes)} 赞</small>
    </article>)}
    <PageEnd busy={busy} more={!!cursor} progress={cursor} load={load} retry={load} error={error}/>
  </section>
}

function Reactions({details, part}: {details: Details; part: Part}) {
  const {aid, bvid, epId} = part
  const {profile, login, notify, later, setLater} = useSession()
  const [liked, setLiked] = useState(false)
  const [saved, setSaved] = useState(false)
  const [likes, setLikes] = useState(details.likes)
  const [busy, setBusy] = useState(false)
  const [count, setCount] = useState(1)
  const [choice, setChoice] = useState<'coin' | 'favorite'>()
  const [folders, setFolders] = useState<(FolderInfo & {selected: boolean})[]>()
  const modal = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!profile.loggedIn) return
    void request<{liked: boolean; favorited: boolean}>('actions', {aid}).then(data => {
      setLiked(data.liked)
      setSaved(data.favorited)
    }).catch(() => {})
  }, [aid, profile.loggedIn])
  useEffect(() => {
    if (choice) modal.current?.showModal()
    else modal.current?.close()
  }, [choice])
  async function act(fn: () => Promise<void>) {
    if (!profile.loggedIn) return login()
    if (busy) return
    setBusy(true)
    try { await fn() } catch (e) { notify((e as Error).message) }
    finally { setBusy(false) }
  }
  function prepare(kind: 'coin' | 'favorite') {
    void act(async () => {
      if (kind === 'favorite') setFolders(await request('favoriteFolders', {aid, mid: profile.mid}))
      setChoice(kind)
    })
  }
  return <div className="reactions">
    <button className={liked ? 'on' : ''} aria-pressed={liked} title="点赞" disabled={busy} onClick={() => void act(async () => {
      await request('like', {aid, add: !liked})
      setLikes(n => Math.max(0, n + (liked ? -1 : 1)))
      setLiked(!liked)
    })}><ThumbsUp/>{likes ? formatCount(likes) : '点赞'}</button>
    <button disabled={busy} onClick={() => prepare('coin')}><Coins/>投币</button>
    <button className={saved ? 'on' : ''} disabled={busy} title="收藏" onClick={() => prepare('favorite')}>
      <Star/>{saved ? '已收藏' : '收藏'}</button>
    {bvid && !epId && <button onClick={() => void setLater(bvid, !later.has(bvid))}>
      {later.has(bvid) ? <Check/> : <Clock3/>}稍后再看</button>}
    <button onClick={() => void navigator.clipboard.writeText(epId ? 'https://www.bilibili.com/bangumi/play/ep' + epId :
      videoUrl(bvid) + (part.part > 1 ? '?p=' + part.part : '')).then(
        () => notify('链接已复制'), () => notify('无法访问剪贴板'))}><Copy/>复制链接</button>
    <dialog className="reaction-dialog" ref={modal} onCancel={() => setChoice(undefined)}>
      <div className="row"><h2>{choice === 'coin' ? '为视频投币' : '选择收藏夹'}</h2>
        <button title="关闭" onClick={() => setChoice(undefined)}><X/></button></div>
      {choice === 'coin' ? <>
        <div className="presets">{[1,2].map(n =>
          <button className={n === count ? 'active' : ''} key={n} onClick={() => setCount(n)}>{n} 枚硬币</button>)}</div>
        <button className="primary" onClick={() => void act(async () => {
          setChoice(undefined)
          await request('coin', {aid, count})
          notify('投币成功')
        })}>确认消耗 {count} 枚硬币</button>
      </> : <>
        {!folders?.length && <p>还没有可用的收藏夹</p>}
        {folders?.map(f => <button className="folder-option" onClick={() => void act(async () => {
          setChoice(undefined)
          await request('favorite', {aid, id: f.id, add: !f.selected})
          setSaved(!f.selected || folders.some(g => f.id !== g.id && g.selected))
          notify(f.selected ? '已移出收藏夹' : '已加入收藏夹')
        })} key={f.id}><Folder/><span className="truncate">{f.title}</span>{f.selected ? '移出' : '收藏'}</button>)}
      </>}
    </dialog>
  </div>
}

function Related({bvid}: {bvid: string}) {
  const {open} = useSession()
  const [items, setItems] = useState<Video[]>([])
  useEffect(() => {
    if (!bvid) return
    void request<Video[]>('related', {bvid}).then(setItems).catch(() => {})
  }, [bvid])
  if (!items.length) return null
  return <section className="related">
    <h2>相关推荐</h2>
    {items.map(v => <button key={v.bvid} onClick={() => open(playbackUrl(v))}>
      <div><img src={thumbnail(v.cover)} loading="lazy" alt=""/><time>{duration(v.duration)}</time></div>
      <div><strong title={v.title}>{v.title}</strong><small className="truncate">{v.author}</small>
        {v.views != null && <small><Play size={11}/>{formatCount(v.views)}</small>}</div>
    </button>)}
  </section>
}

export function Watch({query}: {query: string}) {
  const {open, profile} = useSession()
  const [details, setDetails] = useState<Details>()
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
  if (error) return <Blank message={error} retry={() => setRetry(n => n + 1)}/>
  if (!details) return <div className="blank"><LoaderCircle className="spin"/></div>
  const {video: v, parts, epId} = details
  const target = watchTarget(query)
  const part = parts.find(item => epId ? item.epId === epId : item.part === target.part) ?? parts[0]
  const next = parts[parts.indexOf(part) + 1]
  function play(p: Part) {
    open(p.epId ? 'https://www.bilibili.com/bangumi/play/ep' + p.epId : videoUrl(p.bvid) + '?p=' + p.part)
  }
  return <div className="watch-page">
    <section className="watch-main">
      <Player part={part} title={v.title} poster={v.cover} start={target.start} next={next && (() => play(next))}/>
      <h1>{v.title}</h1>
      <div className="watch-stats">
        {v.views != null && <span><Play size={14}/>{formatCount(v.views)} 播放</span>}
        {v.danmaku != null && <span><ListVideo size={15}/>{formatCount(v.danmaku)} 弹幕</span>}
        {!!v.published && <span>{age(v.published)}</span>}
        {v.bvid && <span>{v.bvid}</span>}
      </div>
      <Reactions details={details} part={part}/>
      {details.description && <details className="intro"><summary>视频简介</summary><p>{details.description}</p></details>}
      <Comments aid={part.aid} total={details.replies}/>
    </section>
    <div className="watch-side">
      {v.mid > 0 && <button className="watch-author" onClick={() => open(spaceUrl(v.mid))}>
        <Avatar name={v.author} url={v.avatar}/><span><b className="truncate">{v.author}</b><small>查看个人空间</small></span>
      </button>}
      {parts.length > 1 && <section className="chapters">
        <h2>选集 <small>{parts.indexOf(part) + 1} / {parts.length}</small></h2>
        <div>{parts.map(item => <button className={item === part ? 'selected' : ''} key={item.cid} onClick={() => play(item)}>
          <span className="truncate">{epId ? '' : 'P' + item.part + '  '}{item.title}</span>
          <time>{duration(item.duration)}</time></button>)}</div>
      </section>}
      {!epId && <Related bvid={v.bvid}/>}
    </div>
  </div>
}
