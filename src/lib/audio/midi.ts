import type { ProgressionResult } from '../music/types'

const PPQ = 480
const VELOCITY = Math.round(0.82 * 127)

interface MidiEvent {
  tick: number
  order: number
  bytes: number[]
}

function pushUint32(out: number[], value: number): void {
  out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
}

function pushUint16(out: number[], value: number): void {
  out.push((value >>> 8) & 0xff, value & 0xff)
}

function pushVlq(out: number[], value: number): void {
  let v = Math.max(0, value | 0)
  const parts = [v & 0x7f]

  while ((v >>>= 7) > 0) {
    parts.push((v & 0x7f) | 0x80)
  }

  for (let index = parts.length - 1; index >= 0; index -= 1) {
    out.push(parts[index]!)
  }
}

export async function createMidiBlob(progression: ProgressionResult, tempo: number): Promise<Blob> {
  const safeTempo = Number.isFinite(tempo) && tempo > 0 ? tempo : 120
  const usPerBeat = Math.max(1, Math.round(60_000_000 / safeTempo))
  const events: MidiEvent[] = [
    {
      tick: 0,
      order: 0,
      bytes: [0xff, 0x51, 0x03, (usPerBeat >>> 16) & 0xff, (usPerBeat >>> 8) & 0xff, usPerBeat & 0xff],
    },
  ]

  let beatCursor = 0

  for (const chord of progression.chords) {
    const startTick = Math.round(beatCursor * PPQ)
    const endTick = Math.max(startTick + 1, Math.round((beatCursor + chord.rhythmBeats) * PPQ))

    for (const rawNote of chord.midi) {
      const note = Math.max(0, Math.min(127, Math.round(rawNote)))
      events.push({ tick: startTick, order: 2, bytes: [0x90, note, VELOCITY] })
      events.push({ tick: endTick, order: 1, bytes: [0x80, note, 0] })
    }

    beatCursor += chord.rhythmBeats
  }

  events.sort((left, right) => left.tick - right.tick || left.order - right.order)

  const track: number[] = []
  let lastTick = 0

  for (const event of events) {
    pushVlq(track, event.tick - lastTick)
    track.push(...event.bytes)
    lastTick = event.tick
  }

  // End of track meta event.
  track.push(0x00, 0xff, 0x2f, 0x00)

  const file: number[] = [
    // MThd header chunk: format 0, 1 track, 480 ticks per quarter note.
    0x4d, 0x54, 0x68, 0x64,
  ]
  pushUint32(file, 6)
  pushUint16(file, 0)
  pushUint16(file, 1)
  pushUint16(file, PPQ)

  // MTrk track chunk.
  file.push(0x4d, 0x54, 0x72, 0x6b)
  pushUint32(file, track.length)
  const bytes = new Uint8Array(file.length + track.length)
  bytes.set(file)
  bytes.set(track, file.length)
  return new Blob([bytes.buffer], { type: 'audio/midi' })
}

export function downloadMidiBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
