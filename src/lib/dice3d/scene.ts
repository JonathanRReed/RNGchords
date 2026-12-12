/**
 * The table, drawn with WebGL: real solids with real light and shadow on
 * them, played back from the recorded throw in physics.ts. Nothing here runs
 * while the dice are at rest; a frame is drawn only when something moved.
 */

import {
  BufferGeometry,
  CanvasTexture,
  Color,
  DataTexture,
  DirectionalLight,
  EquirectangularReflectionMapping,
  Float32BufferAttribute,
  Group,
  HemisphereLight,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  NeutralToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  Raycaster,
  RepeatWrapping,
  RGBAFormat,
  RingGeometry,
  Scene,
  SRGBColorSpace,
  Texture,
  Vector2,
  WebGLRenderer,
} from 'three'
import { atlasLayout, atlasUvs, paintAtlas, type AtlasStyle, type FaceLabel, type FacePaint } from './labels'
import { CAMERA_FOV, CAMERA_TILT, trayGeometry, trayLayout, type TrayGeometry, type TrayLayout } from './layout'
import { LOOKS, type Look, type TableLook } from './looks'
import type { Impact, Pose, simulateThrow as SimulateThrowFn, ThrowResult, ThrowStyle } from './physics'
import { buildDieMesh, dot, getPolyhedron, readFace, restOrientation, rotate, type Polyhedron, type Quat, type Vec3 } from './polyhedra'

export type { ThrowStyle } from './physics'

export interface DieSpec {
  /** Stays the same for as long as this is the same die on the table. */
  key: string
  sides: number
  /** 1 to 4: which of the theme's four die colours. */
  accent: number
  label: FaceLabel
  others: FaceLabel[]
  /** Printed on the table where this die is meant to land. */
  mark: string
}

export interface SceneEvents {
  onLanded: (landed: boolean[]) => void
  onThrow: (impacts: Impact[]) => void
  onPress: (index: number) => void
}

export interface SceneInit {
  theme?: TableLook
  width?: number
  context?: WebGLRenderingContext | WebGL2RenderingContext
}

interface Die {
  spec: DieSpec
  polyhedron: Polyhedron
  mesh: Mesh<BufferGeometry, MeshPhysicalMaterial>
  ring: Mesh<RingGeometry, MeshBasicMaterial>
  canvas: HTMLCanvasElement
  /** Lettering in white on black, used to make it glow. Only themes with lit dice have one. */
  maskCanvas: HTMLCanvasElement | null
  texture: CanvasTexture
  mask: CanvasTexture | null
  atlasWidth: number
  atlasHeight: number
  /** What the faces were last painted with, so an unchanged die is not painted again. */
  painted: string
  pose: Pose
  face: number
  angle: number
  /** Seconds into the current throw at which this die stops moving. Zero when it was not thrown. */
  restAt: number
  hopAt: number
  lit: number
}

const UP_ON_SCREEN: Vec3 = [0, Math.sin(CAMERA_TILT), -Math.cos(CAMERA_TILT)]
const TOWARD_VIEWER: Vec3 = [0, Math.cos(CAMERA_TILT), Math.sin(CAMERA_TILT)]
const HOP_SECONDS = 0.42
const FLOOR_MARGIN = 1.5

function hash(text: string): number {
  let value = 2166136261

  for (let index = 0; index < text.length; index += 1) {
    value = Math.imul(value ^ text.charCodeAt(index), 16777619)
  }

  return value >>> 0
}

/** Turns any CSS colour, including oklch(), into one the canvas and WebGL both accept. */
function makeColorReader(): (value: string) => string {
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })

  return (value) => {
    if (!context) {
      return '#888'
    }

    context.clearRect(0, 0, 1, 1)
    context.fillStyle = '#888'
    context.fillStyle = value
    context.fillRect(0, 0, 1, 1)
    const [red = 0, green = 0, blue = 0, alpha = 255] = context.getImageData(0, 0, 1, 1).data
    const solid = (channel: number) => Math.round(alpha > 0 ? Math.min(255, (channel * 255) / alpha) : channel)
    return `rgb(${solid(red)}, ${solid(green)}, ${solid(blue)})`
  }
}

function mix(from: string, to: string, amount: number): string {
  const a = new Color(from)
  return `#${a.lerp(new Color(to), amount).getHexString()}`
}

function noiseTile(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')

  if (context) {
    const image = context.createImageData(size, size)
    let state = 0x9e3779b9

    for (let index = 0; index < image.data.length; index += 4) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      const value = 96 + ((state >>> 24) / 255) * 96
      image.data[index] = value
      image.data[index + 1] = value
      image.data[index + 2] = value
      image.data[index + 3] = 255
    }

    context.putImageData(image, 0, 0)
  }

  return canvas
}

