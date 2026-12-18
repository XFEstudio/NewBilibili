import { useEffect, useRef, useState } from 'react'
import { AppWindow, ArrowDownToLine, Check, Monitor, Pin, Power, X } from 'lucide-react'
import { api, request } from './bridge'
import { levelingEnabled, setLeveling } from './loudness'
import './desktop.css'

const actions = {ask: '每次询问', tray: '最小化到托盘', exit: '退出客户端'}
type CloseAction = keyof typeof actions
type State = { startup: boolean; closeAction: CloseAction; offerShortcuts: boolean }
const refreshEvent = 'desktop-preferences'
const offerKey = 'shortcut-prompt-seen'
const manual = '请右键单击任务栏上的 NewBilibili 图标，选择「固定到任务栏」。'

function ShortcutButtons() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function add(method: 'shortcut' | 'pinTaskbar') {
    setBusy(true)
    setMessage('')
    const desktop = method === 'shortcut'
    try {
      const result = await request<string>(method)
      const messages: Record<string, string> = {
        exists: desktop ? '桌面上已有此快捷方式。' : '已固定到任务栏。',
        created: '已在桌面创建 NewBilibili 快捷方式。',
        conflict: '桌面已有同名快捷方式，已保留原文件。',
        unavailable: '无法创建快捷方式，请检查桌面文件夹的写入权限。',
        pinned: '已固定到任务栏。', declined: '本次未固定到任务栏。', manual,
      }
      setMessage(messages[result] || '未能确认操作结果，请检查后再试。')
    } catch {
      setMessage(desktop ? '未能确认是否创建成功，请检查桌面。' : manual)
    } finally { setBusy(false) }
  }
  return <>
    <div className="presets shortcuts">
      <button disabled={busy} onClick={() => add('pinTaskbar')}><Pin size={17}/>固定到任务栏</button>
      <button disabled={busy} onClick={() => add('shortcut')}><Monitor size={17}/>创建桌面快捷方式</button>
    </div>
    {message && <p role="status">{message}</p>}
  </>
}

export function LevelingOption() {
  const [enabled, setEnabled] = useState(levelingEnabled)
  return <section>
    <label className="desktop-toggle"><input type="checkbox" checked={enabled}
      onChange={e => { setLeveling(e.target.checked); setEnabled(e.target.checked) }}/>全局音量统一</label>
    <p>自动减小不同视频和直播之间的音量差异。播放时仍可手动调节音量。</p>
  </section>
}

export function DesktopOptions() {
  const [state, setState] = useState<State>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    const refresh = () => {
      void request<State>('desktopState').then(setState).catch(() => setError('无法读取 Windows 设置。'))
    }
    refresh()
    window.addEventListener(refreshEvent, refresh)
    return () => window.removeEventListener(refreshEvent, refresh)
  }, [])
  async function change(method: 'startup' | 'closeAction', params: object) {
    setSaving(true)
    setError('')
    try { setState(await request<State>(method, params)) }
    catch { setError('保存失败，请检查当前用户的 Windows 设置权限。') }
    finally { setSaving(false) }
  }
  return <section className="desktop-options">
    <label className="desktop-toggle"><input type="checkbox" disabled={!state || saving}
      checked={state?.startup ?? false} onChange={e => change('startup', {add: e.target.checked})}/>开机自启</label>
    <p>登录 Windows 后自动启动 NewBilibili，停留在系统托盘。</p>
    <h2>关闭主窗口时</h2>
    <div className="presets" role="group" aria-label="关闭主窗口时">
      {(Object.keys(actions) as CloseAction[]).map(source => {
        const active = state?.closeAction === source
        return <button key={source} disabled={!state || saving} aria-pressed={active} className={active ? 'active' : ''}
          onClick={() => change('closeAction', {source})}>{active && <Check size={15}/>}{actions[source]}</button>
      })}
    </div>
    {error && <p role="alert">{error}</p>}
    <h2>快捷方式</h2>
    <ShortcutButtons/>
  </section>
}

export function DesktopDialogs() {
  const dialog = useRef<HTMLDialogElement>(null)
  const [offer, setOffer] = useState(false)
  const [closing, setClosing] = useState(false)
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const close = api.on('closeRequested', () => {
      setClosing(true)
      setRemember(false)
      setError('')
    })
    const dismiss = api.on('closeDismissed', () => setClosing(false))
    void request<State>('desktopState').then(state => {
      if (state.offerShortcuts && !localStorage.getItem(offerKey)) setOffer(true)
    }).catch(() => {})
    return () => { close(); dismiss() }
  }, [])
  useEffect(() => {
    const el = dialog.current!
    if (closing || offer) el.showModal()
    return () => { if (el.open) el.close() }
  }, [closing, offer])
  async function resolve(source: 'tray' | 'exit' | 'cancel') {
    if (busy) return
    if (!closing) {
      setOffer(false)
      localStorage.setItem(offerKey, '1')
      return
    }
    setBusy(true)
    try {
      await request('resolveClose', {source, add: source !== 'cancel' && remember})
      setClosing(false)
      if (remember && source !== 'cancel') window.dispatchEvent(new Event(refreshEvent))
    } catch { setError('未能保存，请取消勾选「不再询问」后重试。') }
    finally { setBusy(false) }
  }
  return <dialog className="desktop-dialog" ref={dialog} aria-labelledby="desktop-heading"
    onCancel={e => { e.preventDefault(); void resolve('cancel') }}>
    <button className="desktop-dismiss" aria-label="取消" onClick={() => resolve('cancel')}><X size={18}/></button>
    <div className="desktop-symbol">{closing ? <Power size={22}/> : <AppWindow size={23}/>}</div>
    <h2 id="desktop-heading">{closing ? '关闭主窗口' : '想从哪里打开 NewBilibili？'}</h2>
    {closing ? <>
      <p>最小化到托盘后可继续播放。<br/>退出客户端将同时关闭独立播放窗口。</p>
      <label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>不再询问</label>
      {error && <p role="alert">{error}</p>}
      <div className="desktop-actions">
        <button className="secondary" disabled={busy} onClick={() => resolve('exit')}><Power size={16}/>退出客户端</button>
        <button className="primary" disabled={busy} onClick={() => resolve('tray')}><ArrowDownToLine size={16}/>最小化到托盘</button>
      </div>
    </> : offer && <>
      <p>可同时添加，也可稍后在「偏好设置」中添加。</p>
      <ShortcutButtons/>
      <div className="desktop-actions"><button className="primary" onClick={() => resolve('cancel')}>完成</button></div>
    </>}
  </dialog>
}
