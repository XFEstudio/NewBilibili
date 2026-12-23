import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Volume2, VolumeX } from 'lucide-react'
import { attachLeveler } from './loudness'

export function percent(value: number) {
  return Math.max(0, Math.min(100, Math.round(value)))
}
function storedVolume() {
  const saved = Number(localStorage.getItem('volume') ?? .75)
  return Number.isFinite(saved) ? percent(saved * 100) : 75
}

export function useVolume(player: RefObject<HTMLVideoElement | null>, live = false) {
  const [volume, setVolume] = useState(storedVolume)
  const [muted, setMuted] = useState(false)
  const lastPlayer = useRef<HTMLVideoElement | null>(null)
  useLayoutEffect(() => {
    const video = player.current
    if (!video) return
    const detach = !window.newBiliAndroid && (live || video.crossOrigin) ? attachLeveler(video) : undefined
    function sync(event: StorageEvent) {
      if (event.key === 'volume') setVolume(storedVolume())
    }
    function nativeControls() {
      if (video?.isConnected && video === player.current) {
        setVolume(percent(video.volume * 100))
        setMuted(video.muted)
      }
    }
    if (live) video.addEventListener('volumechange', nativeControls)
    window.addEventListener('storage', sync)
    return () => {
      detach?.()
      window.removeEventListener('storage', sync)
      video.removeEventListener('volumechange', nativeControls)
    }
  }, [player, live])
  useLayoutEffect(() => {
    const video = player.current
    if (!video) return
    const previous = lastPlayer.current
    lastPlayer.current = video
    // HLS copies the outgoing native controls synchronously. A queued
    // volumechange event on the removed element may never reach React.
    if (live && previous && previous !== video) {
      setVolume(percent(video.volume * 100))
      setMuted(video.muted)
      localStorage.setItem('volume', String(video.volume))
      return
    }
    video.volume = volume / 100
    video.muted = muted
    localStorage.setItem('volume', String(volume / 100))
  }, [volume, muted, player, live])
  function change(next: number) {
    setVolume(percent(next))
    setMuted(false)
  }
  function adjust(delta: number) {
    setVolume(value => percent(value + delta))
    setMuted(false)
  }
  function toggle() {
    if (volume === 0) change(50)
    else setMuted(!muted)
  }
  return {volume, muted, change, adjust, toggle}
}

export function VolumeControl({audio, live}: {audio: ReturnType<typeof useVolume>; live?: boolean}) {
  const root = useRef<HTMLDivElement>(null)
  const [empty, setEmpty] = useState(false)
  const value = audio.muted ? 0 : audio.volume
  const title = (value ? '静音' : '取消静音') + (live ? '' : ' (M)')
  useLayoutEffect(() => {
    const element = root.current!
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY) return
      event.preventDefault()
      setEmpty(false)
      audio.adjust(event.deltaY < 0 ? 1 : -1)
    }
    element.addEventListener('wheel', wheel, {passive: false})
    return () => element.removeEventListener('wheel', wheel)
  }, [audio.adjust])
  return <div className="sound" ref={root}>
    <button title={title} aria-label={title} onClick={audio.toggle}>
      {value ? <Volume2 size={19}/> : <VolumeX size={19}/>}</button>
    <input aria-label="音量" aria-valuetext={value + '%'} type="range" value={value} min={0} max={100} step={1}
      style={{'--value': value + '%'} as CSSProperties} onChange={e => audio.change(e.target.valueAsNumber)}/>
    <label className="volume-number" title="输入音量百分比，或滚动鼠标滚轮微调">
      <input aria-label="音量百分比" type="number" min={0} max={100} step={1} value={empty ? '' : value}
        onFocus={e => e.currentTarget.select()} onBlur={() => setEmpty(false)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur() }}
        onChange={e => {
          const next = e.target.valueAsNumber
          setEmpty(!Number.isFinite(next))
          if (Number.isFinite(next)) audio.change(next)
        }}/>%
    </label>
  </div>
}

export function LiveVolume({video}: {video: HTMLVideoElement}) {
  const ref = useMemo(() => ({current: video}), [video])
  return <VolumeControl live audio={useVolume(ref, true)}/>
}
