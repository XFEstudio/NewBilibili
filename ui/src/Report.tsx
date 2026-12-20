import { useEffect, useRef, useState } from 'react'
import { Flag, X } from 'lucide-react'
import { request } from './bridge'
import { useSession } from './context'
import './report.css'

const names = {comment:'评论', danmaku:'弹幕', video:'视频', user:'用户', postAuthor:'动态作者'}
type Target = {source: keyof typeof names; label: string; aid?: number; bvid?: string; epId?: number;
  mid?: number; cid?: number; commentId?: string}
type Reason = {id: number; name: string; version: number}
const events = new EventTarget()
export function openReport(target: Target) {
  events.dispatchEvent(new CustomEvent('open', {detail:target}))
}

export function ReportButton({target, compact}: {target: Target; compact?: boolean}) {
  const {profile} = useSession()
  if (target.mid && target.mid === profile.mid) return null
  const title = '举报' + names[target.source]
  return <button type="button" className="report-btn" title={title} aria-label={title}
    onClick={() => openReport(target)}><Flag size={15}/>{!compact && <span>举报</span>}</button>
}

export function Reports() {
  const [target, setTarget] = useState<Target>()
  const {profile, login} = useSession()
  useEffect(() => {
    const show = (e: Event) => {
      if (profile.loggedIn) setTarget((e as CustomEvent<Target>).detail)
      else login()
    }
    events.addEventListener('open', show)
    return () => events.removeEventListener('open', show)
  }, [profile, login])
  return target && profile.loggedIn && <ReportForm target={target} close={() => setTarget(undefined)}/>
}

function ReportForm({target, close}: {target: Target; close: () => void}) {
  const {notify} = useSession()
  const dialog = useRef<HTMLDialogElement>(null)
  const [reasons, setReasons] = useState<Reason[]>()
  const [choice, setChoice] = useState<Reason>()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const {source, label, ...ids} = target
  const other = source === 'comment' && choice?.id === 0 || source === 'danmaku' && choice?.id === 11
  useEffect(() => {
    let active = true
    dialog.current?.showModal()
    setError('')
    void request<Reason[]>('reportReasons', {source}).then(list => {
      if (!list?.length) throw Error('没有可用的举报原因')
      if (active) setReasons(list)
    }).catch(e => { if (active) setError(e.message) })
    return () => { active = false }
  }, [source, attempt])
  async function submit() {
    if (!choice || busy || (other && !text.trim())) return
    setBusy(true)
    setError('')
    try {
      const aid = source === 'video' && !ids.aid ? (await request<{aid:number}>('details', ids)).aid : ids.aid
      if (!await request<boolean>('submitReport', {source, ...ids, aid, reason:choice.id, version:choice.version,
        text: source === 'video' || other ? text.trim() : ''})) throw Error('举报结果未确认，请勿重复提交')
      close()
      notify('举报已提交')
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  return <dialog className="report-dialog" ref={dialog} onCancel={e => busy ? e.preventDefault() : close()}>
    <div className="row"><h2>举报{names[source]}</h2><button title="关闭" disabled={busy} onClick={close}><X size={19}/></button></div>
    <p>{label}</p>
    <div className="report-reasons">
      {reasons?.map(item => <button key={item.id} disabled={busy} aria-pressed={choice === item}
        onClick={() => { setChoice(item); setError('') }}>{item.name}</button>)}
    </div>
    {!reasons && !error && <small>加载举报原因…</small>}
    {(source === 'video' || other) && <textarea maxLength={200} rows={3} disabled={busy}
      placeholder={other ? '请补充具体原因' : '可补充出现问题的时间和具体情况'} value={text} onChange={e => setText(e.target.value)}/>}
    {error && <p role="alert">{error}{!reasons && <button onClick={() => setAttempt(n => n+1)}>重试</button>}</p>}
    <div className="row"><button className="secondary" disabled={busy} onClick={close}>取消</button>
      <button className="primary" disabled={busy || !choice || (other && !text.trim())} onClick={submit}>
        {busy ? '提交中…' : '确认举报'}</button></div>
  </dialog>
}
