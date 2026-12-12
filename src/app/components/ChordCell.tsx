import { memo, type CSSProperties } from 'react'
import { preloadPlayback } from '../../lib/audio/playback'
import { RHYTHM_LABELS } from '../../lib/music/constants'
import { toPitchClass } from '../../lib/music/chords'
import { getTheoryTags } from '../../lib/music/ideas'
import type { ChordDescriptor, RootNote } from '../../lib/music/types'
import { ChordSymbol } from './ChordSymbol'
import { CloseIcon, LockIcon, RerollIcon } from './icons'
import { PianoStrip } from './PianoStrip'

const INVERSION_LABELS = ['', '1st inversion', '2nd inversion', '3rd inversion']

interface ChordCellProps {
  chord: ChordDescriptor
  index: number
  keyCenter: RootNote
  selected: boolean
  playing: boolean
  kept: boolean
  onKeep: (index: number) => void
  onPreview: (index: number) => void
  onReroll: (index: number) => void
  onRemove: (index: number) => void
}

/** One chord on the chart. Its width follows how long the chord lasts. */
export const ChordCell = memo(function ChordCell({ chord, index, keyCenter, selected, playing, kept, onKeep, onPreview, onReroll, onRemove }: ChordCellProps) {
  const [numeral] = getTheoryTags(chord, keyCenter)
  const beats = chord.rhythmBeats
  const wholeBeats = Math.floor(beats)
  const inversion = chord.inversion > 0 ? (INVERSION_LABELS[chord.inversion] ?? `Inversion ${chord.inversion}`) : ''

  return (
    <li
      className="cell"
      data-selected={selected || undefined}
      data-playing={playing || undefined}
      data-kept={kept || undefined}
      style={{ '--beats': beats } as CSSProperties}
    >
      <span className="sr-only" id={`chord-info-${index}`}>
        {numeral}, {beats} {beats === 1 ? 'beat' : 'beats'}, {chord.notes.join(', ')} {inversion}
      </span>
      <button
        type="button"
        className="cell__chord"
        onClick={() => onPreview(index)}
        onPointerEnter={preloadPlayback}
        aria-label={`${chord.label}. Hear it.`}
        aria-describedby={`chord-info-${index}`}
      >
        <span className="cell__top">
          <span className="cell__index">{index + 1}</span>
          <span className="cell__numeral" title={`Where this chord sits in the key of ${keyCenter}`}>
            {numeral}
          </span>
          <span className="cell__meta">
            {RHYTHM_LABELS[beats] ?? `${beats} beats`}
            {inversion && ` · ${inversion}`}
          </span>
        </span>
        <ChordSymbol className="cell__symbol" text={chord.label} />
        <PianoStrip midi={chord.midi} rootPitchClass={toPitchClass(chord.root)} />
        <span className="cell__notes">
          {chord.notes.map((note, noteIndex) => (
            <ChordSymbol key={`${note}-${noteIndex}`} text={note} />
          ))}
        </span>
      </button>
      <button type="button" className="icon-btn cell__remove" onClick={() => onRemove(index)} aria-label={`Remove ${chord.label}`}>
        <CloseIcon />
      </button>

      <div className="cell__actions">
        <button type="button" className="link-btn" aria-pressed={kept} onClick={() => onKeep(index)}>
          <LockIcon locked={kept} />
          {kept ? 'Kept' : 'Keep'}
        </button>
        <button type="button" className="link-btn" onClick={() => onReroll(index)}>
          <RerollIcon />
          Reroll
        </button>
      </div>

      <span className="cell__beats" aria-hidden="true">
        {Array.from({ length: wholeBeats }, (_, beat) => (
          <i key={beat} />
        ))}
        {beats > wholeBeats ? <i data-half /> : null}
      </span>
    </li>
  )
})