/** Lightweight studio softbox reflection map, avoiding a multi-pass 3D RoomEnvironment scene render on startup. */
function createStudioEnvironment(renderer: WebGLRenderer): Texture {
  const width = 64
  const height = 32
  const data = new Uint8Array(width * height * 4)

  for (let y = 0; y < height; y += 1) {
    // Three maps the overhead light to the last row of an unflipped DataTexture.
    const v = 1 - (y + 0.5) / height
    const elevation = 1 - v

    for (let x = 0; x < width; x += 1) {
      const u = (x + 0.5) / width
      // Soft ambient room gradient from floor bounce to overhead ceiling.
      let r = 42 + 128 * Math.pow(elevation, 1.35)
      let g = 44 + 130 * Math.pow(elevation, 1.35)
      let b = 48 + 132 * Math.pow(elevation, 1.35)

      // Overhead key softbox.
      if (v < 0.24) {
        const boost = (1 - v / 0.24) * 85
        r += boost
        g += boost * 0.98
        b += boost * 0.94
      }

      // Warm-white left-front studio panel.
      const leftDist = Math.abs(u - 0.28)
      if (v > 0.16 && v < 0.56 && leftDist < 0.14) {
        const panel = (1 - leftDist / 0.14) * 78
        r += panel
        g += panel * 0.96
        b += panel * 0.9
      }

      // Cool right-back fill panel.
      const rightDist = Math.abs(u - 0.78)
      if (v > 0.2 && v < 0.55 && rightDist < 0.12) {
        const panel = (1 - rightDist / 0.12) * 58
        r += panel * 0.9
        g += panel * 0.96
        b += panel
      }

      const offset = (y * width + x) * 4
      data[offset] = Math.min(255, Math.round(r))
      data[offset + 1] = Math.min(255, Math.round(g))
      data[offset + 2] = Math.min(255, Math.round(b))
      data[offset + 3] = 255
    }
  }

  const equirect = new DataTexture(data, width, height, RGBAFormat)
  equirect.mapping = EquirectangularReflectionMapping
  equirect.colorSpace = SRGBColorSpace
  equirect.minFilter = LinearFilter
  equirect.magFilter = LinearFilter
  equirect.needsUpdate = true

  const pmrem = new PMREMGenerator(renderer)
  const environment = pmrem.fromEquirectangular(equirect).texture
  pmrem.dispose()
  equirect.dispose()
  return environment
}

const geometries = new Map<string, BufferGeometry>()
const ringGeometries = new Map<number, RingGeometry>()

function dieGeometry(polyhedron: Polyhedron, bevel: number): BufferGeometry {
  const key = `${polyhedron.sides}:${bevel}`
  let geometry = geometries.get(key)

  if (!geometry) {
    const mesh = buildDieMesh(polyhedron, bevel)
    geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(mesh.positions, 3))
    geometry.setAttribute('normal', new Float32BufferAttribute(mesh.normals, 3))
    geometry.setAttribute('uv', new Float32BufferAttribute(atlasUvs(mesh, polyhedron), 2))
    geometry.computeBoundingSphere()
    geometries.set(key, geometry)
  }

  return geometry
}

function ringGeometry(polyhedron: Polyhedron): RingGeometry {
  let geometry = ringGeometries.get(polyhedron.sides)

  if (!geometry) {
    geometry = new RingGeometry(polyhedron.reach + 0.2, polyhedron.reach + 0.27, 48)
    ringGeometries.set(polyhedron.sides, geometry)
  }

  return geometry
}

export class DiceScene {
  private readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(CAMERA_FOV, 2, 0.5, 80)
  private readonly keyLight = new DirectionalLight(0xffffff, 2)
  private readonly fillLight = new HemisphereLight(0xffffff, 0x333333, 0.5)
  private readonly floor: Mesh<PlaneGeometry, MeshPhysicalMaterial>
  private readonly floorCanvas = document.createElement('canvas')
  private floorTexture: CanvasTexture
  private readonly grain: CanvasTexture
  private readonly ringMaterial: MeshBasicMaterial
  private readonly diceGroup = new Group()
  private readonly bufferSize = new Vector2()
  private readonly raycaster = new Raycaster()
  private readonly readColor = makeColorReader()
  private readonly rootStyles: CSSStyleDeclaration
  private readonly tokenCache = new Map<string, string>()
  private readonly maxAnisotropy: number

