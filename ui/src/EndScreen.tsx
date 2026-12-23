import {useLayoutEffect, useRef, useState} from 'react'
import {ChevronLeft, ChevronRight, RotateCcw, SkipForward} from 'lucide-react'
import {Preview} from './HoverPreview'
import {useSession} from './context'
import type {Video} from './types'
import {duration, playbackUrl, thumbnail} from './utils'

// Leave room above the controls for a title, a row of actions, and visible frozen comments.
export function endLayout(width: number, height: number) {
  const columns = width < 470 ? 2 : 3
  const rows = height >= 330 && height >= width * .39 ? 2 : 1
  return {columns, rows, perPage: columns * rows}
}

export function EndScreen({items, replay, next}: {items: Video[]; replay: () => void; next?: () => void}) {
  const {open} = useSession()
  const panel = useRef<HTMLDivElement>(null)
  const [layout, resize] = useState(() => endLayout(800, 450))
  const [offset, setOffset] = useState(0)
  useLayoutEffect(() => {
    const el = panel.current!
    const measure = () => resize(endLayout(el.clientWidth, el.clientHeight))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const {columns, rows, perPage} = layout
  const page = Math.floor(offset / perPage)
  const count = Math.ceil(items.length / perPage)
  const videos = items.slice(page * perPage, (page + 1) * perPage)
  return <div className="end-screen" ref={panel} aria-label="播放结束">
    <div className="end-head">
      <button className="replay" onClick={replay}><RotateCcw size={16}/>重新播放</button>
      {next && <button onClick={next}><SkipForward size={16}/>下一集</button>}
      {!!items.length && <strong>相关推荐</strong>}
      {count > 1 && <div className="end-pages">
        <button title="上一页推荐" onClick={() => setOffset((page || count) * perPage - perPage)}><ChevronLeft/></button>
        <span>{page + 1} / {count}</span>
        <button title="下一页推荐" onClick={() => setOffset((page + 1) % count * perPage)}><ChevronRight/></button>
      </div>}
    </div>
    {!!videos.length && <div className="end-videos" style={{
      gridTemplateColumns: 'repeat(' + columns + ', 1fr)',
      gridTemplateRows: 'repeat(' + Math.min(rows, Math.ceil(videos.length / columns)) + ', minmax(0, 1fr))',
    }}>
      {videos.map(v => <button key={v.bvid} title={v.title + ' · ' + v.author} onClick={() => open(playbackUrl(v))}>
        <img src={thumbnail(v.cover)} alt=""/>
        <Preview video={v}/>
        <time>{duration(v.duration)}</time>
        <span className="truncate">{v.title}</span>
      </button>)}
    </div>}
  </div>
}
