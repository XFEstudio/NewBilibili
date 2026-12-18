import { expect, it } from 'vitest'
import { Leveler } from '../src/leveler'
import { levelingEnabled } from '../src/loudness'
import { percent } from '../src/Volume'

function tone(leveler: Leveler, peak: number, volume = 1, enabled = true, duration = 3) {
  const signal = Float32Array.from({length: 48000 * duration}, (_, i) =>
    peak * volume * Math.sin(i * 2 * Math.PI / 100))
  const result = new Float32Array(signal.length)
  leveler.configure(volume, enabled)
  for (let i = 0; i < signal.length; i += 128)
    leveler.process([signal.subarray(i, i + 128)], [result.subarray(i, i + 128)])
  const tail = result.slice(-4800)
  return Math.sqrt(tail.reduce((sum, sample) => sum + sample * sample, 0) / tail.length)
}

it('enables leveling by default and clamps fractional slider values', () => {
  expect(levelingEnabled()).toBe(true)
  expect([-.1, 29.9, 37, 150].map(percent)).toEqual([0, 30, 37, 100])
})

it('narrows the difference between quiet and loud programs without overriding volume', () => {
  const quiet = tone(new Leveler(48000), .045)
  const loud = tone(new Leveler(48000), .85)
  expect(quiet).toBeCloseTo(loud, 1)
  expect(loud).toBeCloseTo(.13, 2)
  const leveler = new Leveler(48000)
  expect(tone(leveler, .85, .37)).toBeCloseTo(loud * .37, 3)
  expect(tone(leveler, .85, .09)).toBeCloseTo(loud * .09, 3)
  expect(tone(leveler, .85, 0)).toBe(0)
  expect(tone(leveler, .85, 1, false)).toBeCloseTo(.85 / Math.SQRT2, 4)
})

it('gates silence and background noise, and catches stereo peaks after a quiet passage', () => {
  const leveler = new Leveler(48000)
  expect(tone(leveler, 0)).toBe(0)
  expect(tone(leveler, .001)).toBeCloseTo(.001 / Math.SQRT2, 6)
  tone(leveler, .04)
  const output = [new Float32Array(3), new Float32Array(3)]
  leveler.process([Float32Array.of(1, -1, .02), Float32Array.of(-1, 1, .01)], output)
  expect(output[0][0]).toBeLessThanOrEqual(1)
  expect(output[0][1]).toBeGreaterThanOrEqual(-1)
  expect(output[0][0]).toBe(-output[1][0])
  expect(output[0][2]).toBeCloseTo(output[1][2] * 2, 5)
  leveler.process([], output)
  expect(output.flatMap(c => Array.from(c))).toEqual([0,0,0,0,0,0])
})
