// Bilibili's on-demand DASH files are indexed by a single ISO BMFF sidx box.
// Use the browser decoder and a single media clock for both tracks.
export type Track = {
  id: number; label: string; urls: string[]; codecs: string; width: number; height: number
  bandwidth: number; init: string; index: string
}
export type Quality = {id: number; label: string}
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
export function playable(rows: Track[], video: boolean) {
  if (!window.MediaSource) return []
  return rows.filter(row => row.urls.length && MediaSource.isTypeSupported(mime(video, row)))
    .sort((a, b) => b.bandwidth - a.bandwidth)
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

export function attachDash(video: HTMLVideoElement, data: Streams, quality: number, start: number,
  onQuality: (quality: Track) => void, onFailure: () => void) {
  const controller = new AbortController()
  const {signal} = controller
  const media = new MediaSource()
  const url = URL.createObjectURL(media)
  const rows = playable(data.video, true)
  const sounds = playable(data.audio, false)
  const audio = sounds[0]
  const first = selectTrack(rows, quality, 4_500_000)
  const cache = new Map<Track, ReturnType<typeof initialize>>()
  function get(row: Track) {
    if (!cache.has(row)) cache.set(row, initialize(row, signal))
    return cache.get(row)!
  }

  // Each source buffer has one producer. A seek interrupts network reads, never an append.
  const pumps: (() => void)[] = []
  const ended = new Set<SourceBuffer>()
  function createBuffer(initial: Track, picture: boolean) {
    const buffer = media.addSourceBuffer(mime(picture, initial))
    let row = initial
    let ready = false, busy = false, seek = true, next = 0
    let transfer: AbortController | undefined
    let speed = 0, sinceSwitch = 0
    video.addEventListener('seeking', () => {
      seek = true
      ended.delete(buffer)
      transfer?.abort()
      pump()
    }, {signal})
    async function fill() {
      // A single invalid CDN link for an AAC track shouldn't force the entire
      // video to change format. Try alternative tracks before the MP4 fallback.
      let source
      for (const candidate of ready || (picture && quality) ? [row] : picture ?
        [initial, ...rows.filter(other => other !== initial && other.bandwidth <= initial.bandwidth)] : sounds) {
        try {
          source = await get(candidate)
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
        if (picture) onQuality(row)
      }
      while (!signal.aborted) {
        const time = video.currentTime || (!video.readyState && !video.seeking ? start : 0)
        if (seek) {
          seek = false
          // Jump to the containing random access point, or the end of a buffered interval.
          let target = time
          const buf = buffer.buffered
          for (let i = 0; i < buf.length; i++)
            if (buf.start(i) <= time && buf.end(i) > time) target = buf.end(i)
          next = findSegment(source.segments, target + (target > time ? 0.04 : 0))
          if (target > time && source.segments[next].time + .08 < target) next++
        }
        if (next >= source.segments.length) {
          ended.add(buffer)
          if (ended.size === pumps.length && media.readyState === 'open') media.endOfStream()
          return
        }
        const ahead = source.segments[next].time - time
        if (ahead > Math.min(55, 28 * Math.max(1, video.playbackRate))) break
        if (time > 36 && buffer.buffered.length && buffer.buffered.start(0) < time - 36) {
          await updated(buffer, () => buffer.remove(0, time - 18))
          continue
        }
        if (picture && !quality && sinceSwitch >= 3 && speed) {
          const choice = selectTrack(rows, 0, speed * 0.65 / video.playbackRate)
          // Only switch aligned AVC representations at segment boundaries.
          if (choice !== row && row.codecs.startsWith('avc') && choice.codecs.startsWith('avc')
            && (choice.bandwidth < row.bandwidth || ahead > 8)) {
            const alt = await get(choice).catch(() => null)
            const anchor = source.segments[next].time
            const index = alt && findSegment(alt.segments, anchor + 0.005)
            if (!seek && alt && index != null && Math.abs(alt.segments[index].time - anchor) < .006) {
              await updated(buffer, () => buffer.appendBuffer(alt.init))
              source = alt
              row = choice
              next = index
              onQuality(row)
            }
            sinceSwitch = 0
            continue
          }
        }
        const t = performance.now()
        transfer = new AbortController()
        const bytes = await chunk(row, source.segments[next], AbortSignal.any([signal, transfer.signal]))
          .catch(error => { if (!seek) throw error })
        if (seek || !bytes) continue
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
      void fill().catch(() => { if (!signal.aborted) onFailure() }).finally(() => {
        busy = false
        if (seek && ready && !signal.aborted) pump()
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
  return () => {
    controller.abort()
    URL.revokeObjectURL(url)
  }
}
