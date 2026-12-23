import type {Track} from './dash'

const prefix = 'newbilibili-video-v1-'
const setting = 'cacheUntilEnd'
export function continuous() {
  try { return localStorage.getItem(setting) === 'true' } catch { return false }
}
export function setContinuous(value: boolean) {
  localStorage.setItem(setting, String(value))
  window.dispatchEvent(new Event('cachemode'))
}

async function names() {
  return (await caches.keys()).filter(name => name.startsWith(prefix))
}

export async function clearVideoCache() {
  await Promise.all((await names()).map(name => caches.delete(name)))
  localStorage.setItem('clearVideoCache', String(Date.now()))
  window.dispatchEvent(new Event('cacheclear'))
}

type Range = {start:number; end:number}
type Read = (row:Track, range:Range, signal:AbortSignal) => Promise<ArrayBuffer>

// Only consult a cached range after a fresh, authorized playback manifest.
// CDN signatures and account credentials are never stored in cache keys.
export function rangeStore(scope:string, fetchRange:Read, failure:() => void) {
  let disabled = false
  const inflight = new Map<string, Promise<ArrayBuffer>>()
  const name = prefix + scope
  const storage = (async () => {
    if (typeof caches === 'undefined') { if (continuous()) failure(); return }
    const old = (await names()).filter(entry => entry !== name)
    await Promise.all(old.slice(0, -2).map(entry => caches.delete(entry)))
    return caches.open(name)
  })().catch(() => { if (continuous()) failure(); return undefined })
  async function read(row:Track, range:Range, signal:AbortSignal) {
    const disk = await storage
    signal.throwIfAborted()
    if (!disk || disabled) return fetchRange(row, range, signal)
    const key = new URL('/_video/' + [row.id, row.codecs, row.bandwidth, row.index, range.start, range.end,
      encodeURIComponent(new URL(row.urls[0]).pathname)].join('/'), location.origin).href
    const other = inflight.get(key)
    if (other) {
      try { return await other }
      catch { signal.throwIfAborted() }
    }
    async function load() {
      try {
        const hit = await disk!.match(key)
        const bytes = await hit?.arrayBuffer()
        if (bytes?.byteLength === range.end - range.start + 1) return bytes
      } catch { /* Retry a missing or evicted range from the network. */ }
      signal.throwIfAborted()
      const bytes = await fetchRange(row, range, signal)
      if (!signal.aborted && !disabled) {
        try { await disk!.put(key, new Response(bytes)) }
        catch { disabled = true; failure() }
      }
      return bytes
    }
    const task = load()
    inflight.set(key, task)
    try { return await task }
    finally { if (inflight.get(key) === task) inflight.delete(key) }
  }
  return {
    read,
    async writable() { return !!await storage && !disabled },
    disable() { disabled = true },
  }
}
