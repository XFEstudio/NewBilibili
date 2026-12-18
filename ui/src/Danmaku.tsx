import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Check, LoaderCircle, MessageSquareOff, MessageSquareText, RefreshCw, SlidersHorizontal, Type } from 'lucide-react'
import { request } from './bridge'
import { useSession } from './context'
import { renderDanmaku } from './danmakuRenderer'
import { allowed, areas, blocks, defaults, parseSettings, speeds, switches, type DMPreferences } from './dmSettings'
import type { Danmaku } from './danmakuTiming'
import './danmaku.css'

const storageKey = 'player.danmaku'
const modes = [{value: 1, label: '滚动'}, {value: 5, label: '顶部'}, {value: 4, label: '底部'}]
const colors = [
  ['白色', '#ffffff'], ['红色', '#ff4141'], ['粉色', '#ff76b1'], ['橙色', '#ff9a20'],
  ['黄色', '#ffe12d'], ['绿色', '#34c759'], ['蓝色', '#35adff'], ['紫色', '#aa79ff'],
]

function readSettings() {
  try { return parseSettings(localStorage.getItem(storageKey)) }
  catch { return defaults }
}

export function useDanmaku(videoRef: RefObject<HTMLVideoElement | null>, aid: number, cid: number) {
  const [settings, setSettings] = useState(readSettings)
  const [error, setError] = useState('')
  const [version, reload] = useState(0)
  const sent = useRef<((item: Danmaku) => void) | null>(null)
  const update = (patch: Partial<DMPreferences>) => setSettings(previous => ({...previous, ...patch}))
  const toggle = useCallback(() => setSettings(previous => ({...previous, enabled: !previous.enabled})), [])
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(settings)) }
    catch { /* Settings remain active for the duration of this session. */ }
  }, [settings])
  return {videoRef, aid, cid, settings, enabled: settings.enabled, update, toggle, sent,
    error, setError, version, retry: () => reload(v => v + 1)}
}

type Props = {state: ReturnType<typeof useDanmaku>}

export function DanmakuOverlay({state}: Props) {
  const {videoRef, cid, version, sent, settings, setError} = state
  const root = useRef<HTMLDivElement>(null)
  // Preserve pending and cached data across resizing, settings and visibility changes.
  const load = useMemo(() => {
    const cache = new Map<number, Promise<Danmaku[]>>()
    return (segment: number) => {
      for (const key of cache.keys()) if (Math.abs(key - segment) > 2) cache.delete(key)
      if (!cache.has(segment)) cache.set(segment, request<Danmaku[]>('danmaku', {cid, segment}))
      return cache.get(segment)!
    }
  }, [cid, version])

  useLayoutEffect(() => {
    setError('')
    if (!settings.enabled || !root.current || !videoRef.current || !cid) return
    const renderer = renderDanmaku(videoRef.current, root.current, settings,
      segment => load(segment).then(items => items.filter(item => allowed(item, settings))), setError)
    sent.current = renderer.sent
    return () => {
      sent.current = null
      renderer.dispose()
    }
  }, [videoRef, sent, settings.enabled, settings.area, settings.size, settings.speed, settings.sync,
    settings.screenSync, settings.bold, settings.avoidSubtitle, settings.blockScroll, settings.blockTop,
    settings.blockBottom, settings.blockColor, cid, load, setError])

  return <div ref={root} className="dm-layer" aria-hidden style={{opacity: settings.opacity / 100}}/>
}

export function DanmakuBar({state}: Props) {
  return <Composer key={state.cid} state={state}/>
}

function DisplaySettings({state: {settings, update}}: Props) {
  const range = (name: string, value: number, min: number, max: number, output: string, change: (n: number) => void) =>
    <label>{name}
      <input type="range" min={min} max={max} value={value} aria-label={name} aria-valuetext={output}
        style={{'--value': (value-min) / (max-min) * 100 + '%'} as CSSProperties}
        onChange={e => change(e.currentTarget.valueAsNumber)}/>
      <output>{output}</output>
    </label>
  return <div className="dm-options dm-display" role="group" aria-label="弹幕设置">
    <div className="dm-heading">
      <strong>弹幕设置</strong>
      <button type="button" onClick={() => update({...defaults, enabled: settings.enabled})}>恢复默认</button>
    </div>
    <div className="dm-choices">屏蔽类型
      {(Object.keys(blocks) as (keyof typeof blocks)[]).map(key =>
        <button type="button" key={key} aria-pressed={settings[key]} onClick={() => update({[key]: !settings[key]})}>
          {blocks[key]}</button>)}
    </div>
    {range('不透明度', settings.opacity, 10, 100, settings.opacity + '%', opacity => update({opacity}))}
    {range('显示区域', areas.indexOf(settings.area), 0, areas.length - 1, settings.area + '%', i => update({area: areas[i]}))}
    {range('弹幕速度', speeds.indexOf(settings.speed), 0, speeds.length - 1,
      ['极慢','较慢','适中','较快','极快'][speeds.indexOf(settings.speed)], i => update({speed: speeds[i]}))}
    {range('字体大小', settings.size, 50, 170, settings.size + '%', size => update({size}))}
    <div className="dm-switches">
      {(Object.keys(switches) as (keyof typeof switches)[]).map(key =>
        <label key={key}><input type="checkbox" checked={settings[key]}
          onChange={e => update({[key]: e.currentTarget.checked})}/>{switches[key]}</label>)}
    </div>
  </div>
}

