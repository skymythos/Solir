// Liquid Glass engine — one shared WebGL2 context that draws every glass surface on the
// page and copies each result into the surface's own 2D <canvas>, so a page full of
// glass never hits the browser's WebGL context limit.
//
// Zero dependencies. A GLSL lens with tinted glass, a 1 px border, a frosted resting
// state, an opt-in gooey droplet and an opt-in frosted blur (cards). The rim mirrors what
// surrounds the glass: a colourful neighbour shows on the side that faces it.
//
// Cost model: the loop runs only while a spring moves, a surface is dirty or the
// cursor light changes; at rest it stops completely. Off-screen surfaces are not
// drawn, and neither is a frame that would come out exactly as the one on the canvas:
// nothing is asked of the GPU for it, and a frame that is drawn sends only what changed.
// `prefers-reduced-motion` freezes every spring at its target.
// If WebGL2 is missing or the context is lost, every surface falls back to plain CSS.
import type { GlassView, GlassLens, GlassEngine, Rgba } from './glass-types'
import { COHESION } from './glass-motion'
import { createGraphics } from './graphics'
import { createInteraction } from './interaction'
import { createNeighbors } from './neighbors'
import { createDraw } from './draw'
import { bindInput } from './input'

function createEngine(): GlassEngine | null {
  const graphics = createGraphics()
  if (!graphics) return null
  const { glCanvas, gl, painted, pictured, mirrored } = graphics
  const views = new Set<GlassView>()
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let dead = false

  // Colour resolving: paint any CSS colour into a 1×1 canvas and read it back.
  const probeCanvas = document.createElement('canvas')
  probeCanvas.width = probeCanvas.height = 1
  const probe = probeCanvas.getContext('2d', { willReadFrequently: true })
  // A colour that means the same on every page and in every theme is resolved once: a scroll
  // or a hover asks for the same few again and again, and asking touches the DOM.
  const ABSOLUTE = /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|black|white|transparent)$/i
  const resolved = new Map<string, Rgba>()
  const resolveColor = (css: string): Rgba => {
    if (!probe) return [1, 1, 1, 1]
    const fixed = ABSOLUTE.test(css) && !/currentcolor/i.test(css)
    const known = fixed ? resolved.get(css) : undefined
    if (known) return [known[0], known[1], known[2], known[3]]
    const span = document.createElement('span')
    span.style.color = css
    // Measured on <body>, never inside a host whose children are observed.
    document.body.appendChild(span)
    const computed = getComputedStyle(span).color
    span.remove()
    probe.clearRect(0, 0, 1, 1)
    probe.fillStyle = computed
    probe.fillRect(0, 0, 1, 1)
    const [r = 255, g = 255, b = 255, a = 255] = probe.getImageData(0, 0, 1, 1).data
    if (fixed) {
      if (resolved.size > 400) resolved.clear()
      resolved.set(css, [r / 255, g / 255, b / 255, a / 255])
    }
    return [r / 255, g / 255, b / 255, a / 255]
  }


  const interaction = createInteraction(wake)
  const neighbors = createNeighbors(views, interaction)
  const activity = { busy: false, relit: false }
  const draw = createDraw(graphics, interaction, neighbors, activity, wake)
  const { pointer, lights, hostOf, stepLight, flashes, flash, stepFlash, pulls, stepPull } = interaction
  const { nears, cohere } = neighbors
  let ranLast = false
  let meltsChanged = false
  /** Motion handed over from outside (see `drive` on GlassEngine): stepped first on every frame, until it rests. */
  const drivers = new Set<(dt: number) => boolean>()
  const stepDrivers = (dt: number) => {
    let moving = false
    for (const step of [...drivers]) {
      if (step(dt)) moving = true
      else drivers.delete(step)
    }
    return moving
  }
  // Without the engine (its context is lost) that motion goes on, on frames of its own: nothing
  // draws, but the hosts still have to get where they were going.
  let coasting = false
  let coastedAt = 0
  const coast = (now: number) => {
    const dt = coastedAt ? Math.min((now - coastedAt) / 1000, 1 / 30) : 1 / 60
    coastedAt = now
    coasting = stepDrivers(dt)
    if (coasting) requestAnimationFrame(coast)
    else coastedAt = 0
  }
  const startCoast = () => {
    if (coasting || !drivers.size) return
    coasting = true
    requestAnimationFrame(coast)
  }

  let raf = 0
  let last = 0
  const frame = (now: number) => {
    raf = 0
    if (dead) return
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60
    last = now
    const still = reduced.matches
    const target = pointer.active && !still ? 1 : 0
    const before = pointer.mix
    pointer.mix += (target - pointer.mix) * Math.min(1, dt * 6)
    if (Math.abs(pointer.mix - target) < 0.002) pointer.mix = target
    const relight = pointer.moved || pointer.mix !== before
    pointer.moved = false
    let running = pointer.mix !== target
    activity.busy = ranLast || running
    // Motion from outside the engine first: the glass it moves is measured and drawn after it, on this frame.
    if (stepDrivers(dt)) running = activity.busy = true
    // Buttons melt into each other (COHESION): they are drawn after the rest, once every one has
    // been measured, so each melts into the others as they are on this frame.
    const melting = COHESION.on
    if (!melting && nears.size) {
      for (const v of nears.keys()) {
        v.near = undefined
        v.dirty = true
      }
      nears.clear()
    }
    const due: { v: GlassView; refresh: boolean; repaint: boolean }[] = []
    let regroup = meltsChanged
    meltsChanged = false
    for (const v of views) {
      const stepped = v.step(dt, still)
      // After the view's own springs: its `grow` is this frame's.
      const pulled = stepPull(v, dt, still)
      const moving = stepped || pulled
      // (Both lights of a press: what a surface takes, and a button's flash.)
      const lit = stepLight(v, dt, still)
      const flashing = stepFlash(v, dt, still)
      const glowing = lit || flashing
      if (moving || glowing) running = activity.busy = true
      const melts = melting && v.button === true
      if (melts && v.visible !== neighbors.shownButtons.has(v)) regroup = true
      if (!v.visible) continue
      const again = v.repaint === true
      if (moving || glowing || v.dirty || again || relight) {
        const refresh = v.dirty
        v.dirty = false
        v.repaint = false
        // Only the light moved: the layers are as they were, so they are not painted again.
        if (melts) due.push({ v, refresh, repaint: moving || refresh || again })
        else draw(v, refresh, moving || refresh || again)
      }
    }
    if (melting && (due.length || regroup)) {
      const lensOf = new Map<GlassView, GlassLens | null>()
      for (const d of due) lensOf.set(d.v, d.v.lens(d.refresh))
      const { changed, regrouped } = cohere(lensOf)
      // A button whose neighbours moved is drawn again too; one that melts into other glass now (or
      // no longer) paints what lies behind it again, leaving that glass out (or taking it back in).
      for (const d of due) draw(d.v, d.refresh, d.repaint || regrouped.has(d.v), lensOf.get(d.v))
      for (const v of changed) if (v.visible && !due.some((d) => d.v === v)) draw(v, false, regrouped.has(v), lensOf.get(v))
    }
    // A view may have woken the engine during this frame (a popup that has just gone back in
    // does): the next frame is then already asked for, and asking again would start a second
    // loop beside this one, for as long as anything on the page moves.
    // A draw found the pointer on (or off) some glass: its light starts on the next frame.
    if (activity.relit) running = true
    activity.relit = false
    // Pictures of the surroundings that waited while something moved or was lit (or were taken
    // then, having waited as long as they may) are taken once all is still, at once: the glass
    // that takes one is drawn again on the next frame.
    if (running) for (const a of pictured) a.busy = true
    pictured.length = 0
    ranLast = running
    if (running) wake()
    else {
      if (!raf) last = 0
      let again = false
      for (const [v, a] of mirrored) {
        if (!a.busy) continue
        a.busy = false
        a.due = true
        a.at = 0
        v.repaint = true
        again = true
      }
      if (again) wake()
    }
  }
  function wake() {
    if (!raf && !dead) raf = requestAnimationFrame(frame)
  }
  const invalidateAll = () => {
    for (const v of views) v.dirty = true
    wake()
  }

  bindInput(views, reduced, interaction, wake, invalidateAll)
  glCanvas.addEventListener('webglcontextlost', () => {
    dead = true
    for (const v of views) {
      v.lost()
      v.ctx.clearRect(0, 0, v.canvas.width, v.canvas.height)
    }
    // No frame comes after this: the hosts get back what the engine wrote on them.
    for (const [v, p] of pulls) {
      const host = hostOf(v)
      v.held = false
      if (host && p.moved) host.style.translate = ''
      if (host && p.scaled) host.style.scale = ''
    }
    pulls.clear()
    startCoast()
    engine = undefined
  })

  return {
    add: (v) => {
      views.add(v)
      meltsChanged = true
      wake()
    },
    remove: (v) => {
      views.delete(v)
      lights.delete(v)
      flashes.delete(v)
      // The glass that melted into it lets go.
      if (v.button === true) {
        meltsChanged = true
        wake()
      }
      nears.delete(v)
      neighbors.shownButtons.delete(v)
      v.near = undefined
      const pulled = pulls.get(v)
      if (pulled) {
        pulls.delete(v)
        v.held = false
        const host = hostOf(v)
        if (host && pulled.moved) host.style.translate = ''
        if (host && pulled.scaled) host.style.scale = ''
      }
      const a = mirrored.get(v)
      if (a) {
        mirrored.delete(v)
        clearTimeout(a.timer)
        gl.deleteTexture(a.pic.tex)
      }
      const p = painted.get(v)
      if (!p) return
      painted.delete(v)
      gl.deleteTexture(p.back.tex)
      gl.deleteTexture(p.front.tex)
    },
    wake,
    light: (v, how) => {
      // (Not asked whether it takes presses: a button that has just finished its action takes none, and is the one this is for.)
      if (v.button === true || how?.press) flash(v, undefined, undefined, undefined, how?.on, how?.press === true && v.button !== true, how?.brief)
      else flash(v, undefined, undefined, how?.on ?? hostOf(v) ?? undefined, undefined, false, how?.brief)
    },
    lit: (v) => (flashes.get(v)?.glow.x ?? 0) > 0.004 || (lights.get(v)?.glow.x ?? 0) > 0.004,
    drive: (step) => {
      drivers.add(step)
      if (dead) startCoast()
      else wake()
      return () => void drivers.delete(step)
    },
    resolveColor,
  }
}

let engine: GlassEngine | null | undefined

/** The shared engine (created on first use, client only). `null` = no WebGL2: use the CSS look. */
export function getGlassEngine(): GlassEngine | null {
  if (typeof window === 'undefined') return null
  if (engine === undefined) engine = createEngine()
  return engine
}
