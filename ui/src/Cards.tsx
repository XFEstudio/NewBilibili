import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Ban, Check, CircleMinus, Clock3, Copy, Ellipsis, Flag, ImageOff, ListVideo, UserRound } from 'lucide-react'
import { DanmakuIcon } from './DanmakuIcon'
import { HoverPreview } from './HoverPreview'
import { Parts } from './Parts'
import { openReport } from './Report'
import { useSession } from './context'
import { rememberVideos } from './exploreHistory'
import type { Video } from './types'
import { age, duration, formatCount, playbackUrl, spaceUrl, thumbnail, videoUrl } from './utils'

export function Avatar({url, name}: {url?: string | null; name: string}) {
  const [failed, setFailed] = useState(false)
  return <span className="avatar">
    {!url || failed ? name.slice(0, 1) :
      <img src={thumbnail(url, true)} loading="lazy" alt="" onError={() => setFailed(true)} />}
  </span>
}

function Cover({url}: {url: string}) {
  const [source, setSource] = useState(thumbnail(url))
  if (!source) return <ImageOff className="image-missing" />
  return <img className="cover" loading="lazy" src={source} alt=""
    onLoad={e => e.currentTarget.dataset.loaded = 'true'}
    onError={() => setSource(source === url ? '' : url)} />
}

type CardProps = { video: Video; rank?: number; onRemove?: (bvid: string) => void; home?: boolean; parts?: boolean; preview?: boolean; hover?: (id?: string) => void }

function VideoCard({video: v, rank, onRemove, home, parts, preview, hover}: CardProps) {
  const {open, later, setLater, prefs, save, notify, profile} = useSession()
  const [point, setPoint] = useState<{left: number; top: number}>()
  const menu = useRef<HTMLDivElement>(null)
  const hasLater = !!onRemove || later.has(v.bvid)
  useEffect(() => {
    if (!point) return
    const close = (e: Event) => { if (!menu.current?.contains(e.target as Node)) setPoint(undefined) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setPoint(undefined) }
    window.addEventListener('pointerdown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', key)
    }
  }, [point])

  function showMenu(e: MouseEvent) {
    hover?.()
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    const isContext = e.type === 'contextmenu'
    const x = isContext ? e.clientX : rect.right - 194
    const y = isContext ? e.clientY : rect.bottom + 4
    setPoint({left: Math.max(8, Math.min(x, window.innerWidth - 210)), top: Math.min(y, window.innerHeight - 250)})
  }
  function showCreator() {
    rememberVideos(profile, [v])
    open(spaceUrl(v.mid))
  }
  const play = () => open(playbackUrl(v))
  async function toggleLater() {
    const ok = await setLater(v.bvid, !hasLater)
    if (ok && hasLater) onRemove?.(v.bvid)
  }
  return <article className="video-card" data-bvid={v.bvid} data-followed={!!v.followed} onContextMenu={showMenu}>
    <div className="thumbnail" onPointerEnter={e => { if (e.pointerType !== 'touch') hover?.(v.epId ? "ep"+v.epId : v.bvid) }}
      onPointerLeave={() => hover?.()} onPointerDown={() => hover?.()}>
      <button className="watch" aria-label={'播放 ' + v.title} onClick={play}>
        <Cover url={v.cover} />
        {preview && <HoverPreview video={v}/>}
        {rank ? <span className={'rank ' + (rank <= 3 ? 'top-rank' : '')}>{rank}</span> :
          v.followed && <span className="follow-label"><Check size={12} strokeWidth={3}/>已关注</span>}
        <span className="stats">
          {v.views != null && <span className="plays"><svg viewBox="0 0 20 20" aria-hidden="true">
            <rect x="2" y="2" width="16" height="16" rx="4.2" stroke="currentColor" fill="none"/>
            <path d="M8 6.6 13.2 10 8 13.4Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/>
          </svg>{formatCount(v.views)}</span>}
          {v.danmaku != null && <span className="danmaku" title="弹幕数"><DanmakuIcon />{formatCount(v.danmaku)}</span>}
          {v.progress != null && v.progress > 0 && !v.views &&
            <span>{v.progress >= v.duration ? '已看完' : '看到 ' + duration(v.progress)}</span>}
          <time>{v.duration ? duration(v.duration) : ''}</time>
        </span>
        {!!v.progress && v.progress > 0 && v.duration > 0 &&
          <span className="progress" style={{width: Math.min(100, 100*v.progress/v.duration) + '%'}} />}
      </button>
      {parts && !v.epId && <Parts video={v}/>}
      {!v.epId && <button className="later" onClick={toggleLater} title={hasLater ? '移出稍后再看' : '添加至稍后再看'}>
        {hasLater ? <Check size={18}/> : <Clock3 size={18}/>}
      </button>}
    </div>
    <div className="card-body">
      <button onClick={play} className="video-title" title={v.title}><span>{v.title}</span></button>
      <div className="card-bottom">
        <button className="author" title={v.author} onClick={v.epId ? play : showCreator}>
          {v.epId ? <ListVideo size={15}/> : v.avatar ? <Avatar key={v.avatar} url={v.avatar} name={v.author} /> : <span className="up-badge">UP</span>}
          <span className="truncate">{v.author}</span>
        </button>
        {!!v.published && <span className="published">·&nbsp; {age(v.published)}</span>}
        <button className="more" title="更多操作" onClick={showMenu}><Ellipsis size={18}/></button>
      </div>
    </div>
    {point && <div className="popup card-menu" ref={menu} style={point} onClick={() => setPoint(undefined)}>
      {!v.epId && <button onClick={toggleLater}><Clock3/>{hasLater ? '移出稍后再看' : '添加至稍后再看'}</button>}
      {!v.epId && <button onClick={showCreator}><UserRound/>查看 UP 主</button>}
      <button onClick={() => navigator.clipboard.writeText(v.epId ? playbackUrl(v) : videoUrl(v.bvid)).then(
        () => notify('已复制视频链接'), () => notify('无法访问剪贴板'))}><Copy/>复制链接</button>
      <button onClick={() => openReport({source:'video', bvid:v.bvid, epId:v.epId || 0, label:v.title})}><Flag/>举报视频</button>
      {home && <>
        <hr/>
        <button onClick={() => {
          save({hiddenIds: [...prefs.hiddenIds, v.bvid]})
          notify('已从首页隐藏此视频')
        }}><CircleMinus/>不感兴趣</button>
        <button onClick={() => {
          save({blockedCreators: [...prefs.blockedCreators, v.mid], names: {...prefs.names, [v.mid]: v.author}})
          notify('已屏蔽此 UP 主，可在偏好设置中恢复')
        }}><Ban/>不推荐此 UP 主</button>
      </>}
    </div>}
  </article>
}

