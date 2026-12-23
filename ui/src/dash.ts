import { continuous, rangeStore } from './mediaCache'

// Bilibili's on-demand DASH files are indexed by a single ISO BMFF sidx box.
// Use the browser decoder and a single media clock for both tracks.
export type Track = {
  id: number; label: string; urls: string[]; codecs: string; width: number; height: number
  bandwidth: number; init: string; index: string
}
export type Quality = {id: number; label: string; needVip?: boolean; needLogin?: boolean; dashOnly?: boolean}
export type Choice = Quality & {width?: number; height?: number; access?: 'vip' | 'login' | 'decoder' | 'check' | 'dash'}
export type Streams = {
  video: Track[]; audio: Track[]; duration: number
  mp4: string[]; quality: number; label: string; qualities: Quality[]
}
type Span = {start: number; end: number}
type Segment = Span & {time: number; duration: number}

export function byteRange(value: string): Span {
  const match = /^(\d+)-(\d+)$/.exec(value)
  if (!match || +match[1] > +match[2] || +match[2] > 8_388_608) throw Error('无效的分段范围')
  return {start: +match[1], end: +match[2]}
}

export function readSidx(bytes: ArrayBuffer, index: Span): Segment[] {
  const view = new DataView(bytes, index.start, index.end - index.start + 1)
  const size = view.getUint32(0), version = view.getUint8(8), scale = view.getUint32(16)
  if (view.getUint32(4) !== 0x73696478 || version > 1 || !scale || size > view.byteLength)
    throw Error('无法读取视频索引')
  const int = (pos: number) => version ? Number(view.getBigUint64(pos)) : view.getUint32(pos)
  let time = int(20)
  let offset = index.start + size + int(version ? 28 : 24)
  let pos = version ? 40 : 32
  const count = view.getUint16(pos - 2)
  if (!count || pos + count * 12 > size) throw Error('视频索引不完整')
  const segments: Segment[] = []
  for (let i = 0; i < count; ++i, pos += 12) {
    const length = view.getUint32(pos), duration = view.getUint32(pos + 4)
    if (length > 64 * 1024 * 1024 || !length || !duration || !Number.isSafeInteger(offset + length))
      throw Error('无效的视频分段')
    segments.push({start: offset, end: offset + length - 1, time: time / scale, duration: duration / scale})
    time += duration
    offset += length
  }
  return segments
}

export function findSegment(segments: {time: number}[], time: number) {
  let a = 0, b = segments.length
  while (b - a > 1) {
    const mid = (a + b) >> 1
    if (segments[mid].time <= time) a = mid
    else b = mid
  }
  return a
}

export function selectTrack(rows: Track[], quality: number, bandwidth: number) {
  return rows.find(row => row.id === quality) ??
    rows.find(row => row.bandwidth <= bandwidth) ?? rows.at(-1)!
}

const mime = (video: boolean, track: Track) => (video ? 'video' : 'audio') + '/mp4; codecs="' + track.codecs + '"'
const family = (track: Track) => track.codecs.split('.')[0]
const preference = (track: Track) => ['avc1', 'av01', 'hvc1', 'hev1'].indexOf(family(track))

function supported(rows: Track[], video: boolean) {
  if (!window.MediaSource) return []
  return rows.filter(row => row.urls.length && MediaSource.isTypeSupported(mime(video, row)))
    .sort((a, b) => b.bandwidth - a.bandwidth)
}

export function playable(rows: Track[], video: boolean) {
  const available = supported(rows, video)
  if (!video) return available
  // Keep AVC where supported to minimize decoder changes. A tier can be
  // present exclusively in AV1 or HEVC, or use a different supported profile.
  const best = new Map<number, Track>()
  for (const row of available) {
    const previous = best.get(row.id)
    if (!previous || preference(row) < preference(previous)) best.set(row.id, row)
  }
  return [...best.values()].sort((a,b) => b.id - a.id)
}

