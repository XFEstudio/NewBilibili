import { useEffect, useRef, useState } from 'react'
import { ListVideo, LoaderCircle, X } from 'lucide-react'
import { Preview } from './HoverPreview'
import { request } from './bridge'
import { useSession } from './context'
import { duration, videoUrl } from './utils'
import type { Part } from './Player'
import type { Video } from './types'

export function Parts({video}: {video: Video}) {
  const {open} = useSession()
  const dialog = useRef<HTMLDialogElement>(null)
  const [parts, setParts] = useState<Part[]>()
  const [error, setError] = useState('')
  const [show, setShow] = useState(false)
  useEffect(() => {
    if (!show) { dialog.current?.close(); return }
    dialog.current?.showModal()
    if (parts) return
    let active = true
    setError('')
    void request<{parts: Part[]}>('details', {bvid:video.bvid}).then(data => {
      if (active) setParts(data.parts)
    }).catch(e => { if (active) setError(e.message) })
    return () => { active = false }
  }, [video.bvid, show, parts])
  return <>
    <button className="card-parts" title="查看分P" onClick={() => setShow(true)}><ListVideo size={15}/>
      {parts?.length ? parts.length + 'P' : '分P'}</button>
    {show && <dialog className="parts-dialog reaction-dialog" ref={dialog} onCancel={() => setShow(false)}>
      <div className="row"><strong className="truncate">{video.title}</strong><button title="关闭" onClick={() => setShow(false)}><X size={18}/></button></div>
      {error || (!parts ? <LoaderCircle className="spin"/> : parts.map(p =>
        <button key={p.cid} className="folder-option" onClick={() => {
          setShow(false)
          open(p.epId ? 'https://www.bilibili.com/bangumi/play/ep' + p.epId : videoUrl(p.bvid) + '?p=' + p.part)
        }}>
          P{p.part}<span className="truncate">{p.title}</span><time>{duration(p.duration)}</time><Preview video={p} floating/>
        </button>))}
    </dialog>}
  </>
}
