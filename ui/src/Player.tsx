import { createRef, useEffect, useEffectEvent, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Smartphone, Check, ChevronDown, Expand, LoaderCircle, Maximize, Minimize, Pause, PictureInPicture2, Play,
  RefreshCw, Repeat1, Shrink, SkipForward, X } from 'lucide-react'
import { flushSync } from 'react-dom'
import { activateMp4, prepareMp4, releaseMp4 } from './mp4Switch'
import { swipe, onBack } from './phoneNav'
import { api, phone, request } from './bridge'
import { useSession } from './context'
import { DanmakuBar, DanmakuOverlay, useDanmaku } from './Danmaku'
import { attachDash, playable, qualityChoices, type Choice, type Streams } from './dash'
import { openReport } from './Report'
import { EndScreen } from './EndScreen'
import type { Video } from './types'
import { rightArrow } from './rightArrow'
import { duration } from './utils'
import { VolumeControl, useVolume } from './Volume'
import './player.css'

export type Part = {portrait?:boolean|null; aid: number; cid: number; bvid: string; part: number; epId: number; title: string; duration: number}
type PlayerProps = {mobile?:{wide:boolean; flip:()=>void;story?:()=>void; detect?:(portrait:boolean)=>void;move?:(step:number)=>void};autoNext: boolean; related: Video[]; part: Part; start: number; title: string; poster: string; next?: () => void}
const rates = [.5, .75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const clamp = (x: number, max: number) => Math.min(max, Math.max(x, 0))
const fmt = (x: number) => duration(Math.floor(x))
const slider = (fraction: number) => ({'--value': fraction * 100 + '%'} as CSSProperties)

// Fill unused letterbox space without cropping subtitles or decoding another stream.
function Backdrop({player, poster}: {player:RefObject<HTMLVideoElement | null>; poster:string}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const v = player.current!, layer = canvas.current!
    const context = layer.getContext('2d')
    if (!context?.drawImage) return
    let timer = 0
    function paint() {
      clearTimeout(timer)
      if (document.hidden || !v.videoWidth || !v.clientHeight) return
      const mismatch = Math.abs(v.clientWidth / v.clientHeight - v.videoWidth / v.videoHeight) > .035
      layer.hidden = !mismatch
      if (!mismatch || v.readyState < 2) return
      try { context!.drawImage(v, 0, 0, layer.width, layer.height) }
      catch { return }
      if (!v.paused && !v.ended) timer = window.setTimeout(paint, 650)
    }
    const events = ['playing','loadeddata','seeked','pause','resize']
    events.forEach(key => v.addEventListener(key, paint))
    document.addEventListener('visibilitychange', paint)
    const observer = new ResizeObserver(paint)
    observer.observe(v)
    paint()
    return () => {
      clearTimeout(timer)
      observer.disconnect()
      document.removeEventListener('visibilitychange', paint)
      events.forEach(key => v.removeEventListener(key, paint))
    }
  }, [player])
  return <canvas className="video-backdrop" aria-hidden ref={canvas} width={14} height={9}
    style={{backgroundImage:poster ? 'url(' + JSON.stringify(poster) + ')' : undefined}}/>
}

