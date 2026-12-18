import { useRef, useState } from 'react'
import { ChevronDown, ChevronUp, CornerUpLeft, Quote } from 'lucide-react'
import { request } from './bridge'
import { Avatar } from './Cards'
import { commentSubmission, commentText, quoteDraft, replyPrefix, type ReplyTarget, type VideoComment } from './commentText'
import { useSession } from './context'
import { PageTrail } from './pagination'
import type { Page } from './types'
import { age, formatCount, spaceUrl } from './utils'
import { PageEnd } from './Views'
import './comments.css'

function useCommentPages(aid: number, root?: string) {
  const [rows, setRows] = useState<VideoComment[]>([])
  const [cursor, setCursor] = useState('1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const trail = useRef(new PageTrail())
  async function load() {
    if (busy || !cursor) return
    setError('')
    setBusy(true)
    try {
      const page = Number(cursor)
      const data = root ? await request<Page<VideoComment>>('replies', {aid, root, page})
        : await request<Page<VideoComment>>('comments', {aid, page})
      const result = trail.current.append(cursor, rows, data, item => item.id)
      setRows(result.items)
      setCursor(result.next)
      if (result.stalled) setError('暂时没有新评论。')
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  return {rows, end: <PageEnd busy={busy} more={!!cursor} progress={cursor} load={load} retry={load} error={error}/>}
}

function Editor({aid, target, quote, close}: {
  aid: number; target?: ReplyTarget; quote?: boolean; close?: () => void
}) {
  const {profile, login, notify} = useSession()
  const [text, setText] = useState(() => quote && target ? quoteDraft(target) : '')
  const [sending, setSending] = useState(false)
  const maxLength = 1000 - replyPrefix(target).length
  async function submit() {
    if (!profile.loggedIn) return login()
    if (!text.trim() || sending) return
    setSending(true)
    try {
      await request('comment', commentSubmission(aid, text, target))
      notify(target ? '回复已发送' : '评论已发送')
      setText('')
      close?.()
    } catch (e) { notify((e as Error).message) }
    finally { setSending(false) }
  }
  if (!profile.loggedIn) return <button className="text-btn comment-login" onClick={login}>登录后发表评论</button>
  return <form className={target ? 'reply-form' : 'comment-form'} onSubmit={e => { e.preventDefault(); void submit() }}>
    {target ? <>
      <label>回复 @{target.comment.name}
        <textarea autoFocus rows={quote ? 3 : 2} aria-label="回复内容" placeholder="写下你的回复"
          maxLength={maxLength} value={text} readOnly={sending} onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.repeat) return
            if (e.key === 'Escape' && !sending) close?.()
            if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); void submit() }
          }}/>
      </label>
      <small>{text.length} / {maxLength}</small>
      <button type="button" disabled={sending} onClick={close}>取消</button>
    </> : <input placeholder="写下你的评论" maxLength={maxLength} aria-label="评论内容" value={text}
      readOnly={sending} onChange={e => setText(e.target.value)}/>}
    <button className="primary" disabled={sending || !text.trim()}>{target ? '发布回复' : '发布评论'}</button>
  </form>
}

function ParentQuote({aid, root, parent, name, source}: {
  aid: number; root: string; parent: string; name: string; source?: VideoComment
}) {
  const [loaded, setLoaded] = useState<VideoComment>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const original = source ?? loaded
  const author = original?.name || name
  async function locate() {
    if (source) {
      const node = document.getElementById('comment-' + parent)
      node?.focus({preventScroll: true})
      node?.scrollIntoView({block: 'center'})
    } else if (!busy && !loaded) {
      setBusy(true)
      setError('')
      try { setLoaded(await request<VideoComment>('commentDetail', {aid, root, commentId: parent})) }
      catch (e) { setError((e as Error).message) }
      finally { setBusy(false) }
    }
  }
  const excerpt = original && commentText(original, root).body
  const content = <>
    <CornerUpLeft size={14}/>
    {author && <strong className="truncate">@{author}</strong>}
    <span>{excerpt || (busy ? '正在查看…' : error || '查看原评论')}</span>
  </>
  if (!source && loaded) return <div className="comment-quote">{content}</div>
  return <button className="comment-quote" onClick={locate} disabled={busy}
    title={source ? '定位到原评论' : error ? '重试' : '查看原评论'}>{content}</button>
}

