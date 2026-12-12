import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { playDiceRoll, playImpacts } from '../../lib/audio/sfx'
import type { FlipStyle } from '../../lib/dice/flips'
import { trayLayout } from '../../lib/dice3d/layout'
import { isTableLook } from '../../lib/dice3d/looks'
import type { simulateThrow as SimulateThrowFn } from '../../lib/dice3d/physics'
import type { DiceScene, DieSpec } from '../../lib/dice3d/scene'
import { faceText } from '../format'
import type { RollEvent, StageDie } from '../types'
import { ChordSymbol } from './ChordSymbol'
import { DiceTray } from './DiceTray'

interface DiceTableProps {
  dice: StageDie[]
  roll: RollEvent
  flip: FlipStyle
  playingIndex: number | null
  keptSlots: number[]
  onPress: (chordIndex: number) => void
}

const ALL = (count: number) => Array.from({ length: count }, (_, index) => index)

function acquireWebGLContext(canvas: HTMLCanvasElement): WebGL2RenderingContext | WebGLRenderingContext | null {
  const attributes: WebGLContextAttributes = { antialias: true, alpha: false, powerPreference: 'default' }
  return (canvas.getContext('webgl2', attributes) as WebGL2RenderingContext | null) ?? (canvas.getContext('webgl', attributes) as WebGLRenderingContext | null)
}

