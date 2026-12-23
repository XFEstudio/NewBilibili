import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Cat, Music, Footprints, Gamepad2, GraduationCap, Cpu, Dumbbell, Car, Coffee, Utensils, PawPrint, Laugh, Shirt, Tv, Clapperboard, Earth, ChevronLeft, ChevronRight, CirclePlay, Clock3, Download, Flame, History,
  House, Layers, LayoutGrid, LoaderCircle, Mail, Moon, Play, Radio, RefreshCw, Search, Settings, ShieldCheck,
  Star, Sun, Trash2, UserRound, UsersRound, X, type LucideIcon } from 'lucide-react'
import { api, request } from './bridge'
import { Avatar } from './Cards'
import { SessionContext, useSession } from './context'
import { Explore } from './Explore'
import { Feed, FeedHistory } from './feed'
import { Settings as Preferences } from './preferences'
import { Reports } from './Report'
import { localRoute } from './routes'
import { onBack, channels, initial, pushScreen, updateHistory, type Entry, type Go, type Screen } from './phoneNav'
import type { Profile } from './types'
import { playbackUrl, readPrefs, spaceUrl, type Prefs } from './utils'
import { Blank, Collection, Home, names } from './Views'
import { Reel, type ReelItem } from './Reel'
import { Watch } from './Watch'
import './phone.css'
import './phonePlayer.css'

const titles:Record<Screen,string> = {...names, home:'推荐', live:'直播', room:'直播间', bangumi:'番剧影视',
  season:'选集', mine:'我的', space:'个人空间', settings:'设置', messages:'消息', account:'账号管理', story:'竖屏',
  find:'搜索', upsearch:'用户', categories:'分区', downloads:'离线缓存', watch:'播放',following:'动态'}
const library:[Screen,LucideIcon][] = [['downloads',Download],['history',History],['favorites',Star],['later',Clock3]]
const nav:[Screen,LucideIcon,string][] = [['home',House,'首页'],['following',Layers,'动态'],['story',Play,'竖屏'],
  ['categories',LayoutGrid,'分区'],['mine',UserRound,'我的']]
const categoryIcons=[Cat,Music,Footprints,Gamepad2,GraduationCap,Cpu,Dumbbell,Car,Coffee,Utensils,PawPrint,Laugh,Shirt,Tv,Clapperboard,Earth]
const categories = ['动画','音乐','舞蹈','游戏','知识','科技','运动','汽车','生活','美食','动物圈','鬼畜','时尚','娱乐','影视','纪录片']

function Mine({go,dark,toggle}:{go:Go; dark:boolean; toggle:()=>void}) {
  const {profile,login,open} = useSession()
  const rows:[Screen,LucideIcon][] = [['creators',UsersRound],['messages',Mail],['account',ShieldCheck],['settings',Settings]]
  return <div className="m-mine">
    <div className="m-head"><button aria-label="切换主题" onClick={toggle}>{dark ? <Sun/> : <Moon/>}</button>
      <button aria-label="设置" onClick={()=>go('settings')}><Settings/></button></div>
    <button className="m-user" onClick={()=>profile.loggedIn ? open(spaceUrl(profile.mid)) : login()}>
      <Avatar name={profile.name || '登'} url={profile.avatar}/><span><b>{profile.name || '点击登录'}</b>
        <small>{profile.loggedIn ? 'LV'+profile.level+'　UID '+profile.mid : '同步关注、收藏与观看记录'}</small></span>
      {profile.loggedIn && '空间'}<ChevronRight size={17}/></button>
    <div className="m-shortcuts">{library.map(([page,Icon])=>
      <button key={page} onClick={()=>go(page)}><Icon/>{titles[page]}</button>)}</div>
    <div className="m-list">{rows.map(([page,Icon])=><button key={page} onClick={()=>go(page)}>
      <Icon/>{titles[page]}<ChevronRight size={17}/></button>)}</div>
  </div>
}

