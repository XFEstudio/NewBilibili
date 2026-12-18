import { Leveler } from './leveler'

declare const sampleRate: number
declare abstract class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, processor: typeof VolumeProcessor): void

class VolumeProcessor extends AudioWorkletProcessor {
  private active = true
  private leveler = new Leveler(sampleRate)
  constructor() {
    super()
    this.port.onmessage = ({data}) => {
      if (!data) this.active = false
      else this.leveler.configure(data.volume, data.enabled)
    }
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    this.leveler.process(inputs[0], outputs[0])
    return this.active
  }
}

registerProcessor('volume-leveler', VolumeProcessor)