function Timeline({player}: {player: RefObject<HTMLVideoElement | null>}) {
  const [length, setLength] = useState(0)
  const [time, setTime] = useState(0)
  const [buffer, setBuffer] = useState(0)
  const [preview, setPreview] = useState<number>()
  const [seek, setSeek] = useState<number>()
  const drag = useRef<number | null>(null)
  const pending = useRef<{value:number; until:number} | null>(null)
  function commit(value: number) {
    const v = player.current
    drag.current = null
    setSeek(undefined)
    if (!v || !length) return
    const target = clamp(value, length)
    pending.current = {value:target, until:performance.now() + 3500}
    setTime(target)
    v.currentTime = target
  }
  function finish() { if (drag.current !== null) commit(drag.current) }
  useEffect(() => {
    const v = player.current!
    pending.current = null
    const update = (event?: Event) => {
      setLength(Number.isFinite(v.duration) ? v.duration : 0)
      const target = pending.current
      if (!target || Math.abs(v.currentTime - target.value) < .35 ||
        event?.type === 'emptied' || (!v.seeking && performance.now() > target.until)) {
        pending.current = null
        setTime(v.currentTime)
      }
      let end = 0
      for (let i = 0; i < v.buffered.length; i++)
        if (v.buffered.start(i) <= v.currentTime + .1 && v.buffered.end(i) >= v.currentTime)
          end = v.buffered.end(i)
      setBuffer(end)
    }
    const events = ['durationchange', 'timeupdate', 'progress', 'emptied', 'seeked']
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
        onPointerDown={e => {
          if (e.button !== 0) return
          drag.current = e.currentTarget.valueAsNumber
          setSeek(drag.current)
          e.currentTarget.setPointerCapture?.(e.pointerId)
        }}
        onChange={e => {
          const t = e.currentTarget.valueAsNumber
          if (drag.current === null) commit(t)
          else { drag.current = t; setSeek(t) }
        }}
        onPointerUp={finish} onLostPointerCapture={finish} onPointerCancel={finish}/>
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

export function Player({part, start, title, poster, next, related, autoNext, mobile}: PlayerProps) {
  const [source, setSource] = useState<'dash' | 'mp4' | 'native'>('dash')
  // A cross-origin response without CORS needs a fresh, unconnected element.
  const native = source === 'native'
  const [first, second] = useMemo(() => [createRef<HTMLVideoElement>(), createRef<HTMLVideoElement>()], [native])
  const [slot, setSlot] = useState(0)
  const player = slot === 0 ? first : second
  const root = useRef<HTMLDivElement>(null)
  const right = useRef<ReturnType<typeof rightArrow> | null>(null)
  const [boosting, setBoosting] = useState(false)
  const dm = useDanmaku(player, part.aid, part.cid)
  const {notify, profile, login} = useSession()
  const key = useProgress(player, part)
  const chooseQuality = useRef<((id: number) => void) | null>(null)
  const [current, setCurrent] = useState('')
  const [selected, setSelected] = useState(0)
  const [compatibility, setCompatibility] = useState(false)
  const [options, setOptions] = useState<Choice[]>([])
  const dashMenu = useRef<{cid: number; rows: Choice[]} | null>(null)
  const [cached, setCached] = useState(0)
  const [checking, setChecking] = useState(0)
  const [speed, setSpeed] = useState(() => Number(localStorage.getItem('speed')) || 1)
  const audio = useVolume(player)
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
  const recovered = useRef(false)
  const pinned = useRef(0)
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
  const finger=useRef<{x:number;y:number;time:number;position:number;id:number}|null>(null)
  const [preview,setPreview]=useState<number>()
  const tap=useRef(0)
  const preventClick=useRef(false)
  useEffect(()=>phone ? onBack(()=>{
    if(!menu)return false
    setMenu('')
    return true
  }) : undefined,[menu])
  function fullscreen() {
    if(mobile) return mobile.flip()
    if (document.fullscreenElement) void document.exitFullscreen()
    else void root.current?.requestFullscreen().catch(() => notify('无法进入全屏'))
  }
  function compact() {
    void api.compact(!mini).then(setMini).catch(e => notify(e.message))
  }
  function choose(id: number) {
    setMenu('')
    const access = options.find(row => row.id === id)?.access
    if (access === 'decoder') return notify('当前设备无法解码此档画质，已保留原画质')
    if (!profile.loggedIn && (access === 'login' || access === 'vip')) return login()
    if (access === 'dash') return notify('请先切换到自动线路，再选择此档画质')
    if (id !== selected || checking) chooseQuality.current?.(id)
  }
  useEffect(() => {
    // Only the off-screen --smoke-quality WebView supplies this local test object.
    const probe = (window as Window & {__newbilibiliQualityProbe?: Record<string, unknown>}).__newbilibiliQualityProbe
    if (!probe) return
    Object.assign(probe, {choose, selected: () => selected, current: () => current,
      list: () => options.filter(row => row.width && row.height), showMenu: () => setMenu('quality')})
    return () => {
      for (const name of ['choose','selected','current','list','showMenu']) delete probe[name]
    }
  }, [selected, current, options, checking])
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.isComposing || (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('select'))) ||
      e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]') ||
      e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && !e.target.closest('.seekbar'))) return
    const v = player.current!
    switch (e.key.toLowerCase()) {
      case ' ': case 'k': toggle(); break
      case 'arrowleft':
        if (Number.isFinite(v.duration)) v.currentTime = clamp(v.currentTime - 5, v.duration)
        break
      case 'arrowright': right.current?.down(e.repeat); break
      case 'arrowdown': case 'arrowup':
        audio.adjust(e.key === 'ArrowUp' ? 5 : -5); break
      case 'm': audio.toggle(); break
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
    const hold = right.current = rightArrow(v, setBoosting)
    const keydown = (e: KeyboardEvent) => shortcut(e)
    const keyup = (e: KeyboardEvent) => { if (e.key === 'ArrowRight') hold.up() }
    const visibility = () => { if (document.hidden) hold.cancel() }
    window.addEventListener('keyup', keyup)
    window.addEventListener('blur', hold.cancel)
    v.addEventListener('emptied', hold.cancel)
    v.addEventListener('ended', hold.cancel)
    v.addEventListener('pause', hold.cancel)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('keydown', keydown)
    return () => {
      hold.cancel()
      window.removeEventListener('keyup', keyup)
      window.removeEventListener('blur', hold.cancel)
      v.removeEventListener('emptied', hold.cancel)
      v.removeEventListener('ended', hold.cancel)
      v.removeEventListener('pause', hold.cancel)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('keydown', keydown)
    }
  }, [player])
  useEffect(() => {
    const changed = () => setFull(!!document.fullscreenElement)
    const dismiss = (e: PointerEvent) => { if (!(e.target as Element)?.closest('.player-options')) setMenu('') }
    document.addEventListener('fullscreenchange', changed)
    window.addEventListener('pointerdown', dismiss)
    wake()
    return () => {
      clearTimeout(timer.current)
      document.removeEventListener('fullscreenchange', changed)
      window.removeEventListener('pointerdown', dismiss)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      if(!phone) void api.compact(false).catch(() => {})
    }
  }, [])
  useEffect(() => {
    const v = player.current!
    right.current?.cancel()
    v.defaultPlaybackRate = v.playbackRate = speed
    localStorage.setItem('speed', String(speed))
  }, [speed, native])

  useEffect(() => {
    // The source session survives quality changes. Only navigation, a retry or
    // explicitly changing the playback route should tear down the media element.
    let v = player.current!
    const preference = localStorage.getItem('quality')
    const quality = pinned.current || (preference === '0' ? 0 : Number(preference) || 80)
    let loadedOnce = false, failed = false
    let disposed = false, dash: ReturnType<typeof attachDash> | undefined
    let switching: AbortController | undefined
    let mp4: string[] = []
    let check = 0
    const armTimeout = () => {
      clearTimeout(check)
      const last = v.currentTime
      check = window.setTimeout(() => {
        if (!disposed && !v.ended && !v.error && (v.readyState < 2 || !v.paused) && v.currentTime === last) fail()
      }, 14000)
    }
    let direct = source !== 'dash'
    if (!active.current) {
      const saved = Number(localStorage.getItem(key))
      if (!position.current && saved > 5 && saved < part.duration - 5) position.current = saved
    }
    const remember = () => {
      if (loadedOnce && v.readyState && !v.error) position.current = v.currentTime
      if (loadedOnce && v.readyState && !v.error) autoplay.current = !v.paused || v.ended
    }
    function fail() {
      if (disposed) return
      clearTimeout(check)
      if (!direct) {
        if (failed) return
        failed = true
        remember()
        if (!recovered.current && (!mobile || loadedOnce)) {
          recovered.current = true
          setRetry(n => n + 1)
          return
        }
        setWaiting(false)
        setError('当前画质暂时无法播放，可重试或手动切换兼容线路。')
        return
      }
      if (mp4.length) { remember(); loadedOnce = false; v.src = mp4.shift()!; armTimeout(); return }
      if (!native && v.error && v.error.code === v.error.MEDIA_ERR_SRC_NOT_SUPPORTED) {
        setSource('native')
        notify('当前线路无法处理音频，已尝试原声播放')
        return
      }
      setWaiting(false)
      setError('播放线路连接失败，请检查网络或重试。')
    }
    const seekStarted = () => {
      if (loadedOnce) position.current = v.currentTime
      armTimeout()
    }
    const loaded = () => {
      if (disposed || loadedOnce) return
      loadedOnce = true
      const point = position.current
      if (point > 0 && point < v.duration - 1) v.currentTime = point
      active.current = true
      if (autoplay.current) void v.play().catch(() => { if (!disposed) setWaiting(false) })
      else setWaiting(false)
    }
    function bind(el: HTMLVideoElement) {
      el.addEventListener('loadedmetadata', loaded)
      el.addEventListener('error', fail)
      el.addEventListener('waiting', armTimeout)
      el.addEventListener('seeking', seekStarted)
    }
    function unbind(el: HTMLVideoElement) {
      el.removeEventListener('loadedmetadata', loaded)
      el.removeEventListener('error', fail)
      el.removeEventListener('waiting', armTimeout)
      el.removeEventListener('seeking', seekStarted)
      clearTimeout(check)
    }
    function saveSelection(id: number) {
      setSelected(id)
      pinned.current = id
      localStorage.setItem('quality', String(id))
    }
    const streams = (quality: number, mp4: boolean) =>
      request<Streams>('streams', {cid: part.cid, bvid: part.bvid, epId: part.epId, quality, mp4})

    function bindMp4(data: Streams, id: number) {
      let previous = id
      let actual = data.quality
      setCurrent(data.label)
      setSelected(id)
      const choices = qualityChoices(data, [], profile.loggedIn)
      // HTML5 MP4 often advertises only two tiers. Retain the DASH catalog
      // when a user changes routes or a CDN error triggered a fallback.
      if (dashMenu.current?.cid === part.cid) {
        for (const row of dashMenu.current.rows) {
          if (!choices.some(item => item.id === row.id))
            choices.push({...row, access: row.access ?? 'dash'})
        }
      }
      setOptions(choices.sort((a,b) => b.id - a.id))
      chooseQuality.current = async choice => {
        switching?.abort()
        const {signal} = switching = new AbortController()
        setSelected(choice)
        if (choice === previous || choice === actual) {
          previous = choice
          saveSelection(choice)
          return
        }
        try {
          const target = await streams(choice, true)
          if (signal.aborted || disposed) return
          if (choice && choice !== target.quality) throw Error('当前账号可播放 ' + target.label)
          if (target.quality !== actual) {
            const standby = v === first.current ? second.current! : first.current!
            const backups = await prepareMp4(v, standby, target.mp4, signal)
            if (signal.aborted || disposed) return
            right.current?.cancel()
            const old = v
            unbind(old)
            activateMp4(old, standby)
            v = standby
            bind(v)
            mp4 = backups
            actual = target.quality
            flushSync(() => {
              setSlot(v === first.current ? 0 : 1)
              setPlaying(!v.paused)
              setWaiting(false)
              setCurrent(target.label)
            })
            releaseMp4(old)
          }
          saveSelection(choice)
          previous = choice
        } catch (error) {
          if (signal.aborted || disposed) return
          setSelected(previous)
          notify((error as Error).message || '无法切换清晰度，已保留原画质')
        }
      }
    }
    setError('')
    setCached(0)
    setWaiting(true)
    setOptions([])
    setChecking(0)
    bind(v)
    void streams(quality, direct)
      .then(data => {
        if (disposed) return
        armTimeout()
        setCompatibility(!!data.mp4.length)
        if (data.mp4.length) {
          if (!direct && (pinned.current || Number(preference)) > data.quality)
            throw Error('当前线路仅返回 ' + data.label + '，可重试或手动切换兼容线路。')
          direct = true
          mp4 = [...data.mp4]
          bindMp4(data, quality ? data.quality : 0)
          if (quality && quality !== data.quality && (!mobile?.move || preference)) notify('当前账号可播放 ' + data.label)
          v.src = mp4.shift()!
        } else {
          const rows = playable(data.video, true)
          const choices = qualityChoices(data, rows, profile.loggedIn)
          dashMenu.current = {cid: part.cid, rows: choices}
          if (!rows.length) { fail(); return }
          setOptions(choices)
          // Only adapt when the user explicitly selected 自动. Pin a working
          // representation across seeks and temporary manifest/CDN failures.
          const chosen = quality ? (rows.find(row => row.id <= quality) ?? rows[0]).id : 0
          if (pinned.current && chosen !== pinned.current)
            throw Error('当前线路未返回所选画质，请重试或手动切换兼容线路。')
          pinned.current = chosen
          setSelected(chosen)
          if (Number(preference) > 0 && quality !== chosen) notify('当前视频可播放 ' + rows.find(row => row.id === chosen)?.label)
          let selection = 0
          let retried = false
          dash = attachDash(v, data, chosen, position.current, track => {
            if (!disposed) setCurrent(track.label)
          }, fail, async (previous, attempted) => {
            if (disposed) return
            // A particular CDN can be down, or a signed URL may have expired.
            // Keep the working track running while refreshing the manifest once.
            if (!retried && attempted && attempted !== previous) {
              const requestId = selection
              retried = true
              const replacement = await streams(attempted, false)
                .then(fresh => playable(fresh.video, true).find(row => row.id === attempted))
                .catch(() => undefined)
              if (disposed || requestId !== selection) return
              if (replacement) { dash?.select(attempted, replacement); return }
            }
            saveSelection(previous)
            notify('新画质暂不可用，已保留原来的播放线路')
          }, 55, {scope:profile.mid + '-' + part.cid, progress:setCached,
            failure:() => notify('视频缓存空间不足，已改用按需缓冲')})
          chooseQuality.current = async id => {
            const version = ++selection
            retried = false
            setChecking(0)
            if (id && !rows.some(row => row.id === id)) {
              // The advertised list can be larger than the initial manifest.
              // Recheck the requested tier without touching the live buffers.
              setChecking(id)
              const fresh = await streams(id, false).catch(() => null)
              if (disposed || version !== selection) return
              setChecking(0)
              const replacement = fresh && playable(fresh.video, true).find(row => row.id === id)
              if (!replacement) {
                const member = choices.find(row => row.id === id)?.access === 'vip'
                const message = !fresh ? '暂时无法确认画质，请稍后重试' :
                  fresh.video.some(row => row.id === id) ? '当前设备无法解码此档画质' :
                  member ? '当前账号未获得此档大会员画质的播放权限' : '当前账号或线路暂未提供此档画质'
                notify(message + '，已保留原画质')
                return
              }
              rows.push(replacement)
              const updated = qualityChoices(data, rows, profile.loggedIn)
              dashMenu.current = {cid: part.cid, rows: updated}
              setOptions(updated)
              saveSelection(id)
              dash?.select(id, replacement)
              return
            }
            saveSelection(id)
            dash?.select(id)
          }
        }
      }).catch(e => { if (!disposed) { setError(e.message); setWaiting(false) } })
    return () => {
      disposed = true
      remember()
      chooseQuality.current = null
      switching?.abort()
      dash?.dispose()
      unbind(v)
      releaseMp4(v)
    }
  }, [part, retry, key, source, notify])

  const [tier, ...qualityDetails] = current.split(' ')
  const hidden = !ended && playing && idle && !menu && !waiting && !error
  return <div className={'cinema' + (wide ? ' theater' : '') + (mini ? ' mini' : '') +
    (hidden ? ' idle' : '')} ref={root} data-cache={cached} onPointerMove={wake} onFocus={wake}>
    {mini && !full && <div className="mini-head"><span className="truncate">{title}</span>
      <button onClick={compact}><Shrink size={15}/>还原</button>
      <button title="关闭窗口" onClick={() => void api.windowCommand('close')}><X size={16}/></button></div>}
    <div className="screen" onPointerDown={e=>{
      if(!mobile || e.pointerType!=='touch' || !e.isPrimary || !(e.target instanceof Element) ||
        e.target.closest('button,input') || !e.target.closest('video,.dm-layer,.video-failure')) return
      finger.current={x:e.clientX,y:e.clientY,time:performance.now(),position:player.current!.currentTime,id:e.pointerId}
      preventClick.current=false
      if (!error) right.current?.down(false)
    }} onPointerMove={e=>{
      const start=finger.current
      if(!start || start.id!==e.pointerId)return
      const dx=e.clientX-start.x,dy=e.clientY-start.y
      if(Math.max(Math.abs(dx),Math.abs(dy))>10){
        right.current?.cancel()
        preventClick.current=true
        const v=player.current!
        if(Math.abs(dx)>Math.abs(dy)*1.4 && Number.isFinite(v.duration))
          setPreview(clamp(start.position+dx*90/e.currentTarget.clientWidth,v.duration))
      }
    }} onPointerCancel={()=>{if(finger.current){finger.current=null;right.current?.cancel();setPreview(undefined)}}}
    onPointerUp={e=>{
      const start=finger.current
      if(!start || start.id!==e.pointerId)return
      finger.current=null
      right.current?.cancel()
      const step=swipe(e.clientX-start.x,e.clientY-start.y)
      if(performance.now()-start.time>290 || step)preventClick.current=true
      if(!step && preview!=null){player.current!.currentTime=preview;wake()}
      setPreview(undefined)
    }} onContextMenu={e => {
      if(mobile){e.preventDefault();return}
      if ((e.target as HTMLElement).closest('.deck, .end-screen')) return
      const hit = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-dm-id]')).reverse().find(node => {
        const box = node.getBoundingClientRect()
        return box.left <= e.clientX && box.right >= e.clientX && box.top <= e.clientY && box.bottom >= e.clientY
      })
      e.preventDefault()
      openReport(hit ? {source:'danmaku', cid:part.cid, commentId:hit.dataset.dmId, label:hit.textContent || '弹幕'}
        : {source:'video', aid:part.aid, label:title})
    }}>
      <Backdrop player={player} poster={poster}/>
      {(compatibility ? [slot, 1 - slot] : [slot]).map(index => index !== slot ?
        <video key={native ? 'native' + index : index} crossOrigin={native ? undefined : 'anonymous'} className="standby" aria-hidden muted playsInline preload="none"
          ref={index === 0 ? first : second}/> :
        <video key={native ? 'native' + index : index} crossOrigin={native ? undefined : 'anonymous'} ref={player} poster={poster} muted={audio.muted} loop={loop} playsInline preload="auto"
        onClick={()=>{
          if(!mobile)return toggle()
          if(preventClick.current){preventClick.current=false;return}
          if(mobile.move||player.current?.paused||performance.now()-tap.current<280)toggle()
          else if(hidden)wake()
          else setIdle(true)
          tap.current=performance.now()
        }} onDoubleClick={mobile?undefined:fullscreen}
        onSeeking={() => setEnded(false)} onEmptied={() => setEnded(false)}
        onLoadedMetadata={e=>{
          const v=e.currentTarget
          if(v.videoWidth && v.videoHeight && !mobile?.wide) mobile?.detect?.(v.videoHeight>v.videoWidth)
        }}
        onPlay={() => { setEnded(false); setPlaying(true) }} onPause={() => { setPlaying(false); setWaiting(false) }}
        onPlaying={() => { setWaiting(false); wake() }} onWaiting={() => setWaiting(true)} onCanPlay={() => setWaiting(false)}
        onEnded={() => {
          if (loop) return
          if (mobile?.move) {player.current!.currentTime=0; void player.current!.play().catch(()=>{});return}
          if (autoNext && next) return next()
          setPlaying(false)
          setWaiting(false)
          setMenu('')
          setEnded(true)
          wake()
        }}/>)}
      <DanmakuOverlay state={dm}/>
      {cached > 0 && !hidden && <span className="cache-meter">已缓存至 {cached}%</span>}
      {preview!=null && <div className="boost-indicator">{fmt(preview)}</div>}
      {boosting && <div className="boost-indicator" role="status"><SkipForward size={16}/>3× 快进中</div>}
      {error ? <div className="video-failure"><p>{error}</p><div className="row">
        <button className="primary" onClick={() => { autoplay.current = true; recovered.current = false; setSource('dash'); setRetry(n => n+1) }}>
          <RefreshCw size={16}/>重试</button>
        {source === 'dash' && <button onClick={() => { autoplay.current = true; setSource('mp4') }}>兼容线路</button>}
        {!profile.loggedIn && <button onClick={login}>{phone ? '手机号登录' : '扫码登录'}</button>}
        {mobile?.move && !mobile.wide && <button onClick={()=>mobile.move?.(1)}>下一条</button>}
      </div></div> : ended ? <EndScreen items={related} replay={toggle} next={next}/> : waiting ? <div className="center-play loading"><LoaderCircle className="spin"/></div> :
        !playing && <button className="center-play" title="播放" onClick={toggle}><Play fill="currentColor"/></button>}
      <div className="deck">
        <button title={playing ? '暂停 (空格)' : '播放 (空格)'} onClick={toggle}>
          {playing ? <Pause fill="currentColor"/> : <Play fill="currentColor"/>}</button>
        {next && <button title="下一个" onClick={next}><SkipForward/></button>}
        <Timeline player={player}/>
        {(!mobile || mobile.move || mobile.wide) && <DanmakuBar state={dm}/>}
        <VolumeControl audio={audio}/>
        <button title="单集循环" className={'loop' + (loop ? ' on' : '')} aria-pressed={loop} onClick={() => setLoop(!loop)}><Repeat1/></button>
        <div className="player-options">
          <button className="resolution" title="清晰度" onClick={() => setMenu(menu === 'quality' ? '' : 'quality')}>
            <span>{tier || '清晰度'}{qualityDetails.length > 0 && <span className="quality-detail"> {qualityDetails.join(' ')}</span>}</span>
            {checking ? <LoaderCircle className="spin" size={13}/> : <ChevronDown size={13}/>}</button>
          {menu === 'quality' && <div className="player-menu quality-menu">
            {options.map(row => {
              const badge = row.access === 'vip' ? '大会员' : row.access === 'login' ? '登录' :
                row.access === 'decoder' ? '设备不支持' : row.access === 'dash' ? '自动线路' : ''
              return <button key={row.id} onClick={() => choose(row.id)} aria-pressed={selected === row.id}
                data-quality={row.id} className={selected === row.id ? 'on' : ''}>
                {row.label}
                {checking === row.id ? <LoaderCircle className="spin" size={14}/> :
                  badge ? <span className={'quality-tag quality-' + row.access}>{badge}</span> :
                  selected === row.id && <Check size={14}/>}
              </button>
            })}
            <button onClick={() => choose(0)} aria-pressed={!selected} className={!selected ? 'on' : ''}>
              自动{!selected && <Check size={14}/>}</button>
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
        {!mobile && !full && !mini && <>
          <button title="置顶小窗" onClick={compact}><PictureInPicture2/></button>
          <button title="宽屏" onClick={() => { setWide(!wide); root.current?.scrollIntoView({block: 'start'}) }}>
            {wide ? <Shrink/> : <Expand/>}</button>
        </>}
        {mobile?.story && !mobile.wide && <button title="竖屏模式" aria-label="竖屏模式" className="portrait-button" onClick={mobile.story}><Smartphone size={17}/>竖屏</button>}
        <button title={full || mobile?.wide ? '退出全屏' : '全屏 (F)'} onClick={fullscreen}>{full || mobile?.wide ? <Minimize/> : <Maximize/>}</button>
      </div>
    </div>
    {mobile && !mobile.move && !mobile.wide && <DanmakuBar state={dm}/>}
  </div>
}
