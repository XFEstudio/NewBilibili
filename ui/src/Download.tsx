import { useSyncExternalStore } from 'react'
import { Download, XCircle } from 'lucide-react'
import type { Part } from './Player'
import { api, phone, request } from './bridge'
import { useSession } from './context'

const jobs = new Map<number, number>()
const listeners = new Set<() => void>()
function update(cid:number, percent?:number) {
  if (percent == null) jobs.delete(cid)
  else jobs.set(cid, percent)
  listeners.forEach(fn => fn())
}
api.downloadProgress((cid, percent) => { if (jobs.has(cid)) update(cid, percent) })
function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function DownloadButton({part, title}: {part:Part; title:string}) {
  const {notify} = useSession()
  const {cid, bvid, epId} = part
  const percentage = useSyncExternalStore(subscribe, () => jobs.get(cid))
  async function download() {
    if (jobs.has(cid)) {
      await request('cancelDownload', {cid}).catch(err => notify(err.message))
      return
    }
    update(cid, 0)
    try {
      const result = await request<{label:string; path:string}>('downloadVideo', {
        cid, bvid, epId, quality:Number(localStorage.getItem('quality')) || 80,
        text:title + (part.part > 1 ? ' P' + part.part : ''),
      })
      notify(result.label + (phone ? ' 已保存到相册 / NewBilibili' : ' 已保存到 视频 / NewBilibili'))
    } catch (err) { notify((err as Error).message) }
    finally { update(cid) }
  }
  return <button title={percentage == null ? '下载当前视频为 MP4' : '取消下载'} onClick={() => void download()}>
    {percentage == null ? <><Download/><span>下载</span></> : <><XCircle/>{percentage}%</>}
  </button>
}
