import type { GlassView, GlassLens } from './glass-types'
import type { Spring } from './glass-motion'
import { stepSpring, GLOW, GLOW_SMALL, GLOW_BRIEF, LIGHT, PULL, rubberBand, lerp, clamp, smooth } from './glass-motion'

export type Interaction = ReturnType<typeof createInteraction>

export function createInteraction(wake:()=>void) {
  // Cursor light: shared, fades in on the first mouse move, out when the pointer leaves.
  const pointer = { x: 0, y: 0, active: false, moved: false, mix: 0 }

  // Pointer light (LIGHT). `beam` is the pointer that lights: where it is, what it is over
  // and which pointer is held (`id`, -1 = none).
  // Each lit view keeps its own light: how bright (a spring), where on the glass, and why.
  const beam = { x: 0, y: 0, over: null as EventTarget | null, id: -1 }
  type Lit = {
    glow: Spring
    /** The light's centre, relative to the lens centre (CSS px). */
    x: number
    y: number
    press: boolean
    key: boolean
    /** The glass's host takes no pointer events (a badge): the pointer only has to be over the glass. */
    free: boolean
    /** The body on screen, as last drawn: centre, half size and its shift from the lens centre. */
    sx: number
    sy: number
    hx: number
    hy: number
    bodyX: number
    /** A second box melted into the body (a surface that has opened), as last drawn: its centre from the lens centre, and its half size. */
    blob: { x: number; y: number; hx: number; hy: number } | null
    /** The press landed on that box: the light takes its size from it. */
    onBlob: boolean
  }
  const lights = new Map<GlassView, Lit>()
  const hostOf = (v: GlassView) => v.canvas.parentElement
  /** The pointer is on this glass: inside its body, and on its host (not on something lying over it). */
  const onBlob = (s: Lit) => !!s.blob && Math.abs(beam.x - (s.sx - s.bodyX + s.blob.x)) <= s.blob.hx && Math.abs(beam.y - (s.sy + s.blob.y)) <= s.blob.hy
  const under = (v: GlassView, s: Lit) => {
    if ((Math.abs(beam.x - s.sx) > s.hx || Math.abs(beam.y - s.sy) > s.hy) && !onBlob(s)) return false
    if (s.free) return true
    const host = hostOf(v)
    return !!host && beam.over instanceof Node && host.contains(beam.over) && !host.matches(':disabled, [data-disabled], [aria-disabled="true"]')
  }
  /** A press belongs to the innermost glass under it: a button on a card lights up, the card does not. */
  const innermost = (v: GlassView) => {
    const host = hostOf(v)
    for (const [other, s] of lights) {
      const inner = hostOf(other)
      if (other !== v && !s.free && other.visible && host && inner && inner !== host && host.contains(inner) && under(other, s)) return false
    }
    return true
  }
  /** Advances a view's light; true while it still changes. */
  const stepLight = (v: GlassView, dt: number, still: boolean) => {
    const s = lights.get(v)
    if (!s) return false
    const held = s.press || s.key
    const target = LIGHT.on && held ? LIGHT.press : 0
    if (still) {
      const changed = s.glow.x !== target
      s.glow.x = target
      s.glow.v = 0
      return changed
    }
    return stepSpring(s.glow, target, held ? { omega: (2 * Math.PI) / Math.max(LIGHT.rise, 0.01), zeta: clamp(1 - LIGHT.riseBounce, 0.05, 1) } : { omega: (2 * Math.PI) / Math.max(LIGHT.fade, 0.01), zeta: 1 }, dt)
  }

  // The flash of a press on a button (GLOW): the rule above GLOW, applied. A view that says
  // `button: true` is lit where a press lands on it (or at its centre, by Space / Enter): the
  // light comes up, holds for as long as the press does (`hold` at least) and fades as it
  // spreads. Each button keeps its own: how bright, how far it has spread, where it landed (from
  // the host's centre, px), how long it still holds, how many presses' worth is asked for, how
  // small the glass is (which set of values it takes), its height, and what holds it.
  // A surface keeps one too, for a choice pressed in it (`choice`): the same light with GLOW's
  // `select` values, measured in the choice's own height.
  type Flash = { glow: Spring; spread: Spring; x: number; y: number; hold: number; level: number; small: number; height: number; by: number; key: boolean; choice: boolean; halo: boolean; brief: boolean }
  /** What counts as a choice inside a surface. */
  const CHOICES = ':is([role=option],[role=menuitem],[data-glass-item],[data-glass-pick])'
  const flashes = new Map<GlassView, Flash>()
  const flashTune = (small: number, brief = false): typeof GLOW => {
    if (brief) return { ...flashTune(small), ...GLOW_BRIEF }
    if (small <= 0) return GLOW
    if (small >= 1) return GLOW_SMALL
    const mixed = { ...GLOW }
    for (const name of Object.keys(mixed) as (keyof typeof GLOW)[]) mixed[name] = lerp(GLOW[name], GLOW_SMALL[name], small)
    return mixed
  }
  /**
   * Light on this glass at this point (viewport px), or at its centre. Presses that land before
   * the last has faded add up. `choice`: the element chosen inside a surface, whose light it is.
   */
  const flash = (v: GlassView, x?: number, y?: number, choice?: HTMLElement, on?: HTMLElement, halo = false, brief = false) => {
    const host = hostOf(v)
    if (!host) return null
    let f = flashes.get(v)
    if (!f) flashes.set(v, (f = { glow: { x: 0, v: 0 }, spread: { x: 0, v: 0 }, x: 0, y: 0, hold: 0, level: 0, small: 0, height: 0, by: -1, key: false, choice: false, halo: false, brief: false }))
    const r = host.getBoundingClientRect()
    // A light that is still bright keeps spreading from where it is: only a fresh one starts small.
    if (f.glow.x < 0.08) f.spread.x = f.spread.v = 0
    f.x = x === undefined ? 0 : clamp(x - (r.left + r.width / 2), -r.width / 2, r.width / 2)
    f.y = y === undefined ? 0 : clamp(y - (r.top + r.height / 2), -r.height / 2, r.height / 2)
    f.choice = !!choice
    f.halo = halo
    f.brief = brief
    // (`on`: what the light is measured on, when that is not the host: a thumb in its track.)
    f.height = (choice ?? on ?? host).offsetHeight
    // (A surface takes the wide set of values, whatever its own shape.)
    f.small = choice ? 0 : 1 - smooth(2, 2.4, (on ?? host).offsetWidth / Math.max(f.height, 1))
    const tune = flashTune(f.small, f.brief)
    f.level = Math.min(Math.max(f.glow.x, 0) + (choice ? tune.select : 1), tune.stack)
    f.hold = tune.hold
    wake()
    return f
  }
  /** Advances a button's flash; true while it still changes. */
  const stepFlash = (v: GlassView, dt: number, still: boolean) => {
    const f = flashes.get(v)
    if (!f) return false
    if (still) {
      const changed = f.glow.x !== 0
      f.glow.x = f.glow.v = f.spread.x = f.spread.v = f.hold = 0
      return changed
    }
    const lit = f.by !== -1 || f.key || f.hold > 0
    const holding = f.hold > 0
    f.hold = Math.max(0, f.hold - dt)
    const tune = flashTune(f.small, f.brief)
    const a = stepSpring(f.glow, lit ? f.level : 0, { omega: lit ? tune.riseSpeed : tune.fadeSpeed, zeta: 1 }, dt)
    const b = stepSpring(f.spread, lit || f.glow.x > 0.004 ? 1 : 0, { omega: tune.spreadSpeed, zeta: 1 }, dt)
    // A press held still changes nothing: the loop rests until the hold runs out or the press ends.
    return holding || a || (b && f.glow.x > 0.004)
  }
  /** The flash as a lens's `glow`, for a lens that brings none of its own. (The canvas is scaled with the host: the light is measured on the page, so it is divided by that scale.) */
  const flashOf = (v: GlassView): GlassLens['glow'] => {
    const f = flashes.get(v)
    if (!f || f.glow.x <= 0.004) return undefined
    const tune = flashTune(f.small, f.brief)
    const k = Math.max(0.5, v.grow ?? 1)
    const far = clamp(f.spread.x)
    const reach = f.choice ? tune.selectReach + tune.selectSpread * far : tune.reach + tune.spread * far
    // (A thumb's light spills past its edge, as an open surface's does: white glass has nothing left to brighten in itself.)
    return { x: f.x / k, y: f.y / k, r: f.height * reach, amount: Math.max(0, f.glow.x) * tune.amount, blob: 1, halo: f.halo ? { around: 'body', amount: tune.halo } : undefined }
  }

  // Pull (PULL): glass a held pointer drags after itself, where the view asks for it (buttons).
  // One pointer holds one glass, the innermost under the press. The engine moves its host (CSS `translate`) and stretches it (CSS
  // `scale`, times the view's own `grow`), and lets go when the pointer does.
  type Pulled = {
    /** How far the glass has come after the pointer, each way (px). */
    x: Spring
    y: Spring
    /** The pointer that holds it: where it pressed, where it is, and where the glass rested then. */
    by: { id: number; x: number; y: number; nowX: number; nowY: number; cx: number; cy: number; lastX: number; lastY: number; size: number } | null
    /** How fast the glass's own place on the page moves while held (px/s, smoothed). */
    driftX: number
    driftY: number
    /** The host's own CSS `translate` (a centring class), which the pull adds to. */
    own: string[] | null
    /** What the engine last wrote on the host. */
    moved: string
    scaled: string
  }
  const pulls = new Map<GlassView, Pulled>()
  const pulledOf = (v: GlassView) => {
    let p = pulls.get(v)
    if (!p) pulls.set(v, (p = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, by: null, driftX: 0, driftY: 0, own: null, moved: '', scaled: '' }))
    return p
  }
  /** The centre of the glass on screen where it rests, without the pull. */
  const restOf = (host: HTMLElement, p: Pulled) => {
    const r = host.getBoundingClientRect()
    return { x: r.left + r.width / 2 - p.x.x, y: r.top + r.height / 2 - p.y.x }
  }
  const letGo = (v: GlassView, p: Pulled) => {
    p.by = null
    v.held = false
  }
  /** Advances a view's pull and writes its host's `translate` and `scale`; true while it still moves. */
  const stepPull = (v: GlassView, dt: number, still: boolean) => {
    const p = pulls.get(v)
    if (!p && v.grow === undefined) return false
    const host = hostOf(v)
    if (!host) return false
    const s = p ?? pulledOf(v)
    if (s.by && (v.pull !== true || !PULL.on)) letGo(v, s)
    let sx = 1
    let sy = 1
    let moving = false
    if (still) {
      s.x.x = s.x.v = s.y.x = s.y.v = s.driftX = s.driftY = 0
    } else if (s.by || s.x.x !== 0 || s.y.x !== 0 || s.x.v !== 0 || s.y.v !== 0 || s.driftX !== 0 || s.driftY !== 0) {
      const w = Math.max(host.offsetWidth, 1)
      const h = Math.max(host.offsetHeight, 1)
      const size = Math.max(w, h)
      const small = size <= PULL.smallUntil
      let tx = 0
      let ty = 0
      const by = s.by
      if (by) {
        const at = restOf(host, s)
        // Small glass: how far the pointer has gone since the press. Larger: how far past the edge it is.
        const dx = small ? by.nowX - by.x - (at.x - by.cx) : by.nowX - clamp(by.nowX, at.x - w / 2, at.x + w / 2)
        const dy = small ? by.nowY - by.y - (at.y - by.cy) : by.nowY - clamp(by.nowY, at.y - h / 2, at.y + h / 2)
        const limit = small ? PULL.smallReach + PULL.smallReachPerPx * size : Math.min(PULL.reachMax, PULL.reach + PULL.reachPerPx * size)
        tx = rubberBand(dx, limit, PULL.resistance)
        ty = rubberBand(dy, limit, PULL.resistance)
        if (dt > 0) {
          s.driftX += ((at.x - by.lastX) / dt - s.driftX) * Math.min(1, dt * PULL.driftIn)
          s.driftY += ((at.y - by.lastY) / dt - s.driftY) * Math.min(1, dt * PULL.driftIn)
        }
        by.lastX = at.x
        by.lastY = at.y
      } else {
        s.driftX = Math.abs(s.driftX) < 1 ? 0 : s.driftX * Math.exp(-dt * PULL.driftOut)
        s.driftY = Math.abs(s.driftY) < 1 ? 0 : s.driftY * Math.exp(-dt * PULL.driftOut)
      }
      const spring = by ? { omega: (2 * Math.PI) / (PULL.follow + PULL.followPerPx * by.size), zeta: 1 } : { omega: (2 * Math.PI) / PULL.release, zeta: 1 - PULL.releaseBounce }
      const mx = stepSpring(s.x, tx, spring, dt)
      const my = stepSpring(s.y, ty, spring, dt)
      const most = small ? PULL.smallStretchMax : PULL.stretchMax
      const along = (pull: Spring, length: number, drift: number) =>
        Math.min(most, (PULL.stretch * Math.abs(pull.x)) / length + PULL.stretchPerSpeed * Math.abs(pull.v) + PULL.stretchPerDrift * Math.abs(drift))
      const kx = along(s.x, w, s.driftX)
      const ky = along(s.y, h, s.driftY)
      sx = (1 + kx) / Math.sqrt(1 + ky)
      sy = (1 + ky) / Math.sqrt(1 + kx)
      moving = !!by || mx || my || s.driftX !== 0 || s.driftY !== 0
    }
    const on = Math.abs(s.x.x) > 0.01 || Math.abs(s.y.x) > 0.01
    const px = `${s.x.x.toFixed(3)}px`
    const py = `${s.y.x.toFixed(3)}px`
    const moved = !on ? '' : s.own ? `calc(${s.own[0]} + ${px}) calc(${s.own[1] ?? '0px'} + ${py})` : `${px} ${py}`
    const grow = v.grow ?? 1
    const even = Math.abs(sx - 1) < 1e-4 && Math.abs(sy - 1) < 1e-4
    const scaled = even ? (grow === 1 ? '' : grow.toFixed(4)) : `${(grow * sx).toFixed(5)} ${(grow * sy).toFixed(5)}`
    // The frame that brings the host to rest is still drawn: a view that draws the pull itself (see `pulled`) must see it end.
    if (moved !== s.moved || scaled !== s.scaled) moving = true
    if (moved !== s.moved) host.style.translate = s.moved = moved
    if (scaled !== s.scaled) host.style.scale = s.scaled = scaled
    const at = v.pulled ?? (v.pulled = { x: 0, y: 0, sx: 1, sy: 1 })
    at.x = on ? s.x.x : 0
    at.y = on ? s.y.x : 0
    at.sx = even ? 1 : sx
    at.sy = even ? 1 : sy
    return moving
  }

  /** The way the cursor light comes from for a lens (uLightDir, as an angle), and how much the rim leans to it (uLightMix). */
  const aimOf = (m: GlassLens) => {
    const dx = pointer.x - m.screenX
    const dy = pointer.y - m.screenY
    const d = Math.hypot(dx, dy)
    // The light turns in half-degree steps (one step is less than a level of rim light on an
    // 8-bit screen), and stays put while it is off: a cursor moving far away, or over glass
    // without cursor light, leaves the frame as it is.
    const mix = m.cursorLight ? pointer.mix : 0
    const aim = mix > 0 && d > 0.5 ? (Math.round(Math.atan2(dy, dx) * (360 / Math.PI)) * Math.PI) / 360 : -Math.PI / 2
    return { aim, mix }
  }
  /** A glass's light of a press (LIGHT) as its shader takes it (uLight): centre and radius (canvas px, from the lens centre) and how white; null while it is out. */
  const shineOf = (lit: Lit, m: GlassLens): [number, number, number, number] | null => {
    const shine = LIGHT.on && m.pointerLight !== false ? clamp(lit.glow.x) : 0
    if (shine <= 0) return null
    const pageL = 0.2126 * m.surface[0] + 0.7152 * m.surface[1] + 0.0722 * m.surface[2]
    // (A press on a surface beside the control takes the surface's size, not the control's.)
    const side = lit.onBlob && lit.blob ? Math.max(lit.blob.hx, lit.blob.hy) : Math.max(m.hx, m.hy)
    const span = clamp(LIGHT.size * 2 * side, LIGHT.sizeMin, Math.max(LIGHT.sizeMin, LIGHT.sizeMax))
    return [lit.x, lit.y, span, shine * clamp(lerp(LIGHT.strengthDark, LIGHT.strength, smooth(0.25, 0.6, pageL)))]
  }
  return { pointer, beam, lights, hostOf, onBlob, under, innermost, stepLight, CHOICES, flashes, flash, stepFlash, flashOf, pulls, pulledOf, restOf, letGo, stepPull, aimOf, shineOf }
}