export function qualityChoices(data: Streams, playableRows: Track[], loggedIn: boolean): Choice[] {
  const catalog = new Map<number, Quality>()
  for (const item of [...(data.qualities ?? []), ...data.video]) {
    if (item.id > 0 && !catalog.has(item.id)) catalog.set(item.id, item)
  }
  if (data.mp4.length && data.quality && !catalog.has(data.quality))
    catalog.set(data.quality, {id:data.quality, label:data.label})
  return [...catalog.values()].sort((a,b) => b.id - a.id).map(item => {
    const {id, label, needVip, needLogin} = item
    const track = playableRows.find(row => row.id === id)
    if (track) return {id, label, width: track.width, height: track.height}
    if (data.mp4.length && id === data.quality) return {id, label}
    if (data.video.some(row => row.id === id)) return {id, label, access:'decoder'}
    if (needVip) return {id, label, access:'vip'}
    if (!loggedIn && (needLogin || (!data.mp4.length && id >= 64))) return {id, label, access:'login'}
    if (item.dashOnly) return {id, label, access:'dash'}
    if (data.mp4.length) return {id, label}
    return {id, label, access:'check'}
  })
}

async function chunk(row: Track, span: Span, signal: AbortSignal) {
  for (const url of [...row.urls]) {
    const connecting = new AbortController()
    const timeout = window.setTimeout(() => connecting.abort(), row.urls.length > 1 || span.start === 0 ? 3500 : 6500)
    try {
      const response = await fetch(url, {
        headers: {Range: 'bytes=' + span.start + '-' + span.end}, credentials: 'omit',
        signal: AbortSignal.any([signal, connecting.signal, AbortSignal.timeout(15000)]),
      })
      clearTimeout(timeout)
      if (response.status !== 206) { await response.body?.cancel(); continue }
      const bytes = await response.arrayBuffer()
      if (bytes.byteLength !== span.end - span.start + 1) continue
      // Stick to the working CDN, including for subsequent requests after a seek.
      if (row.urls[0] !== url) row.urls = [url, ...row.urls.filter(entry => entry !== url)]
      return bytes
    } catch { signal.throwIfAborted() } finally { clearTimeout(timeout) }
  }
  throw Error('视频线路暂不可用')
}

function updated(buffer: SourceBuffer, change: () => void) {
  return new Promise<void>((resolve, reject) => {
    buffer.onupdateend = () => resolve()
    buffer.onabort = buffer.onerror = () => reject(Error('视频解码失败'))
    change()
  })
}

async function initialize(row: Track, signal: AbortSignal) {
  const init = byteRange(row.init), index = byteRange(row.index)
  const bytes = await chunk(row, {start: 0, end: Math.max(init.end, index.end)}, signal)
  return {init: bytes.slice(init.start, init.end + 1), segments: readSidx(bytes, index)}
}

// Find a future random access point, preferring a shared frame boundary.
// A track may have been encoded with a different keyframe interval.
export function switchPoint(current: {time: number}[], target: {time: number}[], after: number, bufferedTo: number) {
  let first = -1
  for (let i = findSegment(target, after); i < target.length; i++) {
    const {time} = target[i]
    if (time < after) continue
    if (time > bufferedTo + .04) break
    if (first < 0) first = i
    const at = current[findSegment(current, time + .006)].time
    if (Math.abs(at - time) <= .006) return i
    if (time - target[first].time > 5) break
  }
  return first
}

function bufferedEnd(buffer: SourceBuffer, time: number) {
  const ranges = buffer.buffered
  for (let i = 0; i < ranges.length; i++)
    if (ranges.start(i) <= time + .04 && ranges.end(i) > time) return ranges.end(i)
  return time
}

