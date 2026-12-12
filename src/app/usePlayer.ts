import { useCallback, useEffect, useRef, useState } from 'react'
import { createMidiBlob, downloadMidiBlob } from '../lib/audio/midi'
import { playProgression, preloadPlayback, previewChord, setPlaybackLoop, stopPlayback, type PlaybackInstrument } from '../lib/audio/playback'
import type { ProgressionResult } from '../lib/music/types'

interface PlayerInput {
  /** Identity changes whenever the underlying idea changes, which stops playback. */
  source: ProgressionResult
  display: ProgressionResult
  tempo: number
  instrument: PlaybackInstrument
  loop: boolean
  notify: (message: string) => void
}

export function usePlayer({ source, display, tempo, instrument, loop, notify }: PlayerInput) {
  const [playing, setPlaying] = useState(false)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [exporting, setExporting] = useState(false)

  const latestRef = useRef({ display, tempo, instrument, loop, notify, playing })
  latestRef.current = { display, tempo, instrument, loop, notify, playing }

  const reset = useCallback(() => {
    stopPlayback()
    setPlaying(false)
    setActiveIndex(null)
    setPreviewIndex(null)
  }, [])

  useEffect(() => {
    reset()
  }, [source, reset])

  useEffect(() => {
    if (playing) setPlaybackLoop(loop)
  }, [loop, playing])

  useEffect(() => {
    // The audio library is big and nothing needs it until a chord is played, so wait briefly for
    // startup to settle before preloading it. Hovering or focusing Play or a chord fetches it sooner.
    const idle = typeof window.requestIdleCallback === 'function'
    let idleHandle = 0
    const delayHandle = window.setTimeout(() => {
      if (idle) {
        idleHandle = window.requestIdleCallback(preloadPlayback, { timeout: 2500 })
      } else {
        preloadPlayback()
      }
    }, 1200)

    return () => {
      window.clearTimeout(delayHandle)
      if (idle && idleHandle) {
        window.cancelIdleCallback(idleHandle)
      }

      stopPlayback()
    }
  }, [])

  const start = useCallback(async () => {
    const { display: currentDisplay, tempo: currentTempo, instrument: currentInstrument, loop: currentLoop, notify: currentNotify } = latestRef.current

    if (currentDisplay.chords.length === 0) {
      currentNotify('Nothing to play yet. Roll first.')
      return
    }

    setPlaying(true)
    currentNotify('')

    try {
      await playProgression(currentDisplay, currentTempo, {
        instrument: currentInstrument,
        loop: currentLoop,
        onChordStart: setActiveIndex,
        onFinish: () => {
          setPlaying(false)
          setActiveIndex(null)
        },
      })
    } catch (error) {
      console.error('Playback failed', error)
      reset()
      currentNotify('Playback did not start. Try again or reload the page.')
    }
  }, [reset])

  const stop = useCallback(() => {
    reset()
    latestRef.current.notify('')
  }, [reset])

  const preview = useCallback(async (index: number) => {
    const { display: currentDisplay, instrument: currentInstrument, playing: isPlaying } = latestRef.current
    const chord = currentDisplay.chords[index]

    if (!chord || isPlaying) {
      return
    }

    setPreviewIndex(index)

    try {
      await previewChord(chord, currentInstrument)
    } catch (error) {
      console.error('Chord preview failed', error)
    }
  }, [])

  const exportMidi = useCallback(async () => {
    const { display: currentDisplay, tempo: currentTempo, notify: currentNotify } = latestRef.current

    if (currentDisplay.chords.length === 0) {
      currentNotify('Roll something before exporting.')
      return
    }

    setExporting(true)

    try {
      const blob = await createMidiBlob(currentDisplay, currentTempo)
      const key = currentDisplay.keyCenter.toLowerCase().replace('#', 'sharp')
      downloadMidiBlob(blob, `rng-chords-${key}-${currentTempo}bpm.mid`)
      currentNotify('Exported MIDI.')
    } catch (error) {
      console.error('MIDI export failed', error)
      currentNotify('MIDI export failed. Reload and try again.')
    } finally {
      setExporting(false)
    }
  }, [])

  return { playing, activeIndex, previewIndex, highlightedIndex: activeIndex ?? previewIndex, exporting, start, stop, preview, exportMidi }
}
