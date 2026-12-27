import type { GlassView, Rgb, GlassEngine } from './glass-types'
import type { GlassLayerProps, GlassOptics } from './layer-options'
import type { Spring } from './glass-motion'
import { drawAround } from './dom-snapshot'
import { createPage, paintPage } from './backdrop'
import { BUD, DESIGN_HEIGHT, PULL, SPRINGS, clamp, cohesionSoftness, lerp, mixRgb, smooth, stepSpring, surfaceColorOf } from './glass-motion'

/** Size of the hover/press response. Matches the kit's Button. */
const PRESS_SCALE = 1.08
const HOVER_SCALE = 1.04
const HOVER_GROW = 0.08
const MAX_GROW_PX = 6
/** Gap between the separated droplet and the body, as a share of the height. */
const DROPLET_GAP = 0.25
/** A pulse: the glass swells as if hovered and pressed for this long (seconds, unless `pulseHold` says otherwise), then lets go. */
const PULSE = 0.16
/** A droplet melting in: the glass nods once it is this far in (0–1 of the way out). */
const NOD_AT = 0.15
/** Already hovered, its hover swell is at rest: the pulse pushes its width and height instead (per second). */
const PULSE_KICK = { x: 24, y: 20 }
/**
 * During a pulse the content stretches with the glass, each way by this much of what the pulse
 * adds to the glass's swell that way (`--glass-bend`). It comes in and fades at these rates (per second).
 * Held swollen, the content does not stay stretched: it evens out at `even`, and as the glass
 * lets go it follows at `back` (per second).
 */
const PULSE_BEND = { amount: 0.5, in: 30, out: 5, even: 4, back: 12 }

/**
 * Glass that grows frame by frame (`slack`: an accordion's tile opening) would get a canvas of a
 * new size on every one of those frames: a new backing store, new textures, and a box for the
 * page to lay out again. Its canvas grows by this many px at a time instead, upwards: the rows
 * it has to spare lie above the glass, clear. (Room above the start of a page is never scrolled
 * to, and the glass keeps its place from the canvas's bottom, where its pictures are anchored:
 * it is drawn the same to the pixel.)
 */
const GROW = 24
/**
 * Glass that grows sideways too (room beside it in its picture: an accordion's pill opening into
 * its card) keeps its canvas's width to steps of this many px, the same way: the columns it has
 * to spare lie past the glass's right edge, clear, and the glass keeps its place from the
 * canvas's left. Glass that never changes width has no use for them (`slack.fixedWidth`), and
 * they are in the way where it stands at the edge of a screen: iOS counts what reaches past the
 * right edge of the viewport into the page's width, even from glass that is pinned to it (a
 * toast), and the whole page can then be dragged sideways.
 */
const GROW_WIDE = 128


interface Surface {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  host: HTMLElement
  engine: GlassEngine
  clear: boolean
  live: boolean
  swell: boolean
  pull: boolean
  backdrop?: string
  except?: string
  roomX: number
  roomY: number
  fixedWidth: boolean
  dropletRef: {current: NonNullable<GlassLayerProps['droplet']>}
  tuneRef: {current: {tint:number; blur:number; optics?:GlassOptics;restHeight?:number}}
  pulseHoldRef: {current: number | undefined}
}