  private dieFontCache: string | null = null
  private dice: Die[] = []
  private dieMeshes: Mesh[] = []
  private theme: TableLook = 'felt'
  private themeApplied = false
  private look: Look = LOOKS.felt
  private layout: TrayLayout = trayLayout(4, 900)
  private tray: TrayGeometry = trayGeometry(4, this.layout)
  private width = 900
  private height = 0
  private recording: ThrowResult | null = null
  private recordingStart = 0
  private frame = 0
  private hovered = -1
  private active = -1
  private kept = new Set<number>()
  private disposed = false
  private shadowDirty = true
  private floorPainted = ''

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly events: SceneEvents,
    init: SceneInit = {},
  ) {
    this.renderer = new WebGLRenderer({
      canvas,
      context: init.context,
      antialias: true,
      alpha: false,
      powerPreference: 'default',
    })
    this.renderer.outputColorSpace = SRGBColorSpace
    this.renderer.toneMapping = NeutralToneMapping
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = PCFShadowMap
    this.renderer.shadowMap.autoUpdate = false
    this.maxAnisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy())

    this.rootStyles = getComputedStyle(document.documentElement)
    this.scene.environment = createStudioEnvironment(this.renderer)

    this.keyLight.castShadow = true
    this.keyLight.shadow.mapSize.set(1024, 1024)
    this.keyLight.shadow.bias = -0.0004
    this.keyLight.shadow.normalBias = 0.03
    this.keyLight.shadow.radius = 3.5
    this.scene.add(this.keyLight, this.keyLight.target, this.fillLight, this.diceGroup)

    this.grain = new CanvasTexture(noiseTile(128))
    this.grain.wrapS = RepeatWrapping
    this.grain.wrapT = RepeatWrapping

    this.floorTexture = this.createFloorTexture()
    this.floor = new Mesh(new PlaneGeometry(1, 1), new MeshPhysicalMaterial({ map: this.floorTexture, bumpMap: this.grain }))
    this.floor.rotation.x = -Math.PI / 2
    this.floor.receiveShadow = true
    this.scene.add(this.floor)

    this.ringMaterial = new MeshBasicMaterial({ color: new Color(this.token('--accent-solid')), transparent: true, opacity: 0.9 })

    if (init.width && init.width >= 2) {
      this.width = init.width
    }

    if (init.theme) {
      this.applyThemeConfig(init.theme)
    }

    canvas.addEventListener('pointermove', this.handleMove)
    canvas.addEventListener('pointerleave', this.handleLeave)
    canvas.addEventListener('click', this.handleClick)
    canvas.addEventListener('webglcontextlost', this.handleContextLost)
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored)
  }

  private createFloorTexture(): CanvasTexture {
    const texture = new CanvasTexture(this.floorCanvas)
    texture.colorSpace = SRGBColorSpace
    texture.anisotropy = this.maxAnisotropy
    return texture
  }

  private token(name: string): string {
    let resolved = this.tokenCache.get(name)

    if (resolved === undefined) {
      resolved = this.readColor(this.rootStyles.getPropertyValue(name).trim() || '#888')
      this.tokenCache.set(name, resolved)
    }

    return resolved
  }

  private dieFont(): string {
    if (this.dieFontCache === null) {
      this.dieFontCache = this.rootStyles.getPropertyValue('--die-font').trim() || 'sans-serif'
    }

    return this.dieFontCache
  }

  private clearStyleCache(): void {
    this.tokenCache.clear()
    this.dieFontCache = null
  }

  private applyThemeConfig(theme: TableLook): void {
    this.theme = theme
    this.themeApplied = true
    this.look = LOOKS[theme]
    this.clearStyleCache()

    this.keyLight.intensity = this.look.keyLight
    this.fillLight.intensity = this.look.fillLight
    this.scene.environmentIntensity = this.look.reflections
    this.keyLight.shadow.intensity = this.look.shadow

    const floor = this.floor.material
    const prevSheen = floor.sheen > 0
    floor.roughness = this.look.floor.roughness
    floor.sheen = this.look.floor.sheen
    floor.sheenRoughness = 0.5
    floor.sheenColor.set(mix(this.token('--table'), '#ffffff', 0.35))
    floor.bumpScale = this.look.floor.grain
    if (prevSheen !== (this.look.floor.sheen > 0)) {
      floor.needsUpdate = true
    }

    this.ringMaterial.color.set(this.token('--accent-solid'))
  }

  setTheme(theme: TableLook): void {
    if (this.themeApplied && this.theme === theme) {
      return
    }

    this.applyThemeConfig(theme)

    if (this.dice.length === 0) {
      return
    }

    for (const die of this.dice) {
      this.configureDieForTheme(die)
    }

    this.paintFloor()
    this.repaintAll()
    this.applyRings()
    this.reportLandings()
    this.shadowDirty = true
    this.draw()
  }

  /** Sets the width in CSS pixels. The height follows from how many rows of dice there are. */
  setSize(width: number): void {
    if (width < 2) {
      return
    }

    if (this.dice.length === 0) {
      this.width = width
      return
    }

    const layout = trayLayout(this.dice.length, width)
    const changed = layout.cols !== this.layout.cols || layout.rows !== this.layout.rows

    if (width === this.width && !changed && this.height > 0) {
      return
    }

    this.width = width
    this.arrange(layout)

    if (changed && !this.recording) {
      // The lanes moved, so the dice are set down again in their new ones.
      this.dice.forEach((die, index) => this.seat(die, index))
      this.repaintAll()
    }

    this.paintFloor()
    this.reportLandings()
    this.shadowDirty = true
    this.draw()
  }

  /**
   * Shows a set of dice. `thrown` lists the ones to roll; the rest stay where
   * they lie, or are set down in their lanes if they are new.
   */
  setDice(specs: DieSpec[], thrown: number[], style: ThrowStyle | 'none', simulate?: typeof SimulateThrowFn): void {
    const before = new Map(this.dice.map((die) => [die.spec.key, die]))
    const sameCount = specs.length === this.dice.length
    const previous = this.dice
    const layout = trayLayout(specs.length, this.width)
    const lanesMoved = layout.cols !== this.layout.cols || layout.rows !== this.layout.rows || !sameCount
    const rolling = new Set(style === 'none' ? [] : thrown)

    this.finishRecording()
    this.arrange(layout, specs.length)

    const next: Array<{ spec: DieSpec; kept: Die | null }> = specs.map((spec, index) => {
      // With the same number of dice each one keeps its place; otherwise a die is followed by its key.
      const match = sameCount ? previous[index] : before.get(spec.key)
      return { spec, kept: match && match.spec.sides === spec.sides && !rolling.has(index) ? match : null }
    })

    const stays = new Set(next.flatMap((entry) => (entry.kept ? [entry.kept] : [])))
    const recyclable: Die[] = []

    for (const die of previous) {
      if (!stays.has(die)) {
        recyclable.push(die)
      }
    }

    const takeRecycled = (spec: DieSpec, pose: Pose, face: number, angle: number): Die => {
      if (recyclable.length === 0) {
        return this.makeDie(spec, pose, face, angle)
      }

      let pickIndex = recyclable.findIndex((candidate) => candidate.spec.sides === spec.sides)
      if (pickIndex < 0) {
        pickIndex = 0
      }

      const [reused] = recyclable.splice(pickIndex, 1)
      return this.reuseDie(reused!, spec, pose, face, angle)
    }

    if (lanesMoved) {
      // The lanes shifted under the dice that stayed, so they are set down again.
      next.forEach((entry, index) => {
        if (entry.kept) {
          this.seat(entry.kept, index)
        }
      })
    }

    // A new die that is not part of a roll is dropped in from above.
    const dropping = new Set<number>()

    next.forEach((entry, index) => {
      if (!entry.kept && !rolling.has(index) && style !== 'none' && !lanesMoved) {
        dropping.add(index)
      }
    })

    const flying = new Set([...rolling, ...dropping])

    if (flying.size === 0 || !simulate) {
      this.dice = next.map((entry, index) => {
        if (entry.kept) {
          entry.kept.spec = entry.spec
          return entry.kept
        }

        const die = takeRecycled(entry.spec, { position: [0, 0, 0], orientation: [0, 0, 0, 1] }, 0, 0)
        this.seat(die, index)
        return die
      })

      for (const unused of recyclable) {
        this.removeDie(unused)
      }

      this.syncDieMeshes()
      this.paintFloor()
      this.repaintAll()
      this.applyRings()
      this.reportLandings()
      this.shadowDirty = true
      this.draw()
      return
    }

    const flight: ThrowStyle = style === 'none' || rolling.size === 0 ? 'drop' : style
    const result = simulate(
      next.map((entry) => ({ sides: entry.spec.sides, rest: entry.kept ? entry.kept.pose : undefined })),
      this.tray,
      flight,
      (Math.random() * 0xffffffff) >>> 0,
      TOWARD_VIEWER,
    )

    this.dice = next.map((entry, index) => {
      const final = result.finals[index]!
      const pose: Pose = { position: final.position, orientation: final.orientation }

      if (entry.kept) {
        entry.kept.spec = entry.spec
        entry.kept.restAt = 0
        return entry.kept
      }

      const polyhedron = getPolyhedron(entry.spec.sides)
      const die = takeRecycled(entry.spec, pose, final.face, this.uprightAngle(polyhedron, final.orientation, final.face, entry.spec.key))
      die.restAt = this.restTime(result, index)
      return die
    })

    for (const unused of recyclable) {
      this.removeDie(unused)
    }

    this.syncDieMeshes()
    this.paintFloor()
    this.repaintAll()
    this.applyRings()
    this.recording = result
    this.recordingStart = performance.now()
    this.shadowDirty = true
    this.reportLandings()
    this.events.onThrow(result.impacts)
    this.run()
  }

  setActive(index: number | null): void {
    const next = index ?? -1

    if (next === this.active) {
      return
    }

    this.active = next

    if (next >= 0) {
      this.hop(next)
    }

    this.run()
  }

  setKept(indices: number[]): void {
    if (indices.length === this.kept.size && indices.every((index) => this.kept.has(index))) {
      return
    }

    this.kept = new Set(indices)
    this.applyRings()
    this.run()
  }

  hop(index: number): void {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return
    }

    const die = this.dice[index]

    if (die) {
      die.hopAt = performance.now()
      this.run()
    }
  }

  dispose(): void {
    this.disposed = true
    cancelAnimationFrame(this.frame)
    this.canvas.removeEventListener('pointermove', this.handleMove)
    this.canvas.removeEventListener('pointerleave', this.handleLeave)
    this.canvas.removeEventListener('click', this.handleClick)
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost)
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored)
    this.clearDice()
    this.ringMaterial.dispose()
    this.floor.geometry.dispose()
    this.floor.material.dispose()
    this.floorTexture.dispose()
    this.grain.dispose()
    this.scene.environment?.dispose()
    this.renderer.dispose()
  }

  private syncDieMeshes(): void {
    this.dieMeshes = this.dice.map((die) => die.mesh)
  }

  private arrange(layout: TrayLayout, count = this.dice.length): void {
    this.layout = layout
    this.tray = trayGeometry(count, layout)
    this.height = Math.max(2, Math.round(this.width / layout.aspect))
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2)
    const size = this.renderer.getSize(this.bufferSize)

    if (size.x !== this.width || size.y !== this.height || this.renderer.getPixelRatio() !== pixelRatio) {
      this.renderer.setDrawingBufferSize(this.width, this.height, pixelRatio)
    }

    const { camera, floor } = this.tray
    this.camera.aspect = this.width / this.height
    this.camera.position.set(camera[0], camera[1], camera[2])
    this.camera.lookAt(0, 0, 0)
    this.camera.updateProjectionMatrix()
    this.camera.updateMatrixWorld()

    const halfWidth = floor[2][0] + FLOOR_MARGIN
    const depth = this.tray.nearZ - this.tray.farZ + FLOOR_MARGIN * 2
    const middle = (this.tray.nearZ + this.tray.farZ) / 2
    this.floor.scale.set(halfWidth * 2, depth, 1)
    this.floor.position.set(0, 0, middle)

    this.keyLight.position.set(-halfWidth * 0.55 - 2, 11, middle + 3.5)
    this.keyLight.target.position.set(0, 0, middle)
    const shadow = this.keyLight.shadow.camera
    const span = Math.max(halfWidth, depth / 2) + 1
    shadow.left = -span
    shadow.right = span
    shadow.top = span
    shadow.bottom = -span
    shadow.near = 1
    shadow.far = 40
    shadow.updateProjectionMatrix()
  }

  /** Sets a die down in its lane, as if it had been placed by hand. */
  private seat(die: Die, index: number): void {
    const slot = this.tray.slots[index] ?? [0, 0, 0]
    const seed = hash(die.spec.key)
    const faceDown = seed % die.polyhedron.faces.length
    const yaw = (((seed >>> 8) % 1000) / 1000 - 0.5) * 0.9
    const orientation = restOrientation(die.polyhedron, faceDown, yaw)

    die.pose = { position: [slot[0], die.polyhedron.restHeight, slot[2]], orientation }
    die.face = readFace(die.polyhedron, orientation, TOWARD_VIEWER)
    die.angle = this.uprightAngle(die.polyhedron, orientation, die.face, die.spec.key)
    die.restAt = 0
    this.placeMesh(die, die.pose.position, die.pose.orientation)
  }

  /** The turn that makes a face's text read level on screen, plus a slight natural skew. */
  private uprightAngle(polyhedron: Polyhedron, orientation: Quat, faceIndex: number, key: string): number {
    const face = polyhedron.faces[faceIndex]!
    const right = rotate(orientation, face.right)
    const up = rotate(orientation, face.up)
    const skew = ((hash(key) % 100) / 100 - 0.5) * 0.16
    return Math.atan2(-dot(UP_ON_SCREEN, right), dot(UP_ON_SCREEN, up)) + skew
  }

  private restTime(result: ThrowResult, index: number): number {
    const dice = result.finals.length
    const last = (result.frameCount - 1) * dice * 7 + index * 7

    for (let frame = result.frameCount - 2; frame >= 0; frame -= 1) {
      const at = frame * dice * 7 + index * 7
      const drift =
        Math.abs(result.frames[at]! - result.frames[last]!) +
        Math.abs(result.frames[at + 1]! - result.frames[last + 1]!) +
        Math.abs(result.frames[at + 2]! - result.frames[last + 2]!)
      const turn =
        result.frames[at + 3]! * result.frames[last + 3]! +
        result.frames[at + 4]! * result.frames[last + 4]! +
        result.frames[at + 5]! * result.frames[last + 5]! +
        result.frames[at + 6]! * result.frames[last + 6]!

      if (drift > 0.03 || Math.abs(turn) < 0.9995) {
        return (frame + 1) * result.step
      }
    }

    return result.step
  }

  private createDieTexture(canvas: HTMLCanvasElement, srgb: boolean): CanvasTexture {
    const texture = new CanvasTexture(canvas)
    if (srgb) {
      texture.colorSpace = SRGBColorSpace
    }
    texture.anisotropy = this.maxAnisotropy
    return texture
  }

  private configureDieForTheme(die: Die): void {
    const look = this.look.die
    const glowing = look.glow > 0
    const glass = look.transmission > 0
    const tint = this.token(`--die-a${die.spec.accent}`)

    die.mesh.geometry = dieGeometry(die.polyhedron, look.bevel)

    if (glowing && !die.maskCanvas) {
      die.maskCanvas = document.createElement('canvas')
      die.mask = this.createDieTexture(die.maskCanvas, false)
    } else if (!glowing && die.mask) {
      die.mask.dispose()
      die.mask = null
      die.maskCanvas = null
    }

    const material = die.mesh.material
    const prevTransmission = material.transmission > 0
    const prevEmissiveMap = Boolean(material.emissiveMap)
    const prevClearcoat = material.clearcoat > 0

    material.roughness = look.roughness
    material.clearcoat = look.clearcoat
    material.clearcoatRoughness = look.clearcoatRoughness
    material.transmission = look.transmission
    material.thickness = glass ? 0.9 : 0
    material.ior = 1.5
    material.attenuationColor.set(tint)
    material.attenuationDistance = glass ? 2.6 : Infinity
    material.emissive.set(glowing ? this.token(`--die-ink${die.spec.accent}`) : this.token('--accent-solid'))
    material.emissiveIntensity = look.glow
    material.emissiveMap = die.mask

    if (prevTransmission !== glass || prevEmissiveMap !== Boolean(die.mask) || prevClearcoat !== (look.clearcoat > 0)) {
      material.needsUpdate = true
    }

    die.painted = ''
  }

  private reuseDie(die: Die, spec: DieSpec, pose: Pose, face: number, angle: number): Die {
    const polyhedron = getPolyhedron(spec.sides)
    const layout = atlasLayout(polyhedron)
    const targetWidth = layout.cols * layout.cell
    const targetHeight = layout.rows * layout.cell
    const sizeChanged = die.atlasWidth !== targetWidth || die.atlasHeight !== targetHeight

    die.spec = spec
    die.polyhedron = polyhedron
    die.pose = pose
    die.face = face
    die.angle = angle
    die.restAt = 0
    die.hopAt = 0
    die.lit = 0

    die.mesh.geometry = dieGeometry(polyhedron, this.look.die.bevel)
    die.ring.geometry = ringGeometry(polyhedron)

    if (sizeChanged) {
      die.atlasWidth = targetWidth
      die.atlasHeight = targetHeight
      die.texture.dispose()
      die.texture = this.createDieTexture(die.canvas, true)
      die.mesh.material.map = die.texture

      if (die.maskCanvas) {
        die.mask?.dispose()
        die.mask = this.createDieTexture(die.maskCanvas, false)
        die.mesh.material.emissiveMap = die.mask
      }

      die.painted = ''
    }

    const look = this.look.die
    const glowing = look.glow > 0
    die.mesh.material.attenuationColor.set(this.token(`--die-a${spec.accent}`))
    die.mesh.material.emissive.set(glowing ? this.token(`--die-ink${spec.accent}`) : this.token('--accent-solid'))
    die.mesh.material.emissiveIntensity = look.glow

    this.placeMesh(die, pose.position, pose.orientation)
    return die
  }

  private makeDie(spec: DieSpec, pose: Pose, face: number, angle: number): Die {
    const polyhedron = getPolyhedron(spec.sides)
    const layout = atlasLayout(polyhedron)
    const look = this.look.die
    const canvas = document.createElement('canvas')
    const glowing = look.glow > 0
    const maskCanvas = glowing ? document.createElement('canvas') : null
    const texture = this.createDieTexture(canvas, true)
    const mask = maskCanvas ? this.createDieTexture(maskCanvas, false) : null

    const glass = look.transmission > 0
    const tint = this.token(`--die-a${spec.accent}`)
    const material = new MeshPhysicalMaterial({
      map: texture,
      roughness: look.roughness,
      clearcoat: look.clearcoat,
      clearcoatRoughness: look.clearcoatRoughness,
      transmission: look.transmission,
      thickness: glass ? 0.9 : 0,
      ior: 1.5,
      attenuationColor: new Color(tint),
      attenuationDistance: glass ? 2.6 : Infinity,
      emissive: new Color(glowing ? this.token(`--die-ink${spec.accent}`) : this.token('--accent-solid')),
      emissiveIntensity: look.glow,
      emissiveMap: mask,
    })

    const mesh = new Mesh(dieGeometry(polyhedron, look.bevel), material)
    mesh.castShadow = true
    mesh.receiveShadow = true

    const ring = new Mesh(ringGeometry(polyhedron), this.ringMaterial)
    ring.rotation.x = -Math.PI / 2
    ring.visible = false

    this.diceGroup.add(mesh, ring)

    const die: Die = {
      spec,
      polyhedron,
      mesh,
      ring,
      canvas,
      maskCanvas,
      texture,
      mask,
      atlasWidth: layout.cols * layout.cell,
      atlasHeight: layout.rows * layout.cell,
      pose,
      face,
      angle,
      painted: '',
      restAt: 0,
      hopAt: 0,
      lit: 0,
    }
    mesh.userData.die = die
    this.placeMesh(die, pose.position, pose.orientation)
    return die
  }

  private removeDie(die: Die): void {
    this.diceGroup.remove(die.mesh, die.ring)
    die.mesh.material.dispose()
    die.texture.dispose()
    die.mask?.dispose()
  }

  private clearDice(): void {
    for (const die of this.dice) {
      this.removeDie(die)
    }

    this.dice = []
    this.dieMeshes = []
  }

  private placeMesh(die: Die, position: Vec3, orientation: Quat, lift = 0): void {
    die.mesh.position.set(position[0], position[1] + lift, position[2])
    die.mesh.quaternion.set(orientation[0], orientation[1], orientation[2], orientation[3])
    die.ring.position.set(position[0], 0.012, position[2])
  }

  private atlasStyle(die: Die): AtlasStyle {
    const look = this.look.die
    const accent = die.spec.accent
    const light = this.token(`--die-a${accent}`)
    const dark = this.token(`--die-b${accent}`)
    const ink = this.token(`--die-ink${accent}`)
    const body = mix(light, dark, look.shade)
    const edge =
      look.edge === 'worn' ? mix(body, dark, 0.5) : look.edge === 'lit' ? mix(light, '#ffffff', 0.75) : look.edge === 'dark' ? this.token('--die-edge') : body

    return { body, ink: look.glow > 0 ? mix(body, ink, 0.6) : ink, edge, font: this.dieFont(), weight: look.weight }
  }

  private repaint(die: Die): void {
    let other = 0
    const faces: FacePaint[] = die.polyhedron.faces.map((_, index) => {
      if (index === die.face) {
        return { label: die.spec.label, angle: die.angle }
      }

      const label = die.spec.others[other % Math.max(1, die.spec.others.length)] ?? { main: '' }
      other += 1
      return { label, angle: 0 }
    })
    const style = this.atlasStyle(die)
    const signature = JSON.stringify([faces, style])

    if (signature === die.painted) {
      return
    }

    die.painted = signature
    paintAtlas(die.canvas, die.polyhedron, faces, style)
    die.texture.needsUpdate = true

    if (die.maskCanvas && die.mask) {
      paintAtlas(die.maskCanvas, die.polyhedron, faces, { ...style, mask: true, edgeLevel: this.look.die.edge === 'lit' ? 0.5 : 0 })
      die.mask.needsUpdate = true
    }
  }

  private repaintAll(): void {
    for (const die of this.dice) {
      this.repaint(die)
    }
  }

  /** Repaints after a webfont arrives, since the first paint may have used a fallback. */
  refresh(): void {
    if (this.dice.length === 0) {
      return
    }

    this.clearStyleCache()
    this.floorPainted = ''

    for (const die of this.dice) {
      die.painted = ''
    }

    this.paintFloor()
    this.repaintAll()
    this.draw()
  }

  private applyRings(): void {
    this.dice.forEach((die, index) => {
      die.ring.visible = this.kept.has(index)
    })
  }

  private paintFloor(): void {
    const { floor, slots } = this.tray
    const look = this.look.floor
    const base = this.token('--table')
    const deep = this.token('--table-deep')
    const mark = this.token('--table-mark')
    const family = this.dieFont()
    const signature = JSON.stringify([this.layout, slots.length, this.dice.map((die) => die.spec.mark), look, base, deep, mark, family])

    // The cloth only changes with the lanes, their numbers, or the theme. A plain reroll leaves it alone.
    if (signature === this.floorPainted) {
      return
    }

    this.floorPainted = signature

    const halfWidth = floor[2][0] + FLOOR_MARGIN
    const depth = this.tray.nearZ - this.tray.farZ + FLOOR_MARGIN * 2
    const scale = Math.min(90, 1024 / (halfWidth * 2))
    const canvas = this.floorCanvas
    const pixelsWide = Math.round(halfWidth * 2 * scale)
    const pixelsDeep = Math.round(depth * scale)

    if (canvas.width !== pixelsWide || canvas.height !== pixelsDeep) {
      // A texture keeps the size it was first uploaded at, so a resized canvas needs a fresh one.
      canvas.width = pixelsWide
      canvas.height = pixelsDeep
      this.floorTexture.dispose()
      this.floorTexture = this.createFloorTexture()
      this.floor.material.map = this.floorTexture
    }

    const context = canvas.getContext('2d')

    if (!context) {
      return
    }

    const toX = (x: number) => (x + halfWidth) * scale
    const toY = (z: number) => (z - this.tray.farZ + FLOOR_MARGIN) * scale

    context.fillStyle = base
    context.fillRect(0, 0, canvas.width, canvas.height)

    if (look.pattern === 'grid') {
      context.strokeStyle = mark
      for (const [step, alpha] of [
        [0.5, 0.07],
        [2.5, 0.16],
      ] as const) {
        context.globalAlpha = alpha
        context.lineWidth = 1.2
        context.beginPath()
        for (let x = -Math.ceil(halfWidth / step) * step; x <= halfWidth; x += step) {
          context.moveTo(toX(x), 0)
          context.lineTo(toX(x), canvas.height)
        }
        for (let z = -Math.ceil(depth / step) * step; z <= depth; z += step) {
          context.moveTo(0, toY(z))
          context.lineTo(canvas.width, toY(z))
        }
        context.stroke()
      }
      context.globalAlpha = 1
    } else if (look.pattern === 'dots') {
      context.fillStyle = mix(base, '#ffffff', 0.09)
      const step = 0.32 * scale
      for (let y = step / 2; y < canvas.height; y += step) {
        for (let x = step / 2; x < canvas.width; x += step) {
          context.fillRect(x - 1.2, y - 1.2, 2.4, 2.4)
        }
      }
    } else if (look.pattern === 'pile') {
      // Brushed nap: long soft streaks where the pile lies in different directions.
      const highlight = mix(base, '#ffffff', 0.4)
      context.globalAlpha = 0.1
      for (let streak = 0; streak < 20; streak += 1) {
        const x = (((streak * 0.61803398875) % 1) + 0.05) * canvas.width
        const span = canvas.width * 0.14
        const gradient = context.createLinearGradient(x - span, 0, x + span, canvas.height)
        gradient.addColorStop(0, 'transparent')
        gradient.addColorStop(0.5, streak % 2 === 0 ? highlight : deep)
        gradient.addColorStop(1, 'transparent')
        context.fillStyle = gradient
        context.fillRect(0, 0, canvas.width, canvas.height)
      }
      context.globalAlpha = 1
    }

    // Lane markings, printed on the cloth where each die is meant to land.
    const laneWidth = 2.05 * scale
    const laneDepth = 2.1 * scale

    slots.forEach((slot, index) => {
      const x = toX(slot[0])
      const y = toY(slot[2])
      const left = x - laneWidth / 2
      const top = y - laneDepth / 2
      const text = this.dice[index]?.spec.mark ?? ''

      context.strokeStyle = mark
      context.fillStyle = mark
      context.lineWidth = 2

      if (look.marks === 'dial') {
        // A dial printed on the felt. Leave a break in the scale for the lane number.
        const radius = laneWidth / 2
        context.globalAlpha = 0.33
        context.beginPath()
        context.arc(x, y, radius, -Math.PI * 0.43, Math.PI * 1.43)
        context.stroke()
        context.beginPath()
        for (let tick = 1; tick < 32; tick += 1) {
          const angle = (tick * Math.PI) / 16
          const outer = radius + (tick % 4 === 0 ? 0.13 : 0.066) * scale
          context.moveTo(x + Math.sin(angle) * radius, y - Math.cos(angle) * radius)
          context.lineTo(x + Math.sin(angle) * outer, y - Math.cos(angle) * outer)
        }
        context.stroke()
      } else if (look.marks === 'ruled') {
        context.globalAlpha = 0.42
        context.lineWidth = 1.4
        context.beginPath()
        context.roundRect(left, top, laneWidth, laneDepth, 8)
        context.roundRect(left + 5, top + 5, laneWidth - 10, laneDepth - 10, 5)
        context.stroke()
      } else if (look.marks === 'ticks') {
        context.globalAlpha = 0.75
        context.lineWidth = 1.6
        const tick = 16
        context.beginPath()
        for (const [cx, cy, dx, dy] of [
          [left, top, 1, 1],
          [left + laneWidth, top, -1, 1],
          [left, top + laneDepth, 1, -1],
          [left + laneWidth, top + laneDepth, -1, -1],
        ] as const) {
          context.moveTo(cx + dx * tick, cy)
          context.lineTo(cx, cy)
          context.lineTo(cx, cy + dy * tick)
        }
        context.moveTo(x - 6, y)
        context.lineTo(x + 6, y)
        context.moveTo(x, y - 6)
        context.lineTo(x, y + 6)
        context.stroke()
      } else {
        context.globalAlpha = 1
        context.fillStyle = deep
        context.beginPath()
        context.roundRect(left, top, laneWidth, laneDepth, 11)
        context.fill()
        context.fillStyle = mark
      }

      if (text) {
        context.globalAlpha = look.marks === 'ticks' ? 0.8 : 0.5
        context.font = `${look.marks === 'wells' ? 800 : 600} ${Math.round(0.34 * scale)}px ${family}`
        if (look.marks === 'dial') {
          context.textAlign = 'center'
          context.textBaseline = 'middle'
          context.fillText(text, x, top)
        } else {
          context.textAlign = 'left'
          context.textBaseline = 'alphabetic'
          context.fillText(text, left + 11, top + laneDepth - 11)
        }
      }

      context.globalAlpha = 1
    })

    // The light falls off toward the walls.
    const shade = context.createRadialGradient(canvas.width / 2, canvas.height * 0.45, canvas.height * 0.2, canvas.width / 2, canvas.height * 0.5, canvas.width * 0.62)
    shade.addColorStop(0, 'transparent')
    shade.addColorStop(1, deep)
    context.globalAlpha = 0.85
    context.fillStyle = shade
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.globalAlpha = 1

    this.grain.repeat.set(halfWidth * 2 * 1.4, depth * 1.4)
    this.floorTexture.needsUpdate = true
  }

  private finishRecording(): void {
    if (!this.recording) {
      return
    }

    this.recording = null

    for (const die of this.dice) {
      die.restAt = 0
      this.placeMesh(die, die.pose.position, die.pose.orientation)
    }

    this.shadowDirty = true
  }

  private run(): void {
    if (this.frame === 0 && !this.disposed) {
      this.frame = requestAnimationFrame(this.tick)
    }
  }

  private draw(): void {
    if (this.disposed) {
      return
    }

    if (this.shadowDirty) {
      this.renderer.shadowMap.needsUpdate = true
      this.shadowDirty = false
    }

    this.renderer.render(this.scene, this.camera)
  }

  private readonly scratchA = new Quaternion()
  private readonly scratchB = new Quaternion()

  private readonly tick = (now: number): void => {
    this.frame = 0
    let busy = false

    if (this.recording) {
      const result = this.recording
      const elapsed = (now - this.recordingStart) / 1000
      const at = Math.min(result.frameCount - 1, Math.max(0, elapsed / result.step))
      const from = Math.floor(at)
      const to = Math.min(result.frameCount - 1, from + 1)
      const blend = at - from
      const stride = this.dice.length * 7
      let landed = false

      this.dice.forEach((die, index) => {
        const a = from * stride + index * 7
        const b = to * stride + index * 7
        const frames = result.frames

        die.mesh.position.set(
          frames[a]! + (frames[b]! - frames[a]!) * blend,
          frames[a + 1]! + (frames[b + 1]! - frames[a + 1]!) * blend,
          frames[a + 2]! + (frames[b + 2]! - frames[a + 2]!) * blend,
        )
        this.scratchA.set(frames[a + 3]!, frames[a + 4]!, frames[a + 5]!, frames[a + 6]!)
        this.scratchB.set(frames[b + 3]!, frames[b + 4]!, frames[b + 5]!, frames[b + 6]!)
        die.mesh.quaternion.slerpQuaternions(this.scratchA, this.scratchB, blend)

        if (die.restAt > 0 && elapsed >= die.restAt) {
          die.restAt = 0
          landed = true
        }
      })

      this.shadowDirty = true

      if (landed) {
        this.reportLandings()
      }

      if (elapsed >= result.duration) {
        this.finishRecording()
        this.reportLandings()
      } else {
        busy = true
      }
    }

    this.dice.forEach((die, index) => {
      const target = index === this.active ? 1 : index === this.hovered ? 0.4 : 0
      die.lit += (target - die.lit) * 0.22

      if (Math.abs(target - die.lit) > 0.01) {
        busy = true
      } else {
        die.lit = target
      }

      if (this.look.die.glow > 0) {
        die.mesh.material.emissiveIntensity = this.look.die.glow * (1 + die.lit * 1.4)
      } else {
        die.mesh.material.emissiveIntensity = die.lit * 0.34
      }

      const hop = die.hopAt > 0 ? (now - die.hopAt) / 1000 / HOP_SECONDS : 1

      if (hop < 1 && !this.recording) {
        const lift = Math.sin(Math.PI * hop) * 0.55 * (1 - hop * 0.35)
        this.placeMesh(die, die.pose.position, die.pose.orientation, lift)
        this.shadowDirty = true
        busy = true
      } else if (die.hopAt > 0 && !this.recording) {
        die.hopAt = 0
        this.placeMesh(die, die.pose.position, die.pose.orientation)
        this.shadowDirty = true
      }
    })

    this.draw()

    if (busy) {
      this.run()
    }
  }

  private reportLandings(): void {
    this.events.onLanded(this.dice.map((die) => die.restAt === 0))
  }

  private readonly pointer = new Vector2()

  private pick(event: MouseEvent): number {
    const bounds = this.canvas.getBoundingClientRect()
    this.pointer.set(((event.clientX - bounds.left) / bounds.width) * 2 - 1, -((event.clientY - bounds.top) / bounds.height) * 2 + 1)
    this.raycaster.setFromCamera(this.pointer, this.camera)
    const [hit] = this.raycaster.intersectObjects(this.dieMeshes, false)
    return hit ? this.dice.indexOf(hit.object.userData.die as Die) : -1
  }

  private readonly handleMove = (event: PointerEvent): void => {
    const index = this.recording ? -1 : this.pick(event)

    if (index !== this.hovered) {
      this.hovered = index
      this.canvas.style.cursor = index >= 0 ? 'pointer' : ''
      this.run()
    }
  }

  private readonly handleLeave = (): void => {
    if (this.hovered !== -1) {
      this.hovered = -1
      this.canvas.style.cursor = ''
      this.run()
    }
  }

  /** A phone can take the GPU away from a background tab. Ask for it back, then redraw everything. */
  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault()
  }

  private readonly handleContextRestored = (): void => {
    this.shadowDirty = true
    this.refresh()
  }

  private readonly handleClick = (event: MouseEvent): void => {
    const index = this.pick(event)

    if (index >= 0) {
      this.hop(index)
      this.events.onPress(index)
    }
  }
}