function wantsPhysicsOnStartup(): boolean {
  if (typeof window === 'undefined') {
    return false
  }

  try {
    const saved = JSON.parse(window.localStorage.getItem('rng-chords-appearance') || 'null') as { flip?: string | null } | null
    if (saved?.flip === 'none') {
      return false
    }
    if (saved?.flip === 'throw' || saved?.flip === 'drop') {
      return true
    }
  } catch {}

  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * The 3D code and physics simulator are their own downloads. Starting them as
 * soon as this file runs gets the dice on the table sooner, while reduced-motion
 * visitors skip the physics download altogether.
 */
const sceneModule = typeof window === 'undefined' ? null : import('../../lib/dice3d/scene')
sceneModule?.catch(() => undefined)

let physicsModule: Promise<typeof import('../../lib/dice3d/physics')> | null =
  typeof window !== 'undefined' && wantsPhysicsOnStartup() ? import('../../lib/dice3d/physics') : null
physicsModule?.catch(() => undefined)

function loadPhysics(): Promise<typeof import('../../lib/dice3d/physics')> {
  physicsModule ??= import('../../lib/dice3d/physics')
  return physicsModule
}

/**
 * The dice on the table. Draws them as 3D solids when the browser has WebGL
 * and falls back to the flat dice when it does not.
 */
export const DiceTable = memo(function DiceTable({ dice, roll, flip, playingIndex, keptSlots, onPress }: DiceTableProps) {
  const feltRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sceneRef = useRef<DiceScene | null>(null)
  const simulateRef = useRef<typeof SimulateThrowFn | null>(null)
  const shownRoll = useRef<number | null>(null)
  const pressRef = useRef(onPress)
  const diceRef = useRef(dice)
  const widthRef = useRef(0)
  const flipRef = useRef(flip)
  const [ready, setReady] = useState(false)
  const [flat, setFlat] = useState(false)
  const [width, setWidth] = useState(0)
  const [landed, setLanded] = useState<boolean[]>([])

  pressRef.current = onPress
  diceRef.current = dice
  flipRef.current = flip

  const specs = useMemo<DieSpec[]>(
    () =>
      dice.map((die, index) => ({
        key: die.id,
        sides: die.faces,
        accent: (index % 4) + 1,
        label: die.face,
        others: die.others,
        mark: die.mark,
      })),
    [dice],
  )

  useLayoutEffect(() => {
    const felt = feltRef.current

    if (!felt) {
      return
    }

    const measure = () => {
      const nextWidth = felt.clientWidth
      widthRef.current = nextWidth
      setWidth((current) => (current === nextWidth ? current : nextWidth))
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(felt)
    return () => observer.disconnect()
  }, [flat])

  useEffect(() => {
    const canvas = canvasRef.current
    let cancelled = false
    let scene: DiceScene | null = null

    if (!canvas) {
      return
    }

    const context = acquireWebGLContext(canvas)
    if (!context) {
      setFlat(true)
      return
    }

    const readTheme = () => {
      const theme = document.documentElement.dataset.theme
      return isTableLook(theme) ? theme : 'felt'
    }

    const needsPhysics = wantsPhysicsOnStartup()
    const scenePromise = sceneModule ?? import('../../lib/dice3d/scene')
    const physicsPromise = needsPhysics ? loadPhysics() : Promise.resolve(null)

    void Promise.all([scenePromise, physicsPromise])
      .then(([{ DiceScene }, physics]) => {
        if (cancelled) {
          return
        }

        if (physics) {
          simulateRef.current = physics.simulateThrow
        }

        scene = new DiceScene(
          canvas,
          {
            onLanded: setLanded,
            onThrow: (impacts) => playImpacts(impacts, readTheme()),
            onPress: (index) => {
              const chordIndex = diceRef.current[index]?.chordIndex

              if (chordIndex !== undefined) {
                pressRef.current(chordIndex)
              }
            },
          },
          {
            theme: readTheme(),
            width: widthRef.current || feltRef.current?.clientWidth || 900,
            context,
          },
        )
        sceneRef.current = scene
        setReady(true)

        if (document.fonts.status !== 'loaded') {
          void document.fonts.ready.then(() => {
            if (!cancelled) {
              scene?.refresh()
            }
          })
        }
      })
      .catch((error: unknown) => {
        console.warn('3D dice are not available, using flat dice.', error)

        if (!cancelled) {
          setFlat(true)
        }
      })

    // Only theme and font affect the 3D dice; light/dark scheme keeps the same dark table tokens.
    const observer = new MutationObserver((mutations) => {
      if (!scene) {
        return
      }

      let themeChanged = false
      let fontChanged = false

      for (const mutation of mutations) {
        if (mutation.attributeName === 'data-theme') {
          themeChanged = true
        } else if (mutation.attributeName === 'data-font') {
          fontChanged = true
        }
      }

      if (themeChanged) {
        scene.setTheme(readTheme())
      }

      if (fontChanged || (themeChanged && document.fonts.status !== 'loaded')) {
        void document.fonts.ready.then(() => {
          if (!cancelled) {
            scene?.refresh()
          }
        })
      }
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-font'] })

    return () => {
      cancelled = true
      observer.disconnect()
      scene?.dispose()
      sceneRef.current = null
    }
  }, [])

  useEffect(() => {
    if (ready && width > 0) {
      sceneRef.current?.setSize(width)
    }
  }, [ready, width])

  useEffect(() => {
    const scene = sceneRef.current

    if (!ready || !scene) {
      return
    }

    let cancelled = false
    const first = shownRoll.current === null
    const rolled = first || shownRoll.current !== roll.id
    const style = roll.quiet || (first && !wantsPhysicsOnStartup()) ? 'none' : flip
    const thrown = rolled ? (first ? ALL(specs.length) : (roll.slots ?? ALL(specs.length))) : []

    const updateDice = () => {
      if (cancelled) {
        return
      }

      shownRoll.current = roll.id

      if (style !== 'none' && !simulateRef.current) {
        void loadPhysics().then(({ simulateThrow }) => {
          simulateRef.current = simulateThrow
          if (!cancelled) {
            scene.setDice(specs, thrown, style, simulateThrow)
          }
        })
        return
      }

      scene.setDice(specs, thrown, style, simulateRef.current ?? undefined)
    }

    // `flip` is left out on purpose: it is read when a roll happens, and changing it alone should not re-throw.
    if (first || !rolled || style === 'none') {
      updateDice()
      return () => {
        cancelled = true
      }
    }

    // Let the chord chart paint before simulating the throw and painting its dice.
    let timer: number | undefined
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(updateDice, 0)
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [ready, specs, roll])

  useEffect(() => {
    if (ready) {
      sceneRef.current?.setActive(playingIndex)
    }
  }, [ready, playingIndex])

  useEffect(() => {
    if (ready) {
      sceneRef.current?.setKept(keptSlots)
    }
  }, [ready, keptSlots])

  const soundedRoll = useRef(0)

  useEffect(() => {
    if (flat && roll.id !== 0 && roll.id !== soundedRoll.current) {
      soundedRoll.current = roll.id
      playDiceRoll(dice.length)
    }
  }, [flat, roll.id, dice.length])

  if (flat) {
    return <DiceTray dice={dice} rollId={roll.id} flip={flip} playingIndex={playingIndex} keptSlots={keptSlots} onPress={onPress} />
  }

  const layout = width > 0 ? trayLayout(dice.length, width) : null

  return (
    <div ref={feltRef} className="felt" data-ready={ready || undefined}>
      <div className="felt__surface" style={layout ? ({ aspectRatio: String(layout.aspect) } as CSSProperties) : undefined}>
        <canvas ref={canvasRef} className="felt__canvas" aria-hidden="true" />
        {dice.length === 0 ? <p className="felt__empty">The table is empty.</p> : null}
      </div>
      <ol className="felt__tags" aria-label="Dice" data-advanced={dice[0]?.detail !== undefined || undefined}>
        {dice.map((die, index) => {
          const kept = die.chordIndex !== undefined && keptSlots.includes(die.chordIndex)
          const body = (
            <>
              <span className="die-tag__name">{die.chordIndex !== undefined ? <ChordSymbol text={faceText(die.face)} /> : die.label}</span>
              {die.detail ? <ChordSymbol className="die-tag__detail" text={die.detail} /> : null}
            </>
          )

          return (
            <li
              key={die.id}
              className="die-tag"
              data-shown={landed[index] || undefined}
              data-playing={index === playingIndex || undefined}
              data-kept={kept || undefined}
            >
              {die.chordIndex !== undefined ? (
                <button
                  type="button"
                  className="die-tag__hit"
                  onClick={() => {
                    sceneRef.current?.hop(index)
                    onPress(die.chordIndex as number)
                  }}
                  aria-label={`Chord ${die.chordIndex + 1}, ${faceText(die.face)}${kept ? ', kept' : ''}. Hear it.`}
                >
                  <span className="die-tag__index" aria-hidden="true">{index + 1}</span>
                  {body}
                </button>
              ) : (
                <span className="die-tag__hit">{body}</span>
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
})
