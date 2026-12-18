import { useEffect, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, LoaderCircle, RefreshCw, ScanLine, ShieldCheck, Smartphone, X } from 'lucide-react'
import { api } from './bridge'
import './login.css'

type Phase = 'loading' | 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error'

export function LoginDialog({onDismiss}: {onDismiss: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [version, setVersion] = useState(0)
  const [phase, setPhase] = useState<Phase>('loading')
  const [image, setImage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  useEffect(() => {
    const id = crypto.randomUUID()
    let disposed = false
    let timer: number
    const stop = () => {
      if (disposed) return
      disposed = true
      clearTimeout(timer)
      void api.cancelLogin(id).catch(() => {})
    }
    const fail = (reason: unknown) => {
      if (disposed) return
      setImage('')
      setError(reason instanceof Error ? reason.message : '无法连接登录服务，请稍后再试。')
      setPhase('error')
      stop()
    }
    async function poll() {
      try {
        const state = await api.pollLogin(id)
        if (disposed) return
        setPhase(state)
        if (state === 'expired' || state === 'confirmed') {
          setImage('')
          stop()
        } else {
          timer = window.setTimeout(poll, 2000)
        }
      } catch (e) { fail(e) }
    }
    api.startLogin(id).then(png => {
      if (disposed) return
      if (!png?.startsWith('data:image/png;base64,')) throw new Error('二维码生成失败。')
      setImage(png)
      setPhase('waiting')
      timer = window.setTimeout(poll, 2000)
    }).catch(fail)
    return stop
  }, [version])

  function refresh() {
    setImage('')
    setError('')
    setPhase('loading')
    setVersion(v => v + 1)
  }
  const scanned = phase === 'scanned'
  const retry = phase === 'error' || phase === 'expired'
  return <dialog ref={dialog} className="login-dialog" aria-labelledby="login-title"
    onCancel={onDismiss} onClick={e => { if (e.target === e.currentTarget) onDismiss() }}>
    <div className="login-panel">
      <button className="icon dismiss" aria-label="关闭登录弹窗" onClick={onDismiss}><X/></button>
      <h2 id="login-title">扫码登录</h2>
      <p className="login-guide">打开哔哩哔哩 App，使用 <ScanLine size={17}/> 扫一扫</p>
      <div className="qr-frame" aria-live="polite">
        {phase === 'waiting' && image ?
          <img className="qr-image" alt="请用哔哩哔哩 App 扫描二维码登录" src={image} draggable={false}/> :
          phase === 'loading' ? <><LoaderCircle className="spin"/>正在获取二维码…</> :
          retry ? <><CircleAlert size={36}/><strong>{phase === 'expired' ? '二维码已过期' : '登录暂不可用'}</strong>
            {error && <small>{error}</small>}</> :
          <>{scanned ? <Smartphone size={40}/> : <CircleCheck size={40}/>}
            <strong>{scanned ? '扫码成功' : '登录成功'}</strong>
            <small>{scanned ? '请在手机上确认登录' : '正在同步账号…'}</small></>}
      </div>
      <button className="refresh-login text-btn" onClick={refresh} disabled={phase === 'loading' || phase === 'confirmed'}>
        <RefreshCw size={15}/>{scanned ? '重新扫码' : retry ? '重新获取二维码' : '刷新二维码'}
      </button>
      <p className="login-foot"><ShieldCheck size={16}/>登录状态仅保存在此设备</p>
    </div>
  </dialog>
}