function Downloads() {
  const [items,setItems] = useState<{id:number;name:string;size:number}[]>()
  const [error,fail] = useState('')
  const [active,play] = useState(0)
  const [wide,setWide] = useState(false)
  useEffect(()=>{
    if(!wide) return
    void request('display',{source:'wide'})
    const off=onBack(()=>{setWide(false);return true})
    return ()=>{off();void request('display',{source:'normal'})}
  },[wide])
  useEffect(()=>{void request<typeof items>('downloads').then(setItems).catch(e=>fail(e.message))},[])
  if (!items && !error) return <div className="blank"><LoaderCircle className="spin"/></div>
  if (!items?.length) return <Blank message={error || '在播放页点下载，即可在这里离线观看'}/>
  return <div className="m-list">
    {active>0 && <div className={wide?'m-file expanded':'m-file'}><video className="m-local" src={'/saved/'+active} controls playsInline autoPlay
      onError={()=>fail('文件已移除或当前设备无法播放')}/><button className="m-file-zoom" onClick={()=>setWide(!wide)}>{wide?'退出全屏':'全屏'}</button></div>}
    {error && <p>{error}</p>}
    {items.map(row=><button key={row.id} onClick={()=>{play(row.id);fail('')}}>
      <CirclePlay/><span className="truncate">{row.name}</span><small>{(row.size/1048576).toFixed(1)} MB</small></button>)}
  </div>
}

function SearchPage({go,back,query,hot,refresh}:{go:Go;back:()=>void;query:string;hot:string[];refresh:()=>void}) {
  const {profile} = useSession()
  const key = 'queries.'+profile.mid
  const [terms,setTerms] = useState<string[]>(()=>{
    try { const list=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(list) ? list.filter(t=>typeof t==='string') : [] }
    catch { return [] }
  })
  const [value,change] = useState(query)
  const [offset,rotate] = useState(0)
  const [expanded,expand] = useState(false)
  const text=value.trim()
  function save(list:string[]) {
    setTerms(list)
    try {localStorage.setItem(key,JSON.stringify(list))} catch { /* Session only */ }
  }
  function search(term:string) {
    if (!term) return
    const route=localRoute(term)
    if (route) go(route.page,route.query)
    else { save(updateHistory(terms,term));go('search',term) }
  }
  const matches = [...new Set([...terms,...hot])].filter(t=>t.toLowerCase().includes(text.toLowerCase()))
  return <div className="m-find">
    <form className="m-head" onSubmit={e=>{e.preventDefault();search(text||hot[0])}}>
      <button type="button" aria-label="返回" onClick={back}><ChevronLeft/></button>
      <label className="m-key"><Search size={17}/><input value={value} maxLength={256} autoFocus enterKeyHint="search"
        placeholder={hot[0] || '搜索视频、UP 主或 BV 号'} onChange={e=>change(e.target.value)}/>
        {value && <button type="button" aria-label="清空" onClick={()=>change('')}><X size={16}/></button>}</label>
      <button type="submit">搜索</button>
    </form>
    {text ? <div className="m-list">
      <button onClick={()=>search(text)}><Search/>搜索 <span className="truncate">{text}</span></button>
      <button onClick={()=>go('upsearch',text)}><UserRound/>搜索 UP 主 <span className="truncate">{text}</span></button>
      {matches.slice(0,10).map(word=><button key={word} onClick={()=>search(word)}><History/>{word}</button>)}
    </div> : <>
      {terms.length>0 && <><h2>搜索历史<button aria-label="删除搜索历史" onClick={()=>save([])}><Trash2 size={17}/></button></h2>
        <div className="m-chips">{terms.slice(0,expanded?20:6).map(t=><button key={t} onClick={()=>search(t)}>{t}</button>)}
        {terms.length>6 && <button onClick={()=>expand(!expanded)}>{expanded?'收起':'更多'}</button>}</div></>}
      <h2>大家都在搜<button onClick={()=>hot.length>6 ? rotate((offset+6)%hot.length) : refresh()}>
        <RefreshCw size={14}/>换一换</button></h2>
      <div className="m-chips">{hot.concat(hot).slice(offset,offset+Math.min(6,hot.length)).map(word=>
        <button key={word} onClick={()=>search(word)}>{word}</button>)}</div>
      <h2><Flame size={19} fill="#ff7145" color="#ff7145"/>哔哩哔哩热搜</h2>
      <div className="m-trends">{hot.map((t,i)=><button key={t} onClick={()=>search(t)}>
        <b>{i+1}</b><span className="truncate">{t}</span>{i<3 && <em>热</em>}</button>)}</div>
      {!hot.length && <button className="text-btn" onClick={refresh}>重新获取热搜</button>}
    </>}
  </div>
}

