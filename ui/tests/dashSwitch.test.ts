import {afterEach, expect, it, vi} from 'vitest'
import {attachDash, playable, qualityChoices, switchPoint, type Track} from '../src/dash'

const track = (id: number): Track => ({
  id, label: String(id), urls:['https://example.invalid/' + id],
  width:id, height:id, bandwidth:id * 100, codecs:id === 1 ? 'mp4a.40.2' : 'avc1.640033',
  init:'0-3', index:'4-179',
})

// Each media sample carries its track ID and 5-second segment number.
function response(id: number, offset: number) {
  const bytes = new ArrayBuffer(offset ? 4 : 180)
  const data = new DataView(bytes)
  data.setUint8(0, id)
  if (offset) data.setUint8(1, (offset - 180) / 4 + 1)
  else {
    data.setUint32(4,176)
    data.setUint32(8,0x73696478)
    data.setUint32(20,1000)
    data.setUint16(34,12)
    for(let i = 0; i < 12; i++) {
      data.setUint32(36 + i * 12,4)
      data.setUint32(40 + i * 12,5000)
    }
  }
  return {status:206, arrayBuffer:async () => bytes}
}

class BufferStub {
  end = 0
  onupdateend = () => {}
  log: string[] = []
  changeType(mime: string) { this.log.push(mime) }
  get buffered() { return {length:this.end ? 1 : 0, start:() => 0, end:() => this.end} }
  appendBuffer(bytes: ArrayBuffer) {
    const [id, sample] = new Uint8Array(bytes)
    if (sample) this.end = sample * 5
    this.log.push(id + '/' + sample)
    queueMicrotask(this.onupdateend)
  }
  remove(from: number) {
    this.end = from
    this.log.push('remove/' + from)
    queueMicrotask(this.onupdateend)
  }
}