export function createSurface(options:Surface) {
  const {canvas, ctx, host, engine, clear, live, swell, pull, backdrop, except} = options
  const {roomX, roomY, fixedWidth, dropletRef, tuneRef, pulseHoldRef} = options
  let w = 0
  let h = 0
  let hasDroplet = false
  /** The host's own corner radius in px; null = a pill. */
  let corner: number | null = null
  /** Its four corners where they differ (top left, top right, bottom right, bottom left), in px; null = all `corner`. */
  let corners: [number, number, number, number] | null = null
  let surface: Rgb = [1, 1, 1]
  // Colours come from the host's own CSS (rest, hover, selected…) and cross-fade.
  let color: [Rgb, Rgb] = [
    [1, 1, 1],
    [1, 1, 1],
  ]
  let border: [Rgb, Rgb] | null = null
  /** Clear glass: opacity of the optional rim line (GlassOptics). */
  let borderAlpha = 1
  /** Clear glass: the optional outline on its very edge (GlassOptics). */
  let outline: { color: Rgb; alpha: number } | null = null
  /** Clear glass: the tint ended up dark (optics.dark applies). */
  let darkGlass = false
  let colorT = 1
  let unpaintable = false
  let sampled = false
  let pressed = false
  let hovered = false
  let ready = false
  const page = createPage()
  const press: Spring = { x: 0, v: 0 }
  const growX: Spring = { x: 0, v: 0 }
  const growY: Spring = { x: 0, v: 0 }
  const scale: Spring = { x: 1, v: 0 }
  const drop: Spring = { x: 0, v: 0 }
  // A row of droplets (more than one `data-glass-drop`): where each one rests, from the host's
  // centre, and its radius; how far the body pulls back for them; one spring each, and the
  // seconds since they were let out (BUD).
  let buds: { x: number; y: number; r: number; el: HTMLElement }[] = []
  /** What each droplet's element was last told (see `ride`). */
  const rode: string[] = []
  // A droplet's own element rides with it: where it is from its place, its size, how far out it is.
  const ride = (i: number, dx: number, size: number, out: number) => {
    const key = `${dx.toFixed(1)}|${size.toFixed(3)}|${out.toFixed(3)}`
    if (rode[i] === key) return
    rode[i] = key
    const style = buds[i]?.el.style
    if (!style) return
    style.setProperty('--glass-drop-x', `${dx.toFixed(1)}px`)
    style.setProperty('--glass-drop-size', size.toFixed(3))
    style.setProperty('--glass-drop-out', out.toFixed(3))
  }
  let budPull = 0
  let budClock = 0
  const budSprings: Spring[] = []
  /** How much the droplet is on its way in (0–1), eased: the bridge is held flat then (see the lens). */
  let closing = 0
  // A pulse: seconds of its swell left, and how much the content bends with it (0–1).
  let settle = 0
  /** A nod: seconds left of a hover's swell alone (the droplet splitting off or melting in). */
  let nod = 0
  /** A nod asked for while the droplet is still on its way in: it plays once the two are one body. */
  let nodDue = false
  const playNod = () => {
    nodDue = false
    // Hovered, the hover swell is at rest already: its springs are pushed instead (a pulse's push).
    if (hovered) {
      growX.v += PULSE_KICK.x
      growY.v += PULSE_KICK.y
    } else nod = PULSE
  }
  let bend = 0
  /** The swell the glass is settling at (0–1, eased): the content bends by what is beyond it, so it is even once the glass holds still. */
  let bendFrom = 0
  let bent = ''
  /** What this canvas carries to undo a pull's stretch of the host: its `scale`, and the point it is taken about. */
  let unstretched = ''
  let unstretchedAt = ''
  const setBend = (next: string) => {
    if (bent === next) return
    bent = next
    if (next) host.style.setProperty('--glass-bend', next)
    else host.style.removeProperty('--glass-bend')
  }
  const maxScale = () => 1 + (2 * MAX_GROW_PX) / Math.max(w, 1)
  const view: GlassView = {
    canvas,
    ctx,
    dirty: true,
    visible: false,
    // What this glass is, for the light of a press (see GLOW in engine.ts): one that swells is a
    // button and takes the flash of a press; one that holds still (a card) is a surface.
    button: swell,
    // A button is pulled after the pointer that holds it (PULL); glass that holds still (a card) is not.
    pull: pull && swell,
    grow: 1,
    step: (dt, still) => {
      if (still) {
        press.x = growX.x = growY.x = press.v = growX.v = growY.v = 0
        drop.x = hasDroplet && dropletRef.current === 'apart' ? 1 : 0
        drop.v = 0
        for (const b of budSprings) {
          b.x = drop.x
          b.v = 0
        }
        closing = drop.x ? 0 : 1
        bendFrom = hovered ? 1 : 0
        settle = nod = bend = 0
        nodDue = false
        setBend('')
        scale.x = 1
        view.grow = 1
        if (colorT !== 1) view.dirty = true
        colorT = 1
        return false
      }
      const greeting = settle > 0
      settle = Math.max(0, settle - dt)
      const nodding = nod > 0
      nod = Math.max(0, nod - dt)
      const hov = hovered || greeting || nodding ? 1 : 0
      // A pulse swells the glass as a press does, on top of the hover.
      // (A pointer that holds the glass to pull it keeps it pressed outside it too.)
      const down = pressed || (swell && view.held === true) || greeting
      const target = down ? Math.min(PRESS_SCALE, maxScale()) : hov ? Math.min(HOVER_SCALE, maxScale()) : 1
      const a = stepSpring(press, down ? 1 : 0, SPRINGS.press, dt)
      const b = stepSpring(growX, hov, SPRINGS.hoverX, dt)
      const c = stepSpring(growY, hov, SPRINGS.hoverY, dt)
      const d = stepSpring(scale, target, SPRINGS.press, dt)
      const apart = dropletRef.current === 'apart' && view.visible && !pressed
      const row = buds.length > 0
      let e = hasDroplet ? stepSpring(drop, apart ? 1 : 0, row ? (apart ? SPRINGS.budBody : SPRINGS.budIn) : apart ? SPRINGS.dropletOut : SPRINGS.dropletIn, dt) : false
      // The row: the body pulls back first, then the droplets come out, one a moment after the other.
      budClock = row && apart ? budClock + dt : 0
      for (let i = 0; i < buds.length; i++) {
        const out = apart && budClock >= BUD.wait + (i ? BUD.lead + (i - 1) * BUD.stagger : 0)
        if (stepSpring((budSprings[i] ??= { x: 0, v: 0 }), out ? 1 : 0, out ? SPRINGS.budOut : SPRINGS.budIn, dt) || (apart && !out)) e = true
      }
      closing = clamp(closing + (apart ? -1 : 1) * dt * 12)
      if (nodDue && (apart || drop.x < NOD_AT)) playNod()
      // The content follows the glass while the pulse lasts, and lets go as it settles.
      bend = clamp(bend + ((greeting ? 1 : 0) - bend) * Math.min(1, dt * (greeting ? PULSE_BEND.in : PULSE_BEND.out)))
      if (!greeting && bend < 0.004) bend = 0
      bendFrom = clamp(bendFrom + (hov - bendFrom) * Math.min(1, dt * (hov > bendFrom ? PULSE_BEND.even : PULSE_BEND.back)))
      const by = bend * PULSE_BEND.amount * 2 * HOVER_GROW
      setBend(bend ? `${(1 + (by * (growX.x - bendFrom) * h) / Math.max(w, 1)).toFixed(4)} ${(1 + by * (growY.x - bendFrom)).toFixed(4)}` : '')
      // The engine writes the host's scale: this, times the stretch of a pull.
      view.grow = scale.x
      const fading = 1 - colorT > 0.004
      colorT = fading ? colorT + (1 - colorT) * Math.min(1, dt * 14) : 1
      return a || b || c || d || e || greeting || nodding || nodDue || bend > 0 || fading || (clear && live && view.visible)
    },
    lens: (refresh) => {
      if (refresh) {
        w = host.offsetWidth
        h = host.offsetHeight
        // The glass takes the host's corners (`rounded-lg`); round enough is a pill.
        const style = getComputedStyle(host)
        const pxOf = (rounding: string) => (rounding.endsWith('%') ? (Math.min(w, h) * parseFloat(rounding)) / 100 : parseFloat(rounding) || 0)
        const px = pxOf(style.borderTopLeftRadius)
        corner = px >= Math.min(w, h) / 2 - 0.5 ? null : px
        // A host whose corners differ (`rounded-t-2xl`) keeps each its own.
        const four: [number, number, number, number] = [px, pxOf(style.borderTopRightRadius), pxOf(style.borderBottomRightRadius), pxOf(style.borderBottomLeftRadius)]
        corners = corner !== null && four.some((r) => Math.abs(r - px) > 0.01) ? four : null
        // The droplet: a direct child marked `data-glass-drop`, laid out by its owner at the end.
        const had = hasDroplet
        const marked = dropletRef.current === 'none' ? [] : ([...host.children].filter((c) => c.hasAttribute('data-glass-drop')) as HTMLElement[])
        hasDroplet = marked.length > 0
        // More than one is a row (BUD): each rests where its own element is laid out, the nearest first.
        buds =
          marked.length > 1
            ? marked
                .map((el) => ({ x: el.offsetLeft + host.clientLeft + el.offsetWidth / 2 - w / 2, y: el.offsetTop + host.clientTop + el.offsetHeight / 2 - h / 2, r: el.offsetWidth / 2, el }))
                .sort((a, b) => a.x - b.x)
                .slice(0, 4)
            : []
        // The body ends as far before the first droplet as the droplets are from each other.
        rode.length = 0
        const [first, second] = buds
        budPull = 0
        if (first && second) {
          const gap = Math.max(0, second.x - second.r - first.x - first.r)
          budPull = Math.max(0, w / 2 - (first.x - first.r - gap))
        }
        if (hasDroplet !== had) engine.wake()
        const s = engine.resolveColor(surfaceColorOf(host.parentElement))
        surface = [s[0], s[1], s[2]]
        if (clear) {
          const o = tuneRef.current.optics
          const luminance = 0.2126 * surface[0] + 0.7152 * surface[1] + 0.0722 * surface[2]
          // Yours first; on a dark page, the dark glass's own colour before plain black.
          const custom = o?.tintColor || getComputedStyle(host).getPropertyValue('--glass-tint').trim() || (luminance > 0.5 ? '' : (o?.dark?.tintColor ?? ''))
          const t = custom ? engine.resolveColor(custom) : null
          const tc: Rgb = t ? [t[0], t[1], t[2]] : luminance > 0.5 ? [1, 1, 1] : [0, 0, 0]
          // Light or dark glass: lets the host pick a readable text colour (data-[glass-tone=…]:).
          const tone = 0.2126 * tc[0] + 0.7152 * tc[1] + 0.0722 * tc[2] > 0.5 ? 'light' : 'dark'
          if (host.dataset.glassTone !== tone) host.dataset.glassTone = tone
          darkGlass = tone === 'dark'
          color = [tc, tc]
          // An optional line just inside the rim.
          const line = darkGlass ? { ...o, ...o?.dark } : o
          const bc = line?.borderColor && (line.borderAlpha ?? 0) > 0 ? engine.resolveColor(line.borderColor) : null
          border = bc ? [[bc[0], bc[1], bc[2]], [bc[0], bc[1], bc[2]]] : null
          borderAlpha = bc ? clamp((line?.borderAlpha ?? 0) * bc[3]) : 1
          const oc = (line?.outlineAlpha ?? 0) > 0 ? engine.resolveColor(line?.outlineColor || '#000000') : null
          outline = oc ? { color: [oc[0], oc[1], oc[2]], alpha: clamp((line?.outlineAlpha ?? 0) * oc[3]) } : null
          colorT = 1
          sampled = true
        } else {
          // Read the host's own fill and border with the glass briefly lifted.
          const had = 'glassReady' in host.dataset
          const transition = host.style.transition
          host.style.transition = 'none'
          if (had) delete host.dataset.glassReady
          const st = getComputedStyle(host)
          const fill = engine.resolveColor(st.backgroundColor)
          const bw = st.borderTopStyle === 'solid' ? parseFloat(st.borderTopWidth) || 0 : 0
          const bc = engine.resolveColor(st.borderTopColor)
          const cannot = st.backgroundImage !== 'none' || (st.borderTopStyle !== 'solid' && st.borderTopStyle !== 'none')
          if (had) {
            host.dataset.glassReady = ''
            void getComputedStyle(host).backgroundColor
          }
          host.style.transition = transition
          const next = mixRgb(surface, [fill[0], fill[1], fill[2]], fill[3])
          const nextBorder: Rgb | null = bw > 0 && bc[3] > 0.02 ? mixRgb(next, [bc[0], bc[1], bc[2]], bc[3]) : null
          unpaintable = cannot || (fill[3] < 0.02 && !nextBorder)
          const now = sampled ? mixRgb(color[0], color[1], colorT) : next
          const nowBorder = sampled && border ? mixRgb(border[0], border[1], colorT) : (nextBorder ?? next)
          const changed = sampled && (now.some((v, i) => Math.abs(v - (next[i] ?? v)) > 0.004) || !!border !== !!nextBorder)
          color = [now, next]
          border = nextBorder ? [nowBorder, nextBorder] : null
          colorT = changed ? 0 : 1
          sampled = true
          if (changed) engine.wake()
        }
      }
      if (w < 2 || h < 2) return null
      if (unpaintable) {
        if (ready) {
          ready = false
          delete host.dataset.glassReady
        }
        return null
      }
      // The host itself is scaled; the glass inside the canvas is divided by that scale.
      const p = clamp(press.x, -0.12, 1.15)
      const s = Math.max(0.5, scale.x)
      const k = lerp(1, Math.min(PRESS_SCALE, maxScale()), p) / s
      const grow = (h * HOVER_GROW) / s
      const row = buds.length > 0
      const t = hasDroplet ? clamp(drop.x, 0, row ? 1.2 : 1.06) : 0
      const pull = row ? budPull * t : h * (1 + DROPLET_GAP) * t
      // The glass is shaded for this height: its own, or the one it has at rest (`restHeight`).
      const sh = Math.max(1, tuneRef.current.restHeight ?? h)
      const hy = (h / 2) * k + grow * growY.x
      // Swollen, the droplet's end sits a little off the body's. It joins it as the two
      // become one, or the end would jump when the droplet goes (the spring's last
      // ripple brings it back for a moment).
      const dropX = (w / 2 - h / 2) * k + grow * lerp(growX.x - growY.x, growX.x * 0.5, smooth(0, 0.15, t))
      // The canvas keeps 8px beside the glass and 10px above it, and more whenever the glass
      // swells past that (a push while it is already swollen): its end is never cut off.
      // A row's droplets rest inside the host; the canvas keeps room for the furthest one's swing past its place.
      const last = buds.at(-1)
      let swing = 0
      if (last) swing = Math.ceil((last.x - (w / 2 - budPull)) * BUD.overshoot) + 2
      const reach = Math.max((w / 2) * k + grow * growX.x, !row && t > 0.001 ? dropX + hy : 0)
      // A pull stretches the host. That stretch is undone on this canvas and drawn by the glass
      // itself: it stays a pill with round ends, as long and as thin as the pull makes it, and
      // bends what really lies behind it (not a picture of it, pulled out of shape with the host).
      const px = view.pulled?.sx ?? 1
      const py = view.pulled?.sy ?? 1
      // Room for the longest a pull can make it, taken once: a canvas that changed size on
      // every frame of a pull would be painted from scratch each time.
      const most = px === 1 && py === 1 ? 0 : Math.max(w, h) <= PULL.smallUntil ? PULL.smallStretchMax : PULL.stretchMax
      // A button also keeps room for its side of a bridge to glass it melts into (COHESION).
      const melt = swell ? Math.ceil(cohesionSoftness(h) / 4) + 3 : 0
      // A drop shadow tuned softer or further than the kit's own (GlassOptics) needs more room
      // below and beside the glass; the kit's own keeps the room it always had.
      const tuned = tuneRef.current.optics
      const cast = (tuned?.shadow ?? 1) > 0
      const softly = (swell ? 34 : 34 * 0.6) * Math.max(0.05, tuned?.shadowSoftness ?? 1) * 1.5
      const below = ((swell ? 22 : 22 * 0.5) * Math.max(0, tuned?.shadowOffset ?? 1) * 1.6 + softly) / DESIGN_HEIGHT
      const beside = cast && (tuned?.shadowSoftness ?? 1) > 1 ? Math.ceil((sh * softly) / DESIGN_HEIGHT) + 8 : 0
      // A bezel (see GlassOptics.bendMode): its bevel's width and the pull at the very edge, in px.
      const bevelWidth = tuned?.bendMode !== 'bezel' ? 0 : tuned.bendDepth === undefined ? Math.min(0.3 * Math.min(w, h), 36) : (clamp(tuned.bendDepth) * Math.min(w, h)) / 2
      const bezel = bevelWidth > 0 ? { depth: bevelWidth, bend: (tuned?.refraction ?? 2) * 0.5 * bevelWidth, zoom: tuned?.zoom, split: 0.2 * Math.max(0, tuned?.dispersion ?? 0.6), shine: tuned?.rimShine } : undefined
      // (One that bends the other way reads the page past its own edge: room for that.)
      const outward = bezel && bezel.bend < 0 ? Math.ceil(-bezel.bend) + 2 : 0
      const padX = Math.max(8, Math.ceil(reach * (1 + most) - w / 2 + 2), melt, swing, beside, outward)
      const above = Math.max(10, Math.ceil(hy * (1 + most) - h / 2 + 2), melt, Math.ceil(beside / 3), outward)
      // Below the glass the canvas keeps room for its drop shadow. Glass that casts none (a card:
      // its shadow is CSS) needs no more there than above it, and a canvas that much smaller is
      // that much less to paint, upload, shade and copy on every frame.
      const padBottom = Math.max(!cast ? above : Math.round(sh * Math.max(0.8, below + 0.08) + 4) + (beside ? 8 : 0), outward)
      // Glass that grows keeps its canvas to steps of GROW: the rest of a step is spare room above it.
      const padTop = above + (roomX > 0 || roomY > 0 ? (GROW - ((Math.ceil(h) + above + padBottom) % GROW)) % GROW : 0)
      // Glass that grows sideways keeps its canvas's width to steps of GROW_WIDE: the rest of a step is spare room past its right edge.
      const spare = roomX > 0 && !fixedWidth ? (GROW_WIDE - ((Math.ceil(w) + 2 * padX) % GROW_WIDE)) % GROW_WIDE : 0
      const origin = `${padX + w / 2}px ${padTop + h / 2}px`
      const undo = px === 1 && py === 1 ? '' : `${(1 / px).toFixed(6)} ${(1 / py).toFixed(6)}`
      if (undo !== unstretched || (undo && origin !== unstretchedAt)) {
        canvas.style.transformOrigin = unstretchedAt = origin
        canvas.style.scale = unstretched = undo
      }
      const rect = host.getBoundingClientRect()
      const pc = clamp(press.x)
      const unit = sh / DESIGN_HEIGHT
      const bevel = lerp(DESIGN_HEIGHT * 0.42, 62, pc)
      // Square corners swell with the glass.
      const radius = corner === null ? 999 : corner * (hy / (h / 2))
      const each = corners ? (corners.map((r) => r * (hy / (h / 2))) as [number, number, number, number]) : undefined
      const { tint, blur, optics: o } = tuneRef.current
      // The engine scales the shadow with the light too; divide it back out, so they tune apart.
      const strength = Math.max(clamp(o?.light ?? 1, 0, 3), 1e-4)
      // The gooey bridge opens as the droplet leaves and closes once it has snapped.
      const bridge = h * 0.34 * py * smooth(0, 0.15, t) * (1 - smooth(0.8, 1, t))
      // On its way in, the droplet ends up inside the body's end, and a bridge that soft would
      // swell that end past the body (it grew, then shrank as the droplet went). There the
      // bridge only fills the dip between the two: the end stays as tall as the rest.
      const dip = Math.hypot(hy * py, (pull * k * px) / 2) - hy * py
      // A row: the first droplet swells where it belongs, as the body's end passes it; the others
      // leave its far side, small, and grow on the way to their own places. Their elements ride along.
      const droplets = !row
        ? undefined
        : buds.flatMap((b, i) => {
            const d = Math.min(budSprings[i]?.x ?? 0, 1 + BUD.overshoot)
            const size = lerp(BUD.seed, 1, smooth(0, Math.min(1, BUD.grown + i * BUD.grownStep), d))
            const x = lerp(lerp(buds[0]?.x ?? b.x, b.x, clamp(BUD.from)), b.x, d)
            ride(i, x - b.x, size, clamp(d))
            if (d <= 0.001) return []
            const soft = sh * BUD.softness * smooth(0, 0.15, d) * (1 - smooth(0.8, 1, d))
            // On its way in a droplet is let go of sooner: its bridge would swell the body's end.
            return [{ x, y: b.y, r: b.r * size, k: soft * (1 - 0.6 * closing) }]
          })
      return {
        // The canvas is placed against the padding box; the glass is measured on the border box.
        left: -padX - host.clientLeft,
        top: -padTop - host.clientTop,
        width: w + 2 * padX + spare,
        height: h + padTop + padBottom,
        unit,
        cx: padX + w / 2,
        cy: padTop + h / 2,
        hx: ((w / 2 - pull / 2) * k + grow * growX.x) * px,
        hy: hy * py,
        radius,
        corners: each,
        bodyX: (-pull / 2) * k * px,
        droplets,
        droplet:
          !row && t > 0.001
            ? {
                x: dropX * px,
                r: hy * py,
                k: lerp(bridge, Math.min(bridge, 4 * dip), closing),
              }
            : undefined,
        // Shading bands deeper than a square corner would meet in diagonal seams: the bevel
        // stays within the corner, and the bend keeps the depth it has on a pill.
        bevel: (corner === null ? bevel : Math.min(bevel, (radius / unit) * 1.2)) * Math.max(0.05, o?.bevel ?? 1),
        band: corner === null || hasDroplet ? undefined : bevel * 0.35 * Math.max(0.05, o?.bendDepth ?? 1),
        shadow: (0.12 * lerp(0.55, 1, pc) * Math.max(0, o?.shadow ?? 1)) / strength,
        shadowSoftness: 34 * lerp(0.6, 1, pc) * Math.max(0.05, o?.shadowSoftness ?? 1),
        shadowOffset: 22 * lerp(0.5, 1, pc) * Math.max(0, o?.shadowOffset ?? 1),
        shadowFlush: o?.shadowFlush,
        strength,
        tune: o && {
          rim: o.rim,
          rimWidth: o.rimWidth,
          fresnel: o.fresnel,
          inner: o.inner,
          reflection: o.reflection,
          caustic: o.caustic,
          mirror: o.mirror,
          bendCurve: o.bendCurve,
          bendDepth: o.bendDepth,
          saturation: o.saturation,
          frostEdge: o.frostEdge,
        },
        color: mixRgb(color[0], color[1], colorT),
        border: border ? mixRgb(border[0], border[1], colorT) : undefined,
        borderAlpha: clear ? borderAlpha : undefined,
        borderWidth: clear ? o?.borderWidth : undefined,
        outline: clear && outline ? { ...outline, width: Math.max(0, o?.outlineWidth ?? 1) } : undefined,
        surface,
        edgeClear: 0.2,
        cursorLight: o?.cursorLight ?? true,
        pointerLight: true,
        // What the rim of clear glass mirrors: the page around it. Tinted glass mirrors nothing.
        reflection: !clear ? undefined : {
          height: sh,
          live,
          paint: (around, reach) => {
            const r = host.getBoundingClientRect()
            const box = { left: r.left + (r.width - w) / 2 - padX, top: r.top + (r.height - h) / 2 - padTop, width: w + 2 * padX + spare, height: h + padTop + padBottom }
            drawAround(around, (backdrop ? host.closest(backdrop) : null) ?? document.body, box, reach, {
              skip: (el) => el === host || el.hasAttribute('data-glass-skip') || (!!except && el.matches(except)),
              onStale: dirty,
            })
          },
        },
        refraction: clear
          ? {
              paint: (back) => paintPage(back, {
                page, host, view, engine, backdrop, except, live, roomX, roomY,
                w, h, surface, padX, padTop, padBottom, spare,
              }),
              refract: lerp(44, 37, pc) * Math.max(0, o?.refraction ?? 1),
              magnify: Math.max(0, o?.magnify ?? 0),
              dispersion: Math.max(0, o?.dispersion ?? 0.12),
              blurCenter: Math.max(0, o?.clearBlur ?? 0.35),
              blurEdge: Math.max(0, o?.clearBlurEdge ?? 2.2),
              frost: clamp(darkGlass ? (o?.dark?.tint ?? tint) : tint),
              blur,
              blurMix: o?.frostMix,
              radial: o?.bendMode === 'radial' ? 0.065 * Math.max(0, o?.refraction ?? 1) : undefined,
              bezel,
            }
          : undefined,
        screenX: rect.left + rect.width / 2,
        screenY: rect.top + rect.height / 2,
        // The host's scale on screen (its own and its ancestors'), without a pull's stretch, which the canvas undoes.
        scale: rect.width / Math.max(w * px, 1e-3),
      }
    },
    drawn: () => {
      if (ready) return
      ready = true
      host.dataset.glassReady = ''
    },
    lost: () => {
      delete host.dataset.glassReady
      view.grow = 1
    },
  }

  const isDisabled = () => host.matches(":disabled, [aria-disabled='true']")
  const dirty = () => {
    view.dirty = true
    engine.wake()
  }
  // The nod: a hover's swell alone, for PULSE seconds. A droplet melting in swells once it is
  // in: pushed while it is still out, its end would stick out past the body's.
  const playChange = () => {
    if (!swell || host.matches(':disabled')) return
    if (hasDroplet && dropletRef.current === 'merged' && drop.x >= NOD_AT) nodDue = true
    else playNod()
    dirty()
  }
  // The pulse (see `pulse`): the glass swells as under a hover and a press at once, and lets
  // go. Hovered, its hover swell is at rest already: those springs are pushed, so it wobbles.
  const pulse = () => {
    if (!swell || host.matches(':disabled')) return
    if (hovered) {
      growX.v += PULSE_KICK.x
      growY.v += PULSE_KICK.y
    }
    settle = Math.max(0, pulseHoldRef.current ?? PULSE)
    // A button is lit as it swells, as by a press at its centre (the engine's rule, above GLOW).
    engine.light(view)
    dirty()
  }
  const onDown = () => {
    if (!swell || isDisabled()) return
    pressed = true
    engine.wake()
  }
  const onUp = () => {
    pressed = false
    engine.wake()
  }
  const onEnter = (e: PointerEvent) => {
    if (!swell || e.pointerType !== 'mouse' || isDisabled()) return
    hovered = true
    dirty()
  }
  const onLeave = () => {
    pressed = false
    hovered = false
    dirty()
  }
  const clearDrops = () => {
      for (const b of buds) for (const name of ['--glass-drop-x', '--glass-drop-size', '--glass-drop-out']) b.el.style.removeProperty(name)
  }
  return { view, page, dirty, playChange, pulse, onDown, onUp, onEnter, onLeave, clearDrops }
}
