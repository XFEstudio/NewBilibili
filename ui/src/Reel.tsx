import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { swipe } from './phoneNav'

export type ReelItem = {query:string; cover:string; title:string}

// Keep only two small, in-memory stills. Revisiting a clip can show its
// last frame while dragging without keeping extra video decoders alive.
function freeze(video:HTMLVideoElement | null) {
  if(!video || video.readyState<2 || !video.videoWidth || !video.videoHeight)return
  const canvas=document.createElement('canvas')
  const scale=Math.min(1,640/Math.max(video.videoWidth,video.videoHeight))
  canvas.width=Math.round(video.videoWidth*scale)
  canvas.height=Math.round(video.videoHeight*scale)
  const context=canvas.getContext('2d')
  if(!context)return
  try {context.drawImage(video,0,0,canvas.width,canvas.height);return canvas}
  catch {return}
}

function Neighbour({item,still,step}:{item:ReelItem;still?:HTMLCanvasElement;step:number}) {
  const frame=useRef<HTMLCanvasElement>(null)
  useLayoutEffect(()=>{
    if(still)frame.current?.getContext('2d')?.drawImage(still,0,0)
  },[still])
  return <div className="m-neighbour" aria-hidden style={{top:step*100+'%'}}>
    {item.cover && <img className="m-haze" src={item.cover} alt=""/>}
    {still ? <canvas ref={frame} width={still.width} height={still.height}/> :
      item.cover && <img src={item.cover} alt=""/>}
    <span>{item.title}</span>
  </div>
}

// Keep exactly one decoder. Neighbouring pages already have their real cover
// and title when the gesture begins. Only a completed swipe changes the video.
export function Reel({active, items, index, move, children}: {
  active:boolean; items:ReelItem[]; index:number; move:(step:number)=>void; children:ReactNode
}) {
  const track=useRef<HTMLDivElement>(null)
  const drag=useRef<{id:number;x:number;y:number;offset:number;axis?:'x'|'y'}|null>(null)
  const animation=useRef<Animation|null>(null)
  const moved=useRef(false)
  const stills=useRef(new Map<string,HTMLCanvasElement>())
  useLayoutEffect(()=>{
    const el=track.current!
    function reset() {
      animation.current?.cancel()
      animation.current=null
      drag.current=null
      el.style.transform=''
    }
    reset()
    window.addEventListener('resize',reset)
    return ()=>{window.removeEventListener('resize',reset);reset()}
  },[index,active])
  function settle(step:number) {
    const el=track.current!, gesture=drag.current
    drag.current=null
    if(gesture?.axis!=='y')return
    const canSwitch=step!==0 && !!items[index+step]
    const end=canSwitch ? -step*el.clientHeight : 0
    const slide=el.animate([
      {transform:el.style.transform || 'translateY(0)'},
      {transform:'translate3d(0,'+end+'px,0)'}
    ],{duration:matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : canSwitch ? 245 : 180,
      easing:'cubic-bezier(.2,.75,.26,1)',fill:'forwards'})
    animation.current=slide
    slide.onfinish=()=>{
      if(animation.current!==slide)return
      if(canSwitch){
        const still=freeze(el.querySelector<HTMLVideoElement>('.screen video:not(.standby)'))
        const cache=stills.current
        if(still && items[index]){
          const key=items[index].query
          cache.delete(key)
          cache.set(key,still)
          if(cache.size>2)cache.delete(cache.keys().next().value!)
        }
      } else {
        el.style.transform=''
        slide.cancel()
        animation.current=null
      }
      if(step)move(step)
    }
  }
  return <div className="m-reel" onPointerDownCapture={e=>{
    if(!e.isPrimary||e.pointerType!=='touch') return
    moved.current=false
    if(!active||animation.current||!(e.target instanceof Element)||
      e.target.closest('.wide,.m-scrim,.deck,.m-overlay,.dm-options,dialog,input,textarea,.player-menu')) return
    drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,offset:0}
  }} onPointerMoveCapture={e=>{
    const point=drag.current
    if(!point||point.id!==e.pointerId)return
    const dx=e.clientX-point.x,dy=e.clientY-point.y
    if(!point.axis && Math.max(Math.abs(dx),Math.abs(dy))>10)
      point.axis=Math.abs(dy)>Math.abs(dx)*1.15?'y':'x'
    if(point.axis!=='y')return
    moved.current=true
    const el=track.current!
    const limit=el.clientHeight
    point.offset=items[index-Math.sign(dy)] ? Math.max(-limit,Math.min(limit,dy)) : dy*.16
    el.style.transform='translate3d(0,'+point.offset+'px,0)'
  }} onPointerUpCapture={e=>{
    const point=drag.current
    if(point?.id===e.pointerId)settle(swipe(e.clientX-point.x,e.clientY-point.y))
  }} onPointerCancelCapture={()=>settle(0)}
    onClickCapture={e=>{if(moved.current&&e.detail){e.preventDefault();e.stopPropagation();moved.current=false}}}>
    <div ref={track} className="m-track">
      {children}
      {active && [-1,1].map(step=>{
        const item=items[index+step]
        return item && <Neighbour key={step} item={item} step={step} still={stills.current.get(item.query)}/>
      })}
    </div>
  </div>
}
