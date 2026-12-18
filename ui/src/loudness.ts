import processorUrl from './levelProcessor.ts?worker&url'

const key = 'global-loudness'
export function levelingEnabled() {
  try { return localStorage.getItem(key) !== 'false' }
  catch { return true }
}
export function setLeveling(on: boolean) {
  localStorage.setItem(key, String(on))
  window.dispatchEvent(new Event(key))
}

let context: AudioContext | undefined
let loaded: Promise<void> | undefined
const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>()

// A media element can only be associated with one source for its lifetime.
// MP4 quality swaps reuse both elements. Never route audio through a suspended
// context or an unloaded processor, so unsupported players keep native audio.
export function attachLeveler(video: HTMLMediaElement) {
  if (typeof AudioContext === 'undefined' || typeof AudioWorkletNode === 'undefined') return
  let disposed = false
  let processor: AudioWorkletNode | undefined
  let source = sources.get(video)
  function update() {
    processor?.port.postMessage({volume: video.muted ? 0 : video.volume, enabled: levelingEnabled()})
  }
  function bypass() {
    processor?.disconnect()
    processor?.port.postMessage(null)
    processor?.port.close()
    processor = undefined
    if (source) {
      source.disconnect()
      source.connect(source.context.destination)
    }
    video.dataset.leveling = 'bypass'
  }
  async function connect() {
    const audio = context ??= new AudioContext()
    if (audio.state !== 'running') await audio.resume()
    if (disposed || audio.state !== 'running') return
    loaded ??= audio.audioWorklet.addModule(processorUrl)
    await loaded
    if (disposed) return
    processor = new AudioWorkletNode(audio, 'volume-leveler', {outputChannelCount: [2], channelCount: 2,
      channelCountMode: 'explicit'})
    processor.onprocessorerror = () => { if (!disposed) bypass() }
    update()
    processor.connect(audio.destination)
    source ??= audio.createMediaElementSource(video)
    sources.set(video, source)
    source.disconnect()
    source.connect(processor)
    video.dataset.leveling = 'connected'
  }
  function change(event: StorageEvent) { if (event.key === key || event.key === null) update() }
  video.addEventListener('volumechange', update)
  window.addEventListener('storage', change)
  window.addEventListener(key, update)
  void connect().catch(() => { if (!disposed) bypass() })
  return () => {
    disposed = true
    video.removeEventListener('volumechange', update)
    window.removeEventListener('storage', change)
    window.removeEventListener(key, update)
    bypass()
  }
}
