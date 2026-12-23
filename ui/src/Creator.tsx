import { useEffect, useState } from 'react'
import { Check, LoaderCircle, Plus } from 'lucide-react'
import { useSession } from './context'
import { request } from './bridge'
import { Avatar } from './Cards'
import { formatCount, spaceUrl } from './utils'
import { ReportButton } from './Report'
import type { Creator, Video } from './types'

export type SpaceInfo = Creator & {bio: string; fans: number; likes: number; uploads: number; following: boolean}
export function Follow({user, onChange}: {user: SpaceInfo; onChange?: (add: boolean) => void}) {
  const {profile, notify, login} = useSession()
  const [following, setFollowing] = useState(user.following)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  async function change() {
    if (!profile.loggedIn) return login()
    if (following && !confirm) return setConfirm(true)
    if (busy) return
    setBusy(true)
    try {
      await request<boolean>('follow', {id: user.mid, add: !following})
      setFollowing(!following)
      onChange?.(!following)
      notify(following ? '已取消关注' : '已关注 ' + user.name)
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setBusy(false)
      setConfirm(false)
    }
  }
  if (profile.mid === user.mid) return null
  return <div className="row">
    {confirm && <button className="text-btn" disabled={busy} onClick={() => setConfirm(false)}>返回</button>}
    <button className={following ? 'secondary' : 'primary'} disabled={busy} onClick={change}>
      {busy ? <LoaderCircle className="spin" size={16}/> : following ? <Check size={16}/> : <Plus size={16}/>}
      {confirm ? '确认取消关注' : following ? '已关注' : '关注'}
    </button>
  </div>
}


export function CreatorPanel({video,story}: {video: Video; story?:boolean}) {
  const {open} = useSession()
  const [user, setUser] = useState<SpaceInfo>()
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const {mid, author, avatar} = video
  useEffect(() => {
    let active = true
    setFailed(false)
    void request<SpaceInfo>('explore', {source: 'space', id: mid}).then(data => {
      if (active && data.mid === mid) setUser(data)
      else if (active) setFailed(true)
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [mid, retry])
  if(story) return <div className="m-story-user">
    <button onClick={()=>open(spaceUrl(mid))}><Avatar url={user?.avatar||avatar} name={author}/><span className="truncate">{author}</span></button>
    {user && <Follow user={user}/>}
  </div>
  return <div className="creator-panel">
    <div className="creator-head">
      <button className="watch-author" onClick={() => open(spaceUrl(mid))} title={user?.bio || '查看个人空间'}>
        <Avatar name={author} url={user?.avatar || avatar}/>
        <span><b className="truncate">{user?.name || author}</b><small className="truncate">{user?.bio || '查看个人空间'}</small></span>
      </button>
      {user && <Follow user={user} onChange={add => setUser({...user, following: add, fans: Math.max(0, user.fans + (add ? 1 : -1))})}/>}
      {failed && <button className="text-btn" onClick={() => setRetry(n => n + 1)}>重试</button>}
    </div>
    <div className="creator-stats">
      {user ? <>
        <span><b>{formatCount(user.fans)}</b>粉丝</span>
        <span><b>{formatCount(user.likes)}</b>获赞</span>
        <span><b>{formatCount(user.uploads)}</b>投稿</span>
      </> : <span>{failed ? '资料加载失败' : '正在加载资料…'}</span>}
      <ReportButton target={{source:'user', mid, label:author}} compact/>
    </div>
  </div>
}
