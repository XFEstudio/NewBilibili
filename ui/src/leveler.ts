// Stereo-linked automatic gain. Measure the program before the user's volume
// control, not the speaker output. All timing uses audio frames, even in the tray.
export class Leveler {
  private readonly window: number
  private readonly smooth: number
  private energy = 0
  private frames = 0
  private target = 1
  private gain = 1
  private measured = false
  private volume = 1
  private enabled = true
  private settle = 0

  constructor(rate: number) {
    this.window = Math.round(rate * .05)
    this.smooth = 1 - Math.exp(-1 / (rate * .012))
  }

  configure(volume: number, enabled: boolean) {
    // Chromium scales the media samples upstream. Discard the transition so
    // dragging the slider cannot be mistaken for a jump in program loudness.
    if (volume !== this.volume) this.settle = this.window
    this.volume = volume
    this.enabled = enabled
    this.energy = this.frames = 0
    if (!enabled) {
      this.target = 1
      this.measured = false
    }
  }

  private measure() {
    const rms = Math.sqrt(this.energy / this.frames) / this.volume
    this.energy = this.frames = 0
    // Silence and quiet gaps should not pull up the background noise.
    if (rms < .006) return
    const desired = Math.min(5, Math.max(.14, .13 / rms))
    // Fast attenuation, slow recovery, and no full-gain boost on the first
    // quiet syllable after a pause. Track changes in the logarithmic domain.
    const weight = desired < this.target ? .65 : this.measured ? .045 : .4
    this.target *= (desired / this.target) ** weight
    this.measured = true
  }

  process(input: Float32Array[], output: Float32Array[]) {
    if (!input.length || !output.length || this.volume <= 0) {
      for (const channel of output) channel.fill(0)
      return
    }
    const channels = Math.min(input.length, output.length)
    const limit = .82 * this.volume
    for (let i = 0; i < output[0].length; i++) {
      this.gain += (this.target - this.gain) * this.smooth
      let power = 0
      for (let c = 0; c < channels; c++) {
        const sample = input[c][i]
        power += sample * sample
        let value = sample * this.gain
        // Soft knee on isolated peaks while the slower gain catches up.
        if (this.enabled && Math.abs(value) > limit) {
          const headroom = this.volume - limit
          value = Math.sign(value) * (limit + headroom * Math.tanh((Math.abs(value) - limit) / headroom))
        }
        output[c][i] = value
      }
      if (!this.enabled) continue
      if (this.settle > 0) { this.settle--; continue }
      this.energy += power / channels
      if (++this.frames >= this.window) this.measure()
    }
    // WebAudio may deliver a mono stream to the stereo output.
    for (let c = channels; c < output.length; c++) output[c].set(output[0])
  }
}