export function Cards({videos, ranking, home, onRemove, previewEnabled = true, parts}: {
  videos: Video[]; ranking?: boolean; home?: boolean; previewEnabled?: boolean; parts?: boolean; onRemove?: (id: string) => void
}) {
  const {profile} = useSession()
  const [preview, setPreview] = useState('')
  const timer = useRef(0)
  function hover(id?: string) {
    clearTimeout(timer.current)
    setPreview('')
    if (id && !document.hidden) timer.current = window.setTimeout(() => setPreview(id), 360)
  }
  useEffect(() => {
    if (!previewEnabled) return
    const probe = (window as Window & {__newbilibiliPreviewProbe?: Record<string, unknown>}).__newbilibiliPreviewProbe
    if (probe) probe.hover = hover
    const stop = () => hover()
    window.addEventListener('blur', stop)
    document.addEventListener('visibilitychange', stop)
    document.addEventListener('scroll', stop, true)
    return () => {
      stop()
      if (probe) delete probe.hover
      window.removeEventListener('blur', stop)
      document.removeEventListener('visibilitychange', stop)
      document.removeEventListener('scroll', stop, true)
    }
  }, [previewEnabled])
  useEffect(() => rememberVideos(profile, videos), [profile, videos])
  return <div className="cards">
    {videos.map((video, i) =>
      <VideoCard key={video.epId ?? video.bvid} video={video} rank={ranking ? i+1 : undefined} home={home} onRemove={onRemove}
        parts={parts} hover={previewEnabled ? hover : undefined} preview={previewEnabled && !!preview && (video.epId ? "ep"+video.epId : video.bvid) === preview} />)}
  </div>
}

export function Skeleton() {
  return <div className="cards" role="status" aria-label="正在获取视频">
    {Array.from({length: 12}, (_, i) => <div className="placeholder" key={i}><div/><i/><i/></div>)}
  </div>
}