// Keep Watch mounted while changing between the detail view and vertical mode.
// Avoid losing the decoded frames, the playhead and the current buffer.
function PhonePlayer({query,back,enter,fromStory}:{query:string;back:()=>void;fromStory:boolean;enter?:(auto:boolean)=>void}) {
  const vertical = !enter
  const {profile,prefs,notify}=useSession()
  const [history]=useState(()=>new FeedHistory(profile.mid))
  const [feed]=useState(()=>new Feed((source,cursor)=>api.videos(source,cursor),{
    loggedIn:profile.loggedIn,ratio:prefs.ratio,filters:prefs,history
  }))
  const [playlist,setPlaylist] = useState<ReelItem[]>(()=>query?[{query,cover:'',title:''}]:[])
  const detectOnce=useRef(!vertical && !fromStory)
  function detect(portrait:boolean) {
    if(!detectOnce.current) return
    detectOnce.current=false
    if(portrait)enter?.(true)
  }
  const rememberFirst=useCallback((cover:string,title:string)=>{
    setPlaylist(old=>old[0]?.query===query && !old[0].title ? [{query,cover,title},...old.slice(1)] : old)
  },[query])
  const [index,select] = useState(0)
  const [error,fail] = useState('')
  const [round,more] = useState(0)
  const busy=useRef(false)
  const initialLoad=useRef(true)
  useEffect(()=>()=>{void request('display',{source:'normal'}).catch(()=>{})},[])
  useEffect(()=>{
    if(!vertical) {select(0);return}
    let active=true
    busy.current=true
    const load = initialLoad.current ? feed.fill() : feed.loadMore()
    initialLoad.current=false
    void load.then(data=>{
      if(!active) return
      const links=[...data.items].sort((a,b)=>Number(a.duration>240)-Number(b.duration>240))
        .map(v=>({query:localRoute(playbackUrl(v))?.query||'',cover:v.cover,title:v.title}))
        .filter(link=>link.query && link.query.split('?')[0]!==query.split('?')[0])
      setPlaylist(old=>Array.from(new Map([...old,...links].map(item=>[item.query,item])).values()))
      fail(data.notice || (!links.length?'暂无更多视频':''))
    }).catch(e=>{if(active)fail(e.message)}).finally(()=>{if(active)busy.current=false})
    return ()=>{active=false;busy.current=false}
  },[feed,round,vertical,query])
  useEffect(()=>{
    if(!vertical || !playlist[index])return
    const item=feed.snapshot().items.find(v=>localRoute(playbackUrl(v))?.query===playlist[index].query)
    if(item)history.record([item])
  },[index,playlist,history,feed,vertical])
  function move(step:number) {
    const next=index+step
    if(next<0) return notify('已经是第一条')
    if(next>=playlist.length) {
      if(!busy.current) more(n=>n+1)
      notify(error||'正在加载下一条')
      return
    }
    if(step>0 && playlist.length-next<4 && !busy.current) more(n=>n+1)
    select(next)
  }
  const current=enter?0:index
  const item=playlist[current]
  return <Reel items={playlist} active={vertical} index={current} move={move}>
    {item ? <Watch query={item.query} key={current} mobile={{back,poster:item.cover,
      remember:current===0 && query ? rememberFirst : undefined,
      ...(enter ? {story:()=>{detectOnce.current=false;enter(false)},detect} : {move})}}/> :
      error ? <Blank message={error} retry={()=>{fail('');more(n=>n+1)}}/> : <div className="blank"><LoaderCircle className="spin"/></div>}
  </Reel>
}

