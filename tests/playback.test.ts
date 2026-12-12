import { afterEach, expect, it, vi } from 'vitest'
import { createInitialState } from '../src/app/session'
import { playProgression, setPlaybackLoop, stopPlayback } from '../src/lib/audio/playback'

const clock = vi.hoisted(() => ({
  bpm: { value: 0 },
  loop: false,
  loopStart: 0,
  loopEnd: 0,
  start: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
  schedule: vi.fn<(callback: (time: number) => void, at: number) => void>(),
  scheduleOnce: vi.fn<(callback: (time: number) => void, at: number) => void>(),
}))

vi.mock('../src/lib/audio/tone-runtime', () => {
  class Node {
    frequency = { value: 0 }
    wet = { value: 0 }
    volume = { value: 0 }
    connect() { return this }
    toDestination() { return this }
    triggerAttackRelease() {}
    releaseAll() {}
  }

  return {
    start: async () => {},
    getContext: () => ({ state: 'running' }),
    getTransport: () => clock,
    getDraw: () => ({ schedule: (fn: () => void) => fn() }),
    Limiter: Node, Reverb: Node, Filter: Node, PolySynth: Node, Synth: Node,
  }
})

afterEach(() => {
  stopPlayback()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('keeps every chord on the timeline across loops and finishes after looping is switched off', async () => {
  vi.stubGlobal('document', { hidden: true })
  const { progression, playbackInstrument } = createInitialState()
  const played: number[] = []
  const onFinish = vi.fn()
  const seconds = await playProgression(progression, 120, {
    instrument: playbackInstrument,
    loop: true,
    onChordStart: index => played.push(index),
    onFinish,
  })

  expect(clock.loop).toBe(true)
  expect(clock.loopEnd).toBe(seconds)
  expect(clock.schedule).toHaveBeenCalledTimes(progression.chords.length)
  const pass = () => clock.schedule.mock.calls.forEach(([run, time]) => run(time))
  pass()
  pass()
  const order = progression.chords.map((_, i) => i)
  expect(played).toEqual([...order, ...order])
  expect(onFinish).not.toHaveBeenCalled()

  setPlaybackLoop(false)
  expect(clock.loop).toBe(false)
  const [[finish, time]] = clock.scheduleOnce.mock.calls
  expect(time).toBeGreaterThanOrEqual(seconds)
  finish(time)
  expect(onFinish).toHaveBeenCalledTimes(1)
  expect(clock.cancel).toHaveBeenCalledWith(0)
})