export function attachDash(video: HTMLVideoElement, data: Streams, quality: number, start: number,
  onQuality: (quality: Track) => void, onFailure: () => void, onRejected: (previous: number, attempted: number) => void, maxAhead = 55,
  storage?: {scope:string; progress:(percent:number) => void; failure:() => void}) {
  const controller = new AbortController()
  const {signal} = controller
  const disk = storage && rangeStore(storage.scope, chunk, storage.failure)
  const readRange = disk?.read ?? chunk
  const progress = [0, data.audio.length ? 0 : 100]
  const media = new MediaSource()
  const url = URL.createObjectURL(media)
  const rows = playable(data.video, true)
  const variants = supported(data.video, true).sort((a,b) => preference(a) - preference(b))
  function codecsFor(preferred: Track) {
    return [preferred, ...variants.filter(r => r.id === preferred.id && r.codecs !== preferred.codecs)]
  }
  function preferWorkingTrack(row: Track) {
    const index = rows.findIndex(item => item.id === row.id)
    if (index >= 0) rows[index] = row
  }
  const sounds = playable(data.audio, false)
  const audio = sounds[0]
  const first = selectTrack(rows, quality, 4_500_000)
  const cache = new Map<Track, Awaited<ReturnType<typeof initialize>>>()
  async function get(row: Track, readSignal = signal) {
    const cached = cache.get(row)
    if (cached) return cached
    const source = await initialize(row, readSignal)
    cache.set(row, source)
    return source
  }

  let requested: number | undefined
  let interrupt: (() => void) | undefined
  // A quality selected now can be several seconds ahead of what is on screen.
  const schedule: {time: number; row: Track}[] = []
  let displayed: Track | undefined
  function report() {
    let i = schedule.length - 1
    while (i >= 0 && schedule[i].time > video.currentTime + .01) i--
    const row = schedule[i]?.row
    if (row && row !== displayed) { displayed = row; onQuality(row) }
  }
  function mark(time: number, row: Track) {
    while (schedule.length && schedule.at(-1)!.time >= time) schedule.pop()
    if (schedule.at(-1)?.row !== row) schedule.push({time, row})
    report()
  }
  video.addEventListener('timeupdate', report, {signal})

  // Each source buffer has one producer. A seek interrupts network reads, never an append.
  const pumps: (() => void)[] = []
  const ended = new Set<SourceBuffer>()
  function createBuffer(initial: Track, picture: boolean) {
    const buffer = media.addSourceBuffer(mime(picture, initial))
    let row = initial
    function setDecoder(next: Track) {
      if (family(next) !== family(row)) buffer.changeType(mime(picture, next))
    }
    let ready = false, busy = false, seek = true, next = 0
    let transfer: AbortController | undefined
    let speed = 0, sinceSwitch = 0, rerun = false
    // MSE keeps a short runway. A separate sequential reader can fill the
    // disk cache to the end without expanding SourceBuffers or retaining bytes.
    let prefetch: AbortController | undefined
    let generation = 0
    let prefetched = -1
    function cancelAhead() {
      generation++
      prefetch?.abort()
      prefetch = undefined
      prefetched = -1
      progress[picture ? 0 : 1] = 0
      storage?.progress(0)
    }
    async function fillDisk(track: Track, segments: Segment[], from:number) {
      if (!disk || !storage || prefetch || !continuous() || prefetched >= segments.length) return
      const version = generation
      const job = prefetch = new AbortController()
      const stop = AbortSignal.any([job.signal, signal])
      try {
        if (!await disk.writable()) return
        for (let i = Math.max(from, prefetched); i < segments.length; i++) {
          if (stop.aborted || !continuous() || !await disk.writable()) return
          // Rejoin on the next pump if playback needs the network.
          if (segments[Math.min(next, segments.length - 1)].time < video.currentTime + 6 && next < segments.length) break
          await readRange(track, segments[i], stop)
          if (stop.aborted) return
          prefetched = i + 1
          progress[picture ? 0 : 1] = Math.floor(prefetched / segments.length * 100)
          storage.progress(Math.min(...progress))
        }
      } catch { /* A later pump retries when the network recovers. */ }
      finally { if (generation === version) prefetch = undefined }
    }
    if (disk) {
      function mode(e: Event) {
        const key = (e as StorageEvent).key
        if (e.type === 'storage' && key !== 'cacheUntilEnd' && key !== 'clearVideoCache') return
        cancelAhead()
        if (key === 'clearVideoCache' || e.type === 'cacheclear') disk?.disable()
        storage?.progress(0)
        pump()
      }
      for (const event of ['cachemode','cacheclear','storage']) window.addEventListener(event, mode, {signal})
    }
    if (picture) interrupt = () => {
      cancelAhead()
      ended.delete(buffer)
      if (busy) rerun = true
      transfer?.abort()
      pump()
    }
    video.addEventListener('seeking', () => {
      seek = true
      cancelAhead()
      if (busy) rerun = true
      if (picture && quality && requested === undefined) requested = quality
      ended.delete(buffer)
      transfer?.abort()
      pump()
    }, {signal})
    async function fill() {
      // A single invalid CDN link for an AAC track shouldn't force the entire
      // video to change format. Try alternative tracks before the MP4 fallback.
      let source
      // Try another encoding of the same tier before reducing resolution.
      const candidates = ready ? [row] : !picture ? sounds : quality ? codecsFor(row) :
        [initial, ...rows.filter(other => other.id < initial.id)].flatMap(codecsFor)
      for (const candidate of candidates) {
        try {
          const index = await get(candidate)
          setDecoder(candidate)
          source = index
          row = candidate
          break
        } catch { signal.throwIfAborted() }
      }
      if (!source) throw Error('无法获取播放索引')
      signal.throwIfAborted()
      if (!ready) {
        const header = source.init
        await updated(buffer, () => buffer.appendBuffer(header))
        ready = true
        if (picture) {
          preferWorkingTrack(row)
          mark(0, row)
        }
      }
      while (!signal.aborted) {
        const time = video.currentTime || (!video.readyState && !video.seeking ? start : 0)
        if (seek) {
          seek = false
          // Jump to the containing random access point, or the end of a buffered interval.
          const target = bufferedEnd(buffer, time)
          next = findSegment(source.segments, target + (target > time ? 0.04 : 0))
          if (target > time && source.segments[next].time + .08 < target) next++
        }
        if (picture && requested !== undefined) {
          const id = requested
          let choice = id ? rows.find(r => r.id === id) :
            speed ? selectTrack(rows, 0, speed * .65 / video.playbackRate) : row
          if (!choice) { requested = undefined; onRejected(quality, id); continue }
          const end = bufferedEnd(buffer, time)
          const limit = end > time ? end : source.segments[next]?.time ?? time
          const lead = video.paused ? .08 : Math.max(.45, .65 * video.playbackRate)
          // Already displaying this representation with no different footage queued.
          const stable = displayed === row && schedule.at(-1)!.time <= time
          if (choice === row && (stable || end === time)) {
            quality = id
            requested = undefined
            continue
          }
          // Do not let a new rendition's network request starve an almost empty buffer.
          if (limit - time >= Math.min(4, 2 * video.playbackRate) || next >= source.segments.length) {
            transfer = new AbortController()
            // Bound the extra network work by the remaining playback runway.
            // Leave enough time to continue the old rendition on a slow connection.
            const budget = Math.max(500, (limit - time) / video.playbackRate * 1000 - 1400)
            const deadline = AbortSignal.timeout(video.paused ? 12000 : Math.min(12000, Math.floor(budget)))
            const read = AbortSignal.any([signal, transfer.signal, deadline])
            let prepared
            for (const candidate of codecsFor(choice)) {
              try {
                const alt = await get(candidate, read)
                read.throwIfAborted()
                const index = switchPoint(source.segments, alt.segments, video.currentTime + lead, limit)
                const bytes = index < 0 ? undefined : await readRange(candidate, alt.segments[index], read)
                read.throwIfAborted()
                prepared = {alt, index, bytes}
                choice = candidate
                break
              } catch { if (read.aborted) break }
            }
            if (!prepared) {
              if (!signal.aborted && !transfer.signal.aborted) { requested = undefined; onRejected(quality, id) }
              continue
            }
            const {alt, index, bytes} = prepared
            if (index < 0 && next >= source.segments.length) {
              // No future keyframe left in this video. Keep the choice for replay.
              quality = id
              requested = undefined
              continue
            }
            if (bytes && index >= 0) {
              const anchor = alt.segments[index].time
              // If the playhead caught up during download, try the next keyframe.
              if (video.currentTime + (video.paused ? .01 : .25 * video.playbackRate) >= anchor) continue
              requested = undefined
              // Try the codec change before touching already buffered frames.
              try { setDecoder(choice) }
              catch { onRejected(quality, id); continue }
              // Nothing is evicted until the replacement is ready. Keep the current GOP
              // and the full audio buffer. This producer owns all video buffer mutations.
              const ranges = buffer.buffered
              if (ranges.length && ranges.end(ranges.length - 1) > anchor)
                await updated(buffer, () => buffer.remove(anchor, Infinity))
              signal.throwIfAborted()
              await updated(buffer, () => buffer.appendBuffer(alt.init))
              await updated(buffer, () => buffer.appendBuffer(bytes))
              source = alt
              row = choice
              preferWorkingTrack(row)
              quality = id
              next = index + 1
              sinceSwitch = 0
              mark(anchor, row)
              continue
            }
          }
        }
        if (next >= source.segments.length) {
          if (storage && continuous()) {
            progress[picture ? 0 : 1] = 100
            storage.progress(Math.min(...progress))
          }
          ended.add(buffer)
          if (ended.size === pumps.length && media.readyState === 'open') media.endOfStream()
          return
        }
        const ahead = source.segments[next].time - time
        if (ahead > Math.min(maxAhead, 28 * Math.max(1, video.playbackRate))) {
          void fillDisk(row, source.segments, next)
          break
        }
        if (time > 36 && buffer.buffered.length && buffer.buffered.start(0) < time - 36) {
          await updated(buffer, () => buffer.remove(0, time - 18))
          continue
        }
        if (picture && requested === undefined && !quality && sinceSwitch >= 3 && speed) {
          // Keep a steady codec during automatic adaptation. Manual choices
          // can also change the decoder via SourceBuffer.changeType.
          const choice = selectTrack(rows.filter(r => family(r) === family(row)), 0, speed * 0.65 / video.playbackRate)
          if (choice && choice !== row
            && (choice.bandwidth < row.bandwidth || ahead > 8)) {
            const alt = await get(choice).catch(() => null)
            const anchor = source.segments[next].time
            const index = alt && findSegment(alt.segments, anchor + 0.005)
            if (!seek && requested === undefined && alt && index != null && Math.abs(alt.segments[index].time - anchor) < .006) {
              await updated(buffer, () => buffer.appendBuffer(alt.init))
              source = alt
              cancelAhead()
              row = choice
              next = index
              mark(anchor, row)
            }
            sinceSwitch = 0
            continue
          }
        }
        const t = performance.now()
        transfer = new AbortController()
        const bytes = await readRange(row, source.segments[next], AbortSignal.any([signal, transfer.signal]))
          .catch(error => { if (!seek && !transfer?.signal.aborted) throw error })
        if (seek || !bytes || transfer.signal.aborted) continue
        const bps = bytes.byteLength * 8000 / Math.max(1, performance.now() - t)
        speed = speed ? speed * .55 + bps * .45 : bps
        await updated(buffer, () => buffer.appendBuffer(bytes))
        next++
        sinceSwitch++
      }
    }
    function pump() {
      if (busy || signal.aborted || ended.has(buffer)) return
      busy = true
      rerun = false
      void fill().catch(() => { if (!signal.aborted) onFailure() }).finally(() => {
        busy = false
        if ((seek || rerun) && ready && !signal.aborted) pump()
      })
    }
    pumps.push(pump)
  }
  media.addEventListener('sourceopen', () => {
    try {
      if (!first || (data.audio.length && !audio)) throw Error()
      media.duration = data.duration
      createBuffer(first, true)
      if (audio) createBuffer(audio, false)
      const pump = () => pumps.forEach(fn => fn())
      video.addEventListener('timeupdate', pump, {signal})
      video.addEventListener('ratechange', pump, {signal})
      pump()
    } catch { onFailure() }
  }, {once: true, signal})
  video.src = url
  return {
    select(id: number, refreshed?: Track) {
      if (signal.aborted || (requested ?? quality) === id) return
      const i = rows.findIndex(r => r.id === id)
      if (refreshed && refreshed.id === id) {
        if (i >= 0) {
          cache.delete(rows[i])
          rows[i] = refreshed
        } else {
          rows.push(refreshed)
          rows.sort((a,b) => b.id - a.id)
        }
      }
      requested = id
      interrupt?.()
    },
    dispose() {
      controller.abort()
      URL.revokeObjectURL(url)
    },
  }
}
