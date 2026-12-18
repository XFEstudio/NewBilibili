import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Check, ChevronDown, Expand, LoaderCircle, Maximize, Minimize, Pause, PictureInPicture2, Play,
  RefreshCw, Repeat1, Shrink, SkipForward, Volume2, VolumeX, X } from 'lucide-react'
import { api, request } from './bridge'
import { useSession } from './context'
import { DanmakuBar, DanmakuOverlay, useDanmaku } from './Danmaku'
import { attachDash, playable, type Quality, type Streams } from './dash'
import { EndScreen } from './EndScreen'
import type { Video } from './types'
import { leftArrow } from './leftArrow'
import { duration } from './utils'
import './player.css'

export type Part = {aid: number; cid: number; bvid: string; part: number; epId: number; title: string; duration: number}
type PlayerProps = {autoNext: boolean; related: Video[]; part: Part; start: number; title: string; poster: string; next?: () => void}
const rates = [.5, .75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const clamp = (x: number, max: number) => Math.min(max, Math.max(x, 0))
const fmt = (x: number) => duration(Math.floor(x))
const slider = (fraction: number) => ({'--value': fraction * 100 + '%'} as CSSProperties)

function Timeline({player}: {player: RefObject<HTMLVideoElement | null>}) {
  const [length, setLength] = useState(0)
  const [time, setTime] = useState(0)
  const [buffer, setBuffer] = useState(0)
  const [preview, setPreview] = useState<number>()
  const [seek, setSeek] = useState<number>()
  useEffect(() => {
    const v = player.current!
    const update = () => {
      setLength(Number.isFinite(v.duration) ? v.duration : 0)
      setTime(v.currentTime)
      let end = 0
      for (let i = 0; i < v.buffered.length; i++)
        if (v.buffered.start(i) <= v.currentTime + .1 && v.buffered.end(i) >= v.currentTime)
          end = v.buffered.end(i)
      setBuffer(end)
    }
    const events = ['durationchange', 'timeupdate', 'progress', 'emptied']
    events.forEach(name => v.addEventListener(name, update))
    update()
    return () => events.forEach(name => v.removeEventListener(name, update))
  }, [player])
  const position = seek ?? time
  return <>
    <div className="seekbar">
      <input type="range" aria-label="播放进度" step="0.1" min={0} max={length} value={position} disabled={!length}
        style={{...slider(position / (length || 1)), '--buffer': buffer / (length || 1) * 100 + '%'} as CSSProperties}
        onPointerMove={e => {
          const rect = e.currentTarget.getBoundingClientRect()
          setPreview(clamp((e.clientX - rect.x) / rect.width, 1))
        }} onPointerLeave={() => setPreview(undefined)}
        onChange={e => {
          const t = Number(e.target.value)
          if (e.currentTarget.matches(':active')) setSeek(t)
          else player.current!.currentTime = t
        }} onPointerUp={e => { player.current!.currentTime = Number(e.currentTarget.value); setSeek(undefined) }}
        onPointerCancel={() => setSeek(undefined)}/>
      {preview != null && <span style={{left: 'clamp(40px,' + 100 * preview + '%,100% - 40px)'}}>{fmt(preview * length)}</span>}
    </div>
    <time>{fmt(position)} <span>/ {fmt(length)}</span></time>
  </>
}

function useProgress(player: RefObject<HTMLVideoElement | null>, part: Part) {
  const {profile} = useSession()
  const key = 'position.' + profile.mid + '.' + part.cid
  useEffect(() => {
    const v = player.current!
    let last = 0, time = 0
    function save() {
      if (time < 1 || time === last) return
      last = time
      try {
        if (time + 5 >= part.duration) localStorage.removeItem(key)
        else localStorage.setItem(key, String(time))
      } catch { /* Storage may be unavailable. */ }
      if (profile.loggedIn) void request('report', {aid: part.aid, cid: part.cid, progress: time}).catch(() => {})
    }
    const tick = () => {
      if (!v.currentTime || v.seeking || v.readyState < 2) return
      time = Math.floor(v.currentTime)
      if (Math.abs(time - last) >= 15) save()
    }
    v.addEventListener('timeupdate', tick)
    v.addEventListener('pause', save)
    window.addEventListener('pagehide', save)
    return () => {
      save()
      v.removeEventListener('timeupdate', tick)
      v.removeEventListener('pause', save)
      window.removeEventListener('pagehide', save)
    }
  }, [player, part, profile.loggedIn, key])
  return key
}

export function Player({part, start, title, poster, next, related, autoNext}: PlayerProps) {
  const player = useRef<HTMLVideoElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const left = useRef<ReturnType<typeof leftArrow> | null>(null)
  const [boosting, setBoosting] = useState(false)
  const dm = useDanmaku(player, part.aid, part.cid)
  const {notify, profile, login} = useSession()
  const key = useProgress(player, part)
  const [source, setSource] = useState<'dash' | 'mp4'>('dash')
  const [quality, setQuality] = useState(() => Number(localStorage.getItem('quality')) || 0)
  const [current, setCurrent] = useState('')
  const [selected, setSelected] = useState(0)
  const [compatibility, setCompatibility] = useState(false)
  const [options, setOptions] = useState<Quality[]>([])
  const [speed, setSpeed] = useState(() => Number(localStorage.getItem('speed')) || 1)
  const [volume, setVolume] = useState(() => clamp(Number(localStorage.getItem('volume') ?? .75), 1))
  const [muted, setMuted] = useState(false)
  const [loop, setLoop] = useState(false)
  const [full, setFull] = useState(false)
  const [mini, setMini] = useState(false)
  const [wide, setWide] = useState(false)
  const [ended, setEnded] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [waiting, setWaiting] = useState(true)
  const [idle, setIdle] = useState(false)
  const [menu, setMenu] = useState('')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const timer = useRef(0)
  const position = useRef(start)
  const autoplay = useRef(true)
  const active = useRef(false)

  function wake() {
    clearTimeout(timer.current)
    setIdle(false)
    timer.current = window.setTimeout(() => setIdle(true), 2600)
  }
  function toggle() {
    const v = player.current!
    if (!v.src || error) return
    if (ended) v.currentTime = 0
    if (v.paused || ended) void v.play().catch(() => {})
    else v.pause()
    setMenu('')
    wake()
  }
  function fullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void root.current?.requestFullscreen().catch(() => notify('无法进入全屏'))
  }
  function compact() {
    void api.compact(!mini).then(setMini).catch(e => notify(e.message))
  }
  function choose(id: number) {
    setMenu('')
    setQuality(id)
    localStorage.setItem('quality', String(id))
  }
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]') ||
      e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && !e.target.closest('.deck'))) return
    const v = player.current!
    switch (e.key.toLowerCase()) {
      case ' ': case 'k': toggle(); break
      case 'arrowleft': left.current?.down(e.repeat); break
      case 'arrowright':
        if (Number.isFinite(v.duration)) v.currentTime = clamp(v.currentTime + 5, v.duration)
        break
      case 'arrowdown': case 'arrowup':
        setMuted(false); setVolume(n => clamp(n + (e.key === 'ArrowUp' ? .05 : -.05), 1)); break
      case 'm': setMuted(!muted); break
      case 'd': dm.toggle(); break
      case 'f': case 'f11': fullscreen(); break
      case 'escape':
        if (menu) setMenu('')
        else if (mini && !full) compact()
        else setWide(false)
        break
      default: return
    }
    wake()
    e.preventDefault()
  })
  useEffect(() => {
    const v = player.current!
    const hold = left.current = leftArrow(v, setBoosting)
    const keydown = (e: KeyboardEvent) => shortcut(e)
    const keyup = (e: KeyboardEvent) => { if (e.key === 'ArrowLeft') hold.up() }
    const visibility = () => { if (document.hidden) hold.cancel() }
    window.addEventListener('keyup', keyup)
    window.addEventListener('blur', hold.cancel)
    v.addEventListener('emptied', hold.cancel)
    v.addEventListener('ended', hold.cancel)
    document.addEventListener('visibilitychange', visibility)
    const changed = () => setFull(!!document.fullscreenElement)
    const dismiss = (e: PointerEvent) => { if (!(e.target as Element)?.closest('.player-options')) setMenu('') }
    document.addEventListener('fullscreenchange', changed)
    window.addEventListener('keydown', keydown)
    window.addEventListener('pointerdown', dismiss)
    wake()
    return () => {
      clearTimeout(timer.current)
      hold.cancel()
      window.removeEventListener('keyup', keyup)
      window.removeEventListener('blur', hold.cancel)
      v.removeEventListener('emptied', hold.cancel)
      v.removeEventListener('ended', hold.cancel)
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('fullscreenchange', changed)
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('pointerdown', dismiss)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      void api.compact(false).catch(() => {})
    }
  }, [])
  useEffect(() => {
    const v = player.current!
    left.current?.cancel()
    v.defaultPlaybackRate = v.playbackRate = speed
    localStorage.setItem('speed', String(speed))
  }, [speed])
  useEffect(() => {
    player.current!.volume = volume
    localStorage.setItem('volume', String(volume))
  }, [volume])

  useEffect(() => {
    const v = player.current!
    let disposed = false, detach: (() => void) | undefined
    let mp4: string[] = []
    let check = 0
    const armTimeout = () => {
      clearTimeout(check)
      const last = v.currentTime
      check = window.setTimeout(() => {
        if (!disposed && !v.ended && !v.error && (v.readyState < 2 || !v.paused) && v.currentTime === last) fail()
      }, 14000)
    }
    let direct = source === 'mp4'
    if (!active.current) {
      const saved = Number(localStorage.getItem(key))
      if (!position.current && saved > 5 && saved < part.duration - 5) position.current = saved
    }
    const remember = () => {
      if (v.currentTime > 0) position.current = v.currentTime
      if (active.current && !v.error) autoplay.current = !v.paused || v.ended
    }
    function fail() {
      if (disposed) return
      clearTimeout(check)
      if (!direct) { setSource('mp4'); return }
      if (mp4.length) { remember(); v.src = mp4.shift()!; armTimeout(); return }
      setWaiting(false)
      setError('播放线路连接失败，请检查网络或重试。')
    }
    const loaded = () => {
      if (disposed) return
      const point = position.current
      if (point > 0 && point < v.duration - 1) v.currentTime = point
      active.current = true
      if (autoplay.current) void v.play().catch(() => { if (!disposed) setWaiting(false) })
      else setWaiting(false)
    }
    setError('')
    setWaiting(true)
    v.addEventListener('loadedmetadata', loaded)
    v.addEventListener('error', fail)
    v.addEventListener('waiting', armTimeout)
    v.addEventListener('seeking', armTimeout)
    void request<Streams>('streams', {cid: part.cid, bvid: part.bvid, epId: part.epId, quality, mp4: direct})
      .then(data => {
        if (disposed) return
        armTimeout()
        setCompatibility(!!data.mp4.length)
        if (data.mp4.length) {
          direct = true
          mp4 = [...data.mp4]
          setCurrent(data.label)
          setSelected(quality ? data.quality : 0)
          setOptions(data.qualities.length ? data.qualities : [{id: data.quality, label: data.label}])
          if (quality && quality !== data.quality) notify('当前账号可播放 ' + data.label)
          v.src = mp4.shift()!
        } else {
          const rows = playable(data.video, true)
          if (!rows.length) { fail(); return }
          setOptions(rows)
          const chosen = rows.some(row => row.id === quality) ? quality : 0
          setSelected(chosen)
          if (quality && !chosen) notify('当前视频没有所选画质，已自动选择')
          detach = attachDash(v, data, chosen, position.current, track => {
            if (!disposed) setCurrent(track.label)
          }, fail)
        }
      }).catch(e => { if (!disposed) { setError(e.message); setWaiting(false) } })
    return () => {
      disposed = true
      remember()
      detach?.()
      v.removeEventListener('loadedmetadata', loaded)
      v.removeEventListener('error', fail)
      v.removeEventListener('waiting', armTimeout)
      v.removeEventListener('seeking', armTimeout)
      clearTimeout(check)
      v.pause()
      v.removeAttribute('src')
      v.load()
    }
  }, [part, quality, retry, key, source, notify])

  const hidden = !ended && playing && idle && !menu && !waiting && !error
  return <div className={'cinema' + (wide ? ' theater' : '') + (mini ? ' mini' : '') +
    (hidden ? ' idle' : '')} ref={root} onPointerMove={wake} onFocus={wake}>
    {mini && !full && <div className="mini-head"><span className="truncate">{title}</span>
      <button onClick={compact}><Shrink size={15}/>还原</button>
      <button title="关闭窗口" onClick={() => void api.windowCommand('close')}><X size={16}/></button></div>}
    <div className="screen">
      <video ref={player} poster={poster} muted={muted} loop={loop} playsInline preload="auto"
        onClick={toggle} onDoubleClick={fullscreen}
        onSeeking={() => setEnded(false)} onEmptied={() => setEnded(false)}
        onPlay={() => { setEnded(false); setPlaying(true) }} onPause={() => { setPlaying(false); setWaiting(false) }}
        onPlaying={() => { setWaiting(false); wake() }} onWaiting={() => setWaiting(true)} onCanPlay={() => setWaiting(false)}
        onEnded={() => {
          if (loop) return
          if (autoNext && next) return next()
          setPlaying(false)
          setWaiting(false)
          setMenu('')
          setEnded(true)
          wake()
        }}/>
      <DanmakuOverlay state={dm}/>
      {boosting && <div className="boost-indicator" role="status"><SkipForward size={16}/>3× 快进中</div>}
      {error ? <div className="video-failure"><p>{error}</p><div className="row">
        <button className="primary" onClick={() => { autoplay.current = true; setSource('dash'); setRetry(n => n+1) }}>
          <RefreshCw size={16}/>重试</button>
        {!profile.loggedIn && <button onClick={login}>扫码登录</button>}
      </div></div> : ended ? <EndScreen items={related} replay={toggle} next={next}/> : waiting ? <div className="center-play loading"><LoaderCircle className="spin"/></div> :
        !playing && <button className="center-play" title="播放" onClick={toggle}><Play fill="currentColor"/></button>}
      <div className="deck">
        <button title={playing ? '暂停 (空格)' : '播放 (空格)'} onClick={toggle}>
          {playing ? <Pause fill="currentColor"/> : <Play fill="currentColor"/>}</button>
        {next && <button title="下一个" onClick={next}><SkipForward/></button>}
        <Timeline player={player}/>
        <div className="deck-space"/>
        <div className="sound">
          <button title="静音 (M)" onClick={() => { if (!volume) setVolume(.5); setMuted(!muted && !!volume) }}>
            {volume && !muted ? <Volume2/> : <VolumeX/>}</button>
          <input aria-label="音量" type="range" value={muted ? 0 : volume} min={0} max={1} step={.01}
            style={slider(muted ? 0 : volume)} onChange={e => { setMuted(false); setVolume(+e.target.value) }}/>
        </div>
        <button title="单集循环" className={'loop' + (loop ? ' on' : '')} aria-pressed={loop} onClick={() => setLoop(!loop)}><Repeat1/></button>
        <div className="player-options">
          <button className="resolution" title="清晰度" onClick={() => setMenu(menu === 'quality' ? '' : 'quality')}>
            {current || '清晰度'}<ChevronDown size={13}/></button>
          {menu === 'quality' && <div className="player-menu quality-menu">
            {[{id: 0, label: '自动'}, ...options].map(row =>
              <button key={row.id} onClick={() => choose(row.id)} className={selected === row.id ? 'on' : ''}>
                {row.label}{selected === row.id && <Check size={14}/>}</button>)}
            <button onClick={() => { setMenu(''); if (compatibility && source === 'dash') setRetry(n => n + 1); else setSource(compatibility ? 'dash' : 'mp4') }}>
              {compatibility ? '切换自动线路' : '切换兼容线路'}</button>
          </div>}
        </div>
        <div className="player-options">
          <button title="倍速" className="rate" onClick={() => setMenu(menu === 'speed' ? '' : 'speed')}>{speed === 1 ? '倍速' : speed + '×'}</button>
          {menu === 'speed' && <div className="player-menu speed-menu">
            {rates.map(rate => <button key={rate} className={speed === rate ? 'on' : ''} onClick={() => {
              setMenu(''); setSpeed(rate)
            }}>{rate}×{speed === rate && <Check size={14}/>}</button>)}
          </div>}
        </div>
        {!full && !mini && <>
          <button title="置顶小窗" onClick={compact}><PictureInPicture2/></button>
          <button title="宽屏" onClick={() => { setWide(!wide); root.current?.scrollIntoView({block: 'start'}) }}>
            {wide ? <Shrink/> : <Expand/>}</button>
        </>}
        <button title={full ? '退出全屏' : '全屏 (F)'} onClick={fullscreen}>{full ? <Minimize/> : <Maximize/>}</button>
      </div>
    </div>
    <DanmakuBar state={dm}/>
  </div>
}