export function Phone({profile,error,retry}:{profile:Profile;error:string;retry:()=>void}) {
  const key='preferences.'+profile.mid
  const [prefs,setPrefs]=useState<Prefs>(()=>readPrefs(key))
  const [dark,setDark]=useState(()=>localStorage.getItem('dark')==='true')
  const [stack,navigate]=useState<Entry[]>([initial])
  const [hot,setHot]=useState<string[]>([])
  const [toast,setToast]=useState('')
  const [later,updateLater]=useState(new Set<string>())
  const [refresh,refreshHome]=useState(0)
  const [pull,setPull]=useState(0)
  const [up,setUp]=useState(false)
  const touch=useRef<number|undefined>(undefined)
  const main=useRef<HTMLElement>(null)
  const positions=useRef(new WeakMap<Entry,number>())
  const entry=stack.at(-1)!
  const keep=['search','upsearch','space','season','popular','rank','bangumi','live','following','favorites','creators','later','history']
  const retained=stack.slice(0,-1).map((route,i)=>({route,i})).filter(({route})=>keep.includes(route.page)).slice(-2)
  const busy=useRef(new Set<string>())
  const timer=useRef(0)
  const {page,query}=stack.at(-1)!
  const inChannel=channels.some(([p])=>p===page)
  const isRoot=inChannel||nav.some(([p])=>page===p && p!=='story')
  const isVideo=page==='watch'||page==='story'
  const login=()=>{ void request('phoneLogin').catch(e=>notify(e.message)) }
  const notify=useCallback((value:string)=>{
    setToast(value)
    clearTimeout(timer.current)
    timer.current=window.setTimeout(()=>setToast(''),2600)
  },[])
  const go:Go=(next,term='')=>{
    if(next===page && term===query){
      if(next==='home' && !main.current?.scrollTop) refreshHome(n=>n+1)
      main.current?.scrollTo({top:0,behavior:'smooth'})
      return
    }
    navigate(old=>pushScreen(old,{page:next,query:term}))
  }
  const open=(url:string)=>{
    const route=localRoute(url)
    if (route) go(route.page,route.query)
    else notify('暂不支持该内容')
  }
  function back() {
    const dialog=Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1)
    if(dialog) {
      if(dialog.dispatchEvent(new Event('cancel',{cancelable:true}))) dialog.close()
      return
    }
    if(!window.dispatchEvent(new Event('phoneBack',{cancelable:true}))) return
    if(stack.length===1) void request('background')
    else navigate(old=>old.slice(0,-1))
  }
  const nativeBack=useEffectEvent(back)
  function trending(){
    void request<string[]>('explore',{source:'hot'}).then(setHot).catch(()=>{})
  }
  useEffect(()=>{
    trending()
    window.newBiliBack=()=>nativeBack()
    const id=setInterval(trending,300000)
    return ()=>{delete window.newBiliBack;clearInterval(id);clearTimeout(timer.current)}
  },[])
  useEffect(()=>{
    document.documentElement.dataset.theme=dark?'dark':'light'
    localStorage.setItem('dark',String(dark))
    void api.theme(dark).catch(()=>{})
  },[dark])
  useEffect(()=>{localStorage.setItem(key,JSON.stringify(prefs))},[key,prefs])
  useLayoutEffect(()=>{
    if(main.current) main.current.scrollTop=positions.current.get(entry)??0
    setUp((main.current?.scrollTop||0)>600)
    setPull(0)
  },[entry])
  async function setLater(bvid:string,add:boolean) {
    if (!profile.loggedIn){login();return false}
    if(busy.current.has(bvid))return false
    busy.current.add(bvid)
    try {
      await api.later(bvid,add)
      updateLater(old=>{const s=new Set(old);if(add)s.add(bvid);else s.delete(bvid);return s})
      notify(add?'已加入稍后再看':'已移出稍后再看')
      return true
    } catch(e) {notify((e as Error).message);return false}
    finally{busy.current.delete(bvid)}
  }
  function content({page,query}:Entry){
    switch(page){
      case 'home':return null
      case 'mine':return <Mine go={go} dark={dark} toggle={()=>setDark(!dark)}/>
      case 'find':return <SearchPage {...{go,back,query,hot}} refresh={trending}/>
      case 'categories':return <div className="m-categories">
        {categories.map((c,i)=>{const Icon=categoryIcons[i];return <button key={c} onClick={()=>go('search',c)}>
          <span style={{background:'hsl('+[338,203,270,26,157,217][i%6]+' 85% 94%)'}}>
          <Icon color={'hsl('+[338,203,270,26,157,217][i%6]+' 75% 55%)'}/></span>{c}</button>})}</div>
      case 'downloads':return <Downloads/>
      case 'story':case 'watch':return <PhonePlayer query={query} back={back} fromStory={stack.at(-2)?.page==='story'}
        enter={page==='watch'?auto=>{
          if(!auto) return go('story',query)
          navigate(old=>old.at(-1)===entry ? [...old.slice(0,-1),{page:'story',query}] : old)
        }:undefined}/>
      case 'settings':return <Preferences prefs={prefs} save={v=>setPrefs(p=>({...p,...v}))}/>
      case 'live':case 'room':case 'bangumi':case 'space':case 'season':case 'messages':case 'account':case 'upsearch':
        return <Explore page={page} query={query}/>
      default:return <Collection source={page} query={query}/>
    }
  }
  return <SessionContext.Provider value={{profile,prefs,login,open,notify,later,setLater,save:values=>setPrefs(p=>({...p,...values}))}}>
    <div className="phone" data-page={page}>
      {inChannel ? <header className="m-top">
        <div className="m-head">
          <button aria-label="我的账号" onClick={()=>profile.loggedIn?go('mine'):login()}>
            {profile.loggedIn?<Avatar url={profile.avatar} name={profile.name}/>:<span className="avatar">登录</span>}</button>
          <button className="m-key" onClick={()=>go('find')}><Search size={17}/>
            <span className="truncate">{hot[0]||'搜索视频、UP 主或 BV 号'}</span></button>
          <button aria-label="离线缓存" onClick={()=>go('downloads')}><Download/></button>
          <button aria-label="消息" onClick={()=>go('messages')}><Mail/></button>
        </div>
        <div className="m-tabs">{channels.map(([p,label])=><button key={p} aria-pressed={p===page} onClick={()=>go(p)}>
          {p==='live' && <Radio size={16}/>}{label}</button>)}</div>
      </header> : !isVideo && page!=='mine' && page!=='find' && <header className="m-bar">
        {!isRoot && <button aria-label="返回" onClick={back}><ChevronLeft/></button>}
        {page==='search'||page==='upsearch' ? <button className="m-term truncate" onClick={()=>go('find',query)}>{query}</button>
          : <b className="truncate">{titles[page]}</b>}
        <button aria-label="搜索" onClick={()=>go('find',['search','upsearch'].includes(page)?query:'')}><Search size={21}/></button>
      </header>}
      {error && !isVideo && <button className="m-retry" onClick={retry}>账号状态暂不可用，点此重试</button>}
      <main ref={main} onScroll={e=>{
        const y=e.currentTarget.scrollTop
        positions.current.set(entry,y)
        setUp(y>600)
      }} onTouchStart={e=>{
        touch.current=page==='home'&&!e.currentTarget.scrollTop?e.touches[0].clientY:undefined
      }} onTouchMove={e=>{
        if(touch.current!=null)setPull(Math.min(72,Math.max(0,(e.touches[0].clientY-touch.current)*.48)))
      }} onTouchCancel={()=>setPull(0)} onTouchEnd={()=>{if(pull>48)refreshHome(n=>n+1);setPull(0)}}>
        {pull>0 && <div className="m-pull" style={{height:pull}}>{pull>48?'松开刷新':'下拉刷新'}</div>}
        <Home visible={page==='home'} refreshId={refresh}/>
        {[...retained,{route:entry,i:stack.length-1}].map(({route,i})=>
          <div className="m-body" key={route.page==='story'||route.page==='watch' ? 'player:'+route.query : i+':'+route.page+':'+route.query} hidden={route!==entry}>
            {(route.page==='search'||route.page==='upsearch') && <div className="m-tabs results-switch">
              <button aria-pressed={route.page==='search'} onClick={()=>go('search',route.query)}>视频</button>
              <button aria-pressed={route.page==='upsearch'} onClick={()=>go('upsearch',route.query)}>UP 主</button>
            </div>}
            {content(route)}</div>)}
      </main>
      {isRoot && <footer className="m-nav">{nav.map(([p,Icon,label])=><button key={p} onClick={()=>go(p)}
        aria-pressed={p===page || p==='home'&&inChannel}>{p==='story'?<span><Icon fill="white" size={19}/></span>:<Icon/>}{label}</button>)}</footer>}
      {up && !isVideo && <button className="up" aria-label="回到顶部" onClick={()=>main.current?.scrollTo({top:0,behavior:'smooth'})}><ArrowUp/></button>}
      {toast && <div role="status" className="toast">{toast}</div>}
      <Reports/>
    </div>
  </SessionContext.Provider>
}