function CommentItem({aid, root, comment, visible, onEditing}: {
  aid: number; root: string; comment: VideoComment; visible?: Map<string, VideoComment>
  onEditing?: (item: VideoComment, active: boolean) => void
}) {
  const {open, login, profile} = useSession()
  const [editing, setEditing] = useState<'reply' | 'quote'>()
  const {parent, name, body} = commentText(comment, root)
  function edit(mode?: 'reply' | 'quote') {
    if (mode && !profile.loggedIn) return login()
    setEditing(mode)
    onEditing?.(comment, !!mode)
  }
  return <div className="comment-item" tabIndex={-1} id={'comment-' + comment.id}>
    <button className="comment-name" disabled={!comment.mid} onClick={() => open(spaceUrl(comment.mid))}>
      <Avatar url={comment.avatar} name={comment.name}/><span className="truncate">{comment.name}</span>
    </button>
    {parent && <ParentQuote aid={aid} root={root} parent={parent} name={name} source={visible?.get(parent)}/>}
    <p>{body}</p>
    <div className="comment-actions">
      <small>{age(comment.time)} · {formatCount(comment.likes)} 赞</small>
      {!editing && <>
        <button onClick={() => edit('reply')}>回复</button>
        <button onClick={() => edit('quote')}><Quote size={13}/>引用</button>
      </>}
    </div>
    {editing && <Editor aid={aid} target={{root, comment}} quote={editing === 'quote'} close={() => edit()}/>}
  </div>
}

function Replies({aid, comment}: {aid: number; comment: VideoComment}) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState<VideoComment[]>([])
  const {rows, end} = useCommentPages(aid, comment.id)
  const list = expanded ? rows : comment.preview?.slice(0, 2) ?? []
  const visible = new Map(list.map(item => [item.id, item]))
  // A hot preview may not be on the first chronological page. Keep open editors
  // mounted while expanding or collapsing, including drafts awaiting a response.
  for (const item of editing) visible.set(item.id, item)
  function onEditing(item: VideoComment, active: boolean) {
    setEditing(items => active ? [...items, item] : items.filter(row => row.id !== item.id))
  }
  const count = comment.replyCount ?? list.length
  return <div className="comment-replies">
    <button className="reply-toggle" aria-expanded={expanded} onClick={event => {
      if (expanded) event.currentTarget.parentElement?.scrollIntoView({block: 'start'})
      setExpanded(!expanded)
    }}>
      {expanded ? <><ChevronUp size={15}/>收起回复</> : <><ChevronDown size={15}/>查看全部 {count} 条回复</>}
    </button>
    {Array.from(visible.values(), item => <CommentItem key={item.id} aid={aid} root={comment.id} comment={item}
      visible={visible} onEditing={onEditing}/>)}
    {expanded && end}
  </div>
}

function CommentList({aid}: {aid: number}) {
  const {rows, end} = useCommentPages(aid)
  return <>
    <Editor aid={aid}/>
    {rows.map(comment => <article key={comment.id} className="comment-thread">
      <CommentItem aid={aid} root={comment.id} comment={comment}/>
      {!!(comment.replyCount || comment.preview?.length) && <Replies aid={aid} comment={comment}/>}
    </article>)}
    {end}
  </>
}

export function Comments({aid, total}: {aid: number; total: number}) {
  const {profile} = useSession()
  return <section className="watch-comments">
    <h2>评论 <small>{formatCount(total)}</small></h2>
    <CommentList key={aid + ':' + profile.mid} aid={aid}/>
  </section>
}