async function fixture(variants: Track[] = [], progress?: (n:number) => void) {
  const video = Object.assign(new EventTarget(), {src:'', currentTime:1.8, paused:false, playbackRate:1.25,readyState:4})
  const picture = new BufferStub(), audio = new BufferStub()
  class Source extends EventTarget {
    static isTypeSupported() { return true }
    readyState = 'open'
    addSourceBuffer(mime: string) { return mime.startsWith('video') ? picture : audio }
    endOfStream() { this.readyState = 'ended' }
  }
  const media = new Source()
  vi.stubGlobal('window', progress ? Object.assign(new EventTarget(), {setTimeout}) : globalThis)
  vi.stubGlobal('MediaSource', class extends Source { constructor() { super(); return media } })
  if (progress) Object.assign(window, {MediaSource})
  vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:fixed')
  const revoke = vi.spyOn(URL,'revokeObjectURL').mockImplementation(() => {})
  const read = vi.fn(async (id: number, start: number, signal: AbortSignal) => {
    signal.throwIfAborted()
    return response(id,start)
  })
  vi.stubGlobal('fetch',(url:string, opts:RequestInit & {headers:Record<string,string>}) =>
    read(Number(url.split('/').pop()),Number(opts.headers.Range.slice(6).split('-')[0]),opts.signal!))
  const failed = vi.fn(), changed = vi.fn(), rejected = vi.fn()
  const controller = attachDash(video as unknown as HTMLVideoElement,
    {duration:60, video:[track(64),track(32),track(16),...variants], audio:[track(1)], mp4:[], quality:64, label:'64', qualities:[]},
    64, 0, changed, failed, rejected, 55, progress ? {scope:'guest-1', progress, failure:failed} : undefined)
  media.dispatchEvent(new Event('sourceopen'))
  await vi.waitFor(() => expect(audio.end).toBe(40), {interval:5})
  const tick = (time: number) => {
    video.currentTime = time
    video.dispatchEvent(new Event('timeupdate'))
  }
  return {media, video, picture, audio, controller, read, failed, changed, rejected, revoke, tick}
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('switches the video buffer at the next keyframe without touching audio or the playback clock', async () => {
  const {controller,picture,audio,video,failed,changed,revoke,tick} = await fixture()
  const before = audio.log.slice()
  controller.select(32)
  await vi.waitFor(() => expect(picture.log).toContain('32/2'), {interval:5})
  const cut = picture.log.indexOf('remove/5')
  expect(cut).toBeGreaterThan(0)
  expect(picture.log.slice(cut,cut+3)).toEqual(['remove/5','32/0','32/2'])
  expect(audio.log).toEqual(before)
  expect(video).toMatchObject({src:'blob:fixed',currentTime:1.8,playbackRate:1.25,paused:false})
  expect(revoke).not.toHaveBeenCalled()
  expect(changed).toHaveBeenCalledTimes(1)
  tick(5.1)
  expect(changed).toHaveBeenLastCalledWith(track(32))
  expect(failed).not.toHaveBeenCalled()
  controller.dispose()
  expect(revoke).toHaveBeenCalledTimes(1)
})
it('keeps existing frames on failed prefetch and allows retry while paused', async () => {
  const {controller,picture,video,read,rejected,failed} = await fixture()
  video.paused = true
  read.mockImplementationOnce(async (id, offset) => response(id, offset)).mockRejectedValueOnce(Error('offline'))
  const before = picture.log.slice()
  controller.select(32)
  await vi.waitFor(() => expect(rejected).toHaveBeenCalledWith(64,32), {interval:5})
  expect(failed).not.toHaveBeenCalled()
  expect(picture.log).toEqual(before)
  controller.select(32, track(32))
  await vi.waitFor(() => expect(picture.log).toContain('32/2'), {interval:5})
  expect(read.mock.calls.filter(([id,offset]) => id === 32 && !offset)).toHaveLength(2)
  expect(video.paused).toBe(true)
  expect(video.currentTime).toBe(1.8)
  controller.dispose()
})
it('cancels obsolete work when a different quality is selected', async () => {
  const {controller,read,picture,rejected,failed} = await fixture()
  let aborted = false
  read.mockImplementationOnce((_id,_start,signal) => new Promise((_resolve,reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(signal.reason) })
  }))
  controller.select(32)
  await vi.waitFor(() => expect(read).toHaveBeenLastCalledWith(32,0,expect.anything()), {interval:5})
  controller.select(16)
  await vi.waitFor(() => expect(picture.log).toContain('16/2'), {interval:5})
  expect(aborted).toBe(true)
  expect(picture.log.some(cmd => cmd.startsWith('32/'))).toBe(false)
  expect(failed).not.toHaveBeenCalled()
  expect(rejected).not.toHaveBeenCalled()
  controller.dispose()
})
it('can replace a prebuffered tail after the media source reached end-of-stream', async () => {
  const {controller,video,picture,media,tick} = await fixture()
  tick(31)
  await vi.waitFor(() => expect(media.readyState).toBe('ended'), {interval:5})
  controller.select(16)
  await vi.waitFor(() => expect(picture.log).toContain('16/8'), {interval:5})
  expect(picture.log).toContain('remove/35')
  expect(video.currentTime).toBe(31)
  controller.dispose()
})
it('keeps the full catalog, but only selects returned, decodable representations', () => {
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('MediaSource', {isTypeSupported: (mime: string) => !mime.includes('hvc1')})
  const av1 = {...track(80), codecs:'av01.0.08M.08'}
  const hevc = {...track(116), codecs:'hvc1.1.6.L150.90'}
  const video = [track(32), hevc, av1, {...track(32), codecs:av1.codecs}, track(16)]
  const rows = playable(video, true)
  expect(rows).toEqual([av1, track(32), track(16)])
  const data = {duration:60, video, audio:[track(1)], mp4:[], quality:32, label:'32',
    qualities:[120,116,80,64,32,16].map(id => ({id,label:String(id),needVip:id >= 116}))}
  expect(qualityChoices(data, rows, false).map(row => [row.id, row.access])).toEqual([
    [120,'vip'],[116,'decoder'],[80,undefined],[64,'login'],[32,undefined],[16,undefined],
  ])
  expect(qualityChoices(data, rows, true)[3].access).toBe('check')
  expect(qualityChoices(data, [...rows,track(120)], true)[0].access).toBeUndefined()
})
it('can add a newly authorized AV1 rendition without resetting the timeline or the audio', async () => {
  const {controller,picture,audio,video,failed,tick,changed} = await fixture()
  const quality = {...track(80), codecs:'av01.0.08M.08'}
  const before = audio.log.slice()
  controller.select(80, quality)
  await vi.waitFor(() => expect(picture.log).toContain('80/2'), {interval:5})
  expect(picture.log).toContain('video/mp4; codecs="av01.0.08M.08"')
  expect(video.currentTime).toBe(1.8)
  tick(5.1)
  expect(changed).toHaveBeenLastCalledWith(quality)
  expect(audio.log).toEqual(before)
  expect(failed).not.toHaveBeenCalled()
  controller.dispose()
})
it('prefers an alternate encoding of the same tier if its primary CDN is down', async () => {
  const av1 = {...track(32), codecs:'av01.0.08M.08', urls:['https://example.invalid/31']}
  const {controller,picture,failed,rejected,read,changed,tick} = await fixture([av1])
  read.mockRejectedValueOnce(Error('unavailable AVC origin'))
  controller.select(32)
  await vi.waitFor(() => expect(picture.log).toContain('31/2'), {interval:5})
  tick(5.1)
  expect(changed).toHaveBeenLastCalledWith(av1)
  expect(failed).not.toHaveBeenCalled()
  expect(rejected).not.toHaveBeenCalled()
  controller.dispose()
})
it('rejects an unavailable codec switch before evicting any buffered frames', async () => {
  const {controller,picture,rejected,failed} = await fixture()
  const before = picture.log.slice()
  picture.changeType = () => { throw Error('unsupported') }
  controller.select(120, {...track(120), codecs:'hvc1.1.6.L150.90'})
  await vi.waitFor(() => expect(rejected).toHaveBeenCalledWith(64,120), {interval:5})
  expect(picture.log).toEqual(before)
  expect(failed).not.toHaveBeenCalled()
  controller.dispose()
})
it('prefers a common boundary and never chooses past the existing buffer', () => {
  const rows = [0,5,10,15].map(time=>({time}))
  const other = [0,4.9,10.002,15].map(time=>({time}))
  expect(switchPoint(rows, other, 2, 14)).toBe(2)
  expect(switchPoint(rows, other, 2, 7)).toBe(1)
  expect(switchPoint(rows, other, 10.5, 14)).toBe(-1)
})

it('can fill the whole disk cache while keeping a short MSE buffer and reuses it on seek', async () => {
  const data = new Map<string, Response>()
  vi.stubGlobal('location', {origin:'https://app.newbilibili.local'})
  vi.stubGlobal('localStorage', {getItem: () => 'true'})
  vi.stubGlobal('caches', {keys:async () => [], open: async () => ({
    match: (key:string) => data.get(key)?.clone(),
    put: (key:string, bytes:Response) => data.set(key,bytes),
  })})
  const progress = vi.fn()
  const {controller,video,picture,audio,read,failed} = await fixture([], progress)
  await vi.waitFor(() => expect(progress).toHaveBeenCalledWith(100))
  expect(data.size).toBe(24)
  expect(picture.end).toBe(40)
  expect(audio.end).toBe(40)
  const count = read.mock.calls.length
  video.currentTime = 50
  video.dispatchEvent(new Event('seeking'))
  await vi.waitFor(() => expect(picture.end).toBe(60))
  expect(read).toHaveBeenCalledTimes(count)
  expect(failed).not.toHaveBeenCalled()
  controller.dispose()
})
