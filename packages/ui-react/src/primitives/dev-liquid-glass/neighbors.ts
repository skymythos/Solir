import type { GlassView, GlassLens } from './glass-types'
import { MIRROR, COHESION, cohesionSoftness, clamp, smooth, DESIGN_HEIGHT } from './glass-motion'
import type { Interaction } from './interaction'

export type Neighbors = ReturnType<typeof createNeighbors>

export function createNeighbors(views:Set<GlassView>, interaction:Interaction) {
  const { lights, hostOf, flashOf, aimOf, shineOf } = interaction
  // Cohesion (COHESION): buttons near each other melt into one body. On a frame that changes a
  // button, every button on screen is measured as it is (its body on the page, and what its look
  // depends on), and each takes the ones within reach, nearest first, four at most. `nears` holds
  // what its shader is given for them (uNear… in FRAGMENT): NEAR_VALUES numbers (nine vec4) for each.
  type Melt = {
    v: GlassView
    m: GlassLens
    host: Element
    /** Screen px per canvas px, and the lens centre on screen (the canvas's own (cx, cy)). */
    g: number
    sx: number
    sy: number
    /** The body on screen: centre, half size, corner radius and the radius its bend follows (px). */
    x: number
    y: number
    hx: number
    hy: number
    r: number
    fr: number
    /** Its height at rest, and one of its design units, on screen (px). */
    rest: number
    du: number
  }
  const NEAR = 4
  const channels = ['uNear', 'uNearShape', 'uNearTint', 'uNearLine', 'uNearLook', 'uNearShade', 'uNearMirror', 'uNearGlow', 'uNearLight']
  const NEAR_NAMES = Array.from({ length: NEAR }, (_, i) =>
    channels.map((name) => `${name}[${i}]`),
  )
  const NEAR_PAIR = Array.from({ length: NEAR }, (_, i) => `uNearPair[${i}]`)
  /** Per neighbour: its vec4s, then whether its canvas lies over this one's and how joined the two are. */
  const NEAR_VALUES = channels.length * 4 + 2
  /** How much a lens mirrors of its surroundings (see `mirror` in `draw`): only clear glass does. */
  const mirrorOf = (m: GlassLens) => (m.refraction ? m.strength * Math.max(0, m.tune?.mirror ?? 1) * clamp((1 - m.refraction.frost) / 0.4) : 0)
  /** How far into the glass the mirrored band goes, how far the rim looks, and how soft the picture is (CSS px; see uMirror.z, uReach and uSoft). */
  const mirrorShapeOf = (m: GlassLens) => {
    const reached = m.reflection ? clamp(m.reflection.height * MIRROR.reach, MIRROR.reachMin, Math.max(MIRROR.reachMin, MIRROR.reachMax)) : 0
    const deep = Math.max(0.01, MIRROR.depth) * Math.max(1, Math.min(m.hx, m.hy, reached || Infinity))
    return { deep, reach: mirrorOf(m) > 0 && m.reflection ? reached : 0, soft: Math.max(0, MIRROR.soft) * reached }
  }
  const nears = new Map<GlassView, number[]>()
  /** The buttons that were on screen when they were last measured: one that comes or goes changes its neighbours. */
  let shownButtons = new Set<GlassView>()
  const measure = (v: GlassView, m: GlassLens | null | undefined): Melt | null => {
    const host = hostOf(v)
    if (!host || !m || m.width < 2 || m.height < 2) return null
    const g = m.scale && m.scale > 0 ? m.scale : 1
    const radius = Math.max(0, Math.min(m.radius, m.hx - 0.5, m.hy - 0.5))
    const band = m.refraction ? (m.band ?? 0) * m.unit : 0
    return {
      v,
      m,
      host,
      g,
      sx: m.screenX,
      sy: m.screenY,
      x: m.screenX + m.bodyX * g,
      y: m.screenY,
      hx: Math.max(m.hx, 0.5 * m.unit) * g,
      hy: Math.max(m.hy, 0.5 * m.unit) * g,
      r: radius * g,
      fr: Math.min(Math.max(radius, band), Math.max(0, Math.min(m.hx, m.hy) - 0.5)) * g,
      rest: DESIGN_HEIGHT * m.unit * g,
      du: m.unit * g,
    }
  }
  /**
   * What glass `a` takes for its neighbour `b` (see uNear… in FRAGMENT), in a's design units, at
   * bridge softness `k` (screen px), the two `join`ed this much (0 = apart, 1 = one body for the light).
   */
  const nearValues = (a: Melt, b: Melt, k: number, join: number, out: number[]) => {
    const to = 1 / a.du
    const m = b.m
    const r = m.refraction
    const width = m.border ? Math.max(0, m.borderWidth ?? 1) : 0
    const line = m.border ?? m.color
    out.push((b.x - a.sx) * to, (b.y - a.sy) * to, b.hx * to, b.hy * to)
    out.push(b.r * to, b.fr * to, Math.max(k * to, 1e-3), Math.max(m.bevel, 2) * b.du * to)
    out.push(m.color[0], m.color[1], m.color[2], r ? clamp(r.frost) : 0)
    out.push(line[0], line[1], line[2], width > 0 ? clamp(m.borderAlpha ?? 1) : 0)
    out.push((r?.refract ?? 0) * b.du * to, r ? 1 : 0, width * b.g * to, aimOf(m).aim)
    out.push(m.shadow * m.strength, m.shadowSoftness * b.du * to, m.shadowOffset * b.du * to, b.du * to)
    const shapeB = mirrorShapeOf(m)
    const mine = mirrorOf(a.m)
    out.push(shapeB.deep * b.g * to, shapeB.reach * b.g * to, shapeB.soft * b.g * to, mine > 0 ? mirrorOf(m) / mine : 0)
    // Its light of a press, where it is on screen.
    const glow = m.glow ?? flashOf(b.v)
    if (glow) out.push((b.sx + glow.x * b.g - a.sx) * to, (b.sy + glow.y * b.g - a.sy) * to, glow.r * b.g * to, Math.max(0, glow.amount))
    else out.push(0, 0, 1, 0)
    const lit = lights.get(b.v)
    const light = lit ? shineOf(lit, m) : null
    if (light) out.push((b.sx + light[0] * b.g - a.sx) * to, (b.sy + light[1] * b.g - a.sy) * to, light[2] * b.g * to, light[3])
    else out.push(0, 0, 1, 0)
    // Glass later on the page is painted over glass before it.
    out.push(a.host.compareDocumentPosition(b.host) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : 0, join)
  }
  /**
   * Measures every button on screen and works out each one's neighbours. `lensOf` holds the lenses
   * already read this frame; any other is read now. Returns the views whose neighbours (as their
   * shaders take them) changed, and those whose `near` changed, which must paint what lies behind again.
   */
  const cohere = (lensOf: Map<GlassView, GlassLens | null>) => {
    const pool: Melt[] = []
    const showing = new Set<GlassView>()
    for (const v of views) {
      if (v.button !== true || !v.visible) continue
      showing.add(v)
      let m = lensOf.get(v)
      if (m === undefined) lensOf.set(v, (m = v.lens(false)))
      const at = measure(v, m)
      if (at) pool.push(at)
    }
    shownButtons = showing
    const changed = new Set<GlassView>()
    const regrouped = new Set<GlassView>()
    const melted = new Set<GlassView>()
    for (const a of pool) {
      const found: { b: Melt; gap: number; k: number; join: number }[] = []
      for (const b of pool) {
        if (b === a || a.host.contains(b.host) || b.host.contains(a.host)) continue
        const soft = cohesionSoftness(Math.min(a.rest, b.rest))
        if (soft <= 0) continue
        const gap = Math.max(Math.abs(b.x - a.x) - a.hx - b.hx, Math.abs(b.y - a.y) - a.hy - b.hy)
        // The bridge eases in as they near each other: none at `soft` apart, all of it at half that.
        const k = soft * (1 - smooth(0.5, 1, gap / soft))
        // Joined from the moment the bridge forms (half of `soft` apart), fully once it has some body
        // (a quarter of `soft` apart); for the light, by as much as COHESION.light lets it run on.
        if (k > 0.05) found.push({ b, gap, k, join: (1 - smooth(soft / 4, soft / 2, gap)) * clamp(COHESION.light) })
      }
      found.sort((p, q) => p.gap - q.gap)
      const values: number[] = []
      const hosts: Element[] = []
      for (const { b, k, join } of found.slice(0, NEAR)) {
        nearValues(a, b, k, join, values)
        hosts.push(b.host)
      }
      const was = nears.get(a.v)
      if ((was?.length ?? 0) !== values.length || values.some((x, i) => x !== was![i])) changed.add(a.v)
      if (values.length) {
        nears.set(a.v, values)
        melted.add(a.v)
      } else nears.delete(a.v)
      const before = a.v.near ?? []
      if (before.length !== hosts.length || hosts.some((h) => !before.includes(h))) {
        a.v.near = hosts.length ? hosts : undefined
        regrouped.add(a.v)
      }
    }
    // A button that has left the screen (or the page) melts into nothing any more.
    for (const v of [...nears.keys()]) {
      if (melted.has(v)) continue
      nears.delete(v)
      changed.add(v)
    }
    return { changed, regrouped }
  }
  return {NEAR, NEAR_NAMES, NEAR_PAIR, NEAR_VALUES, nears, cohere, get shownButtons() { return shownButtons }}
}
