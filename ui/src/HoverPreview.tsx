import { useEffect, useRef, useState } from 'react'
import { request } from './bridge'
import { attachDash, playable, type Streams } from './dash'
import { renderDanmaku } from './danmakuRenderer'
import { allowed, parseSettings } from './dmSettings'
import type { Danmaku } from './danmakuTiming'
import type { Part } from './Player'
import type { Video } from './types'

type Target = Pick<Video, 'bvid' | 'part' | 'epId'> & {seasonId?: number}

// Compact covers outside Cards (sidebar, end screen, posts and series).
export function Preview({video, floating}: {video: Target; floating?: boolean}) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [active, setActive] = useState(false)
  const [point, setPoint] = useState({left:0, top:0})
  useEffect(() => {
    const button = anchor.current!.closest('button') ?? anchor.current!.parentElement!
    let timer = 0
    function stop() {
      clearTimeout(timer)
      setActive(false)
      document.removeEventListener('scroll', stop, true)
      document.removeEventListener('visibilitychange', stop)
      window.removeEventListener('blur', stop)
    }
    function enter(e: PointerEvent) {
      if (document.hidden || e.pointerType === 'touch') return
      timer = window.setTimeout(() => {
        if (floating) {
          const box = button.getBoundingClientRect()
          setPoint({left:Math.max(6,Math.min(innerWidth-246,box.left+box.width/2-120)),
            top:box.top>150 ? box.top-144 : box.bottom+8})
        }
        setActive(true)
      }, 360)
      document.addEventListener('scroll', stop, true)
      document.addEventListener('visibilitychange', stop)
      window.addEventListener('blur', stop)
    }
    button.addEventListener('pointerenter', enter)
    button.addEventListener('pointerleave', stop)
    button.addEventListener('pointerdown', stop)
    return () => {
      button.removeEventListener('pointerenter', enter)
      button.removeEventListener('pointerleave', stop)
      button.removeEventListener('pointerdown', stop)
      stop()
    }
  }, [floating])
  return <><span ref={anchor} hidden/>{active && (floating ?
    <span className="floating-preview" style={point}><HoverPreview video={video}/></span> :
    <HoverPreview video={video}/>)}</>
}

// A preview never mounts the regular player or writes progress to the account.
export function HoverPreview({video: {bvid, epId:episode, part, seasonId}}: {video: Target}) {
  const media = useRef<HTMLVideoElement>(null)
  const overlay = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const v = media.current!, layer = overlay.current!
    let stopped = false, direct = false
    let dash: ReturnType<typeof attachDash> | undefined
    let dm: ReturnType<typeof renderDanmaku> | undefined
    v.muted = true
    const play = () => { if (!stopped) void v.play().catch(() => {}) }
    const cover = () => { delete v.parentElement?.dataset.playing }
    v.oncanplay = play
    v.onplaying = () => { if (!stopped && v.parentElement) v.parentElement.dataset.playing = 'true' }
    async function start() {
      const epId = episode || (seasonId ? (await request<{episodes:{id:number}[]}>('explore', {source:'season', id:seasonId})).episodes[0]?.id : 0)
      if (stopped || (!epId && !bvid)) return
      const {parts} = await request<{parts: Part[]}>('details', {bvid, epId:epId || 0})
      if (stopped) return
      const p = parts.find(item => epId ? item.epId === epId : item.part === (part || 1)) ?? parts[0]
      if (!p?.cid) return
      const settings = parseSettings(localStorage.getItem('player.danmaku'))
      if (settings.enabled) {
        layer.style.opacity = String(settings.opacity / 100)
        dm = renderDanmaku(v, layer, {...settings, screenSync:true, size:Math.min(85, settings.size)},
          segment => request<Danmaku[]>('danmaku', {cid:p.cid, segment}).then(items => items.filter(item => allowed(item, settings))),
          () => {})
      }
      const streams = (mp4: boolean) => request<Streams>('streams', {bvid:p.bvid, epId:p.epId, cid:p.cid, quality:16, mp4})
      async function fallback() {
        if (stopped || direct) return
        direct = true
        dash?.dispose()
        try {
          const data = await streams(true)
          if (!stopped && data.mp4[0]) v.src = data.mp4[0]
        } catch { cover() }
      }
      v.onerror = () => { cover(); void fallback() }
      try {
        const data = await streams(false)
        if (stopped || direct) return
        if (data.mp4[0]) {
          direct = true
          v.src = data.mp4[0]
          return
        }
        const low = playable(data.video, true).at(-1)
        if (!low) return fallback()
        dash = attachDash(v, {...data, video:data.video.filter(track => track.id === low.id), audio:[]},
          low.id, 0, () => {}, fallback, () => {}, 6)
      } catch { await fallback() }
    }
    void start().catch(cover)
    return () => {
      stopped = true
      v.onplaying = v.oncanplay = v.onerror = null
      dm?.dispose()
      dash?.dispose()
      v.pause()
      v.removeAttribute('src')
      v.load()
    }
  }, [bvid, episode, part, seasonId])
  return <span className="hover-preview" aria-hidden="true">
    <video ref={media} muted loop playsInline crossOrigin="anonymous" disablePictureInPicture/>
    <span ref={overlay} className="dm-layer"/>
  </span>
}