function Composer({state}: Props) {
  const {profile, login, notify} = useSession()
  const {aid, cid, videoRef, enabled, sent} = state
  const [text, setText] = useState('')
  const [mode, setMode] = useState(1)
  const [color, setColor] = useState(colors[0][1])
  const [panel, setPanel] = useState<'display' | 'style' | null>(null)
  const [sending, setSending] = useState(false)
  const [feedback, setFeedback] = useState('')
  const bar = useRef<HTMLFormElement>(null)
  const pending = useRef(false)
  const timer = useRef(0)

  useEffect(() => () => clearTimeout(timer.current), [])
  function report(message: string) {
    // The app-wide toast is outside the browser's fullscreen layer.
    if (!document.fullscreenElement || !bar.current) return notify(message)
    clearTimeout(timer.current)
    setFeedback(message)
    timer.current = window.setTimeout(() => setFeedback(''), 3000)
  }

  useEffect(() => {
    if (!panel) return
    function close(e: PointerEvent) {
      if (!bar.current?.contains(e.target as Node)) setPanel(null)
    }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setPanel(null) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', escape)
    }
  }, [panel])

  async function send() {
    setPanel(null)
    if (!profile.loggedIn) { login(); return }
    if (pending.current || !text.trim()) return
    const video = videoRef.current
    if (!aid || !cid || !video || video.readyState < 1 || video.seeking) {
      report('请等待视频就绪再发送弹幕')
      return
    }
    const item = {text: text.trim(), mode, color: parseInt(color.slice(1), 16),
      progress: Math.floor(video.currentTime * 1000)}
    pending.current = true
    setSending(true)
    try {
      const ok = await request<boolean>('sendDanmaku', {aid, cid, ...item})
      if (!ok) { report('弹幕发送结果未确认，请勿重复发送'); return }
      if (bar.current) {
        setText('')
        sent.current?.(item)
      }
      report('弹幕已发送')
    } catch (error) {
      report((error as Error).message)
    } finally {
      pending.current = false
      setSending(false)
    }
  }

  const title = (enabled ? '关闭' : '开启') + '弹幕 (D)'
  return <form className="dm-bar" ref={bar} onSubmit={e => { e.preventDefault(); void send() }}>
    {feedback && <div className="dm-feedback" role="status">{feedback}</div>}
    <button className="dm-toggle" type="button" aria-pressed={enabled} onClick={state.toggle} title={title}>
      {enabled ? <MessageSquareText/> : <MessageSquareOff/>}<span>弹幕</span>
    </button>
    <button type="button" className="dm-icon" title="弹幕设置" aria-expanded={panel === 'display'}
      onClick={() => setPanel(panel === 'display' ? null : 'display')}><SlidersHorizontal/></button>
    {enabled && state.error && <button type="button" className="dm-icon" onClick={state.retry}
      title={state.error}><RefreshCw/></button>}
    <div className="dm-input">
      <button type="button" className="dm-icon dm-type" title="弹幕样式" aria-expanded={panel === 'style'}
        onClick={() => setPanel(panel === 'style' ? null : 'style')}>
        <Type/><i style={{backgroundColor: color}}/>
      </button>
      {profile.loggedIn ?
        <input aria-label="弹幕内容" placeholder="发一条弹幕" value={text} maxLength={profile.level === 1 ? 20 : 100}
          readOnly={sending} onChange={e => setText(e.target.value)} onFocus={() => setPanel(null)}/> :
        <button type="button" onClick={login} className="dm-login">登录后发送弹幕</button>}
      <button className="dm-send" type="submit" disabled={sending || (profile.loggedIn && !text.trim())}>
        {sending ? <LoaderCircle className="spin"/> : '发送'}
      </button>
    </div>
    {panel === 'display' && <DisplaySettings state={state}/>}
    {panel === 'style' && <div className="dm-options" role="group" aria-label="弹幕样式">
      <strong>弹幕样式</strong>
      <div className="dm-choices">位置
        {modes.map(({value, label}) => <button type="button" key={value} aria-pressed={mode === value}
          onClick={() => setMode(value)}>{label}</button>)}
      </div>
      <div className="dm-colors">
        {colors.map(([label, hex]) => <button key={hex} type="button" title={label} aria-pressed={color === hex}
          style={{backgroundColor: hex}} onClick={() => setColor(hex)}>
          {color === hex && <Check size={14}/>}
        </button>)}
      </div>
    </div>}
  </form>
}
