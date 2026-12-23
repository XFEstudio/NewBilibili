import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react'

import { phone, request } from './bridge'

export function RichText({text, emotes}: {text: string; emotes?: Record<string, string>}) {
  if (!emotes) return text
  return text.split(/(\[[^\]\n]{1,80}\])/g).map((s, i) => emotes[s] && Object.hasOwn(emotes, s)
    ? <img className="inline-emote" key={i} loading="lazy" src={emotes[s]} alt={s} title={s}/> : s)
}

export function Photos({images, label = '动态图片'}: {images: string[]; label?: string}) {
  const [saving, setSaving] = useState(false)
  const [message, show] = useState('')
  async function save(url:string) {
    if (saving) return
    setSaving(true)
    show('')
    try {
      const path = await request<string>('saveImage', {query:url})
      show(phone ? '原图已保存到相册 / NewBilibili' : '已保存至 ' + path)
    } catch (e) { show((e as Error).message) }
    finally { setSaving(false) }
  }
  const [index, setIndex] = useState<number>()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    show('')
    if (index == null) dialog.current?.close()
    else if (!dialog.current?.open) dialog.current?.showModal()
  }, [index])
  const move = (step: number) => setIndex(current => ((current ?? 0) + images.length + step) % images.length)
  return <>
    <div className="ex-photos" data-size={images.length}>
      {images.map((src, i) => <button key={src} className="watch" onClick={() => setIndex(i)} onContextMenu={e => { e.preventDefault(); setIndex(i) }} aria-label={'查看图片 ' + (i + 1)}>
        <img className="cover" src={src} alt={label + ' ' + (i + 1)} loading="lazy" decoding="async"
          onError={e => { e.currentTarget.alt = '图片加载失败，点击重试' }}/>
      </button>)}
    </div>
    <dialog ref={dialog} className="ex-lightbox" aria-label={label} onCancel={() => setIndex(undefined)}
      onClick={e => { if (e.target === e.currentTarget) setIndex(undefined) }}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft') move(-1)
        if (e.key === 'ArrowRight') move(1)
      }}>
      {index != null && <>
        <button className="ex-close" aria-label="关闭图片" onClick={() => setIndex(undefined)}><X/></button>
        <button className="ex-save" disabled={saving} onClick={() => void save(images[index])}><Download size={17}/>{saving ? '保存中' : '保存原图'}</button>
        {message && <output>{message}</output>}
        <img src={images[index]} onContextMenu={e => { e.preventDefault(); void save(images[index]) }} alt={'动态图片 ' + (index + 1)}/>
        {images.length > 1 && <>
          <button className="ex-prev" aria-label="上一张" onClick={() => move(-1)}><ChevronLeft/></button>
          <button className="ex-next" aria-label="下一张" onClick={() => move(1)}><ChevronRight/></button>
          <span>{index + 1} / {images.length}</span>
        </>}
      </>}
    </dialog>
  </>
}
