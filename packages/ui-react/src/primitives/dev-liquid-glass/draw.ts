import type { GlassView, GlassLens } from './glass-types'
import { MIRROR, LIGHT, COHESION, clamp, DROP_NAMES } from './glass-motion'
import type { Graphics, Layers, Part, Painted, Mirrored } from './graphics'
import type { Interaction } from './interaction'
import type { Neighbors } from './neighbors'

export function createDraw(graphics: Graphics, interaction: Interaction, neighbors: Neighbors, activity:{busy:boolean; relit:boolean}, wake:()=>void) {
  const { glCanvas, gl, upload, front, layersFor, backSkipOf, painted, around, pictured, mirrored, AROUND_SCALE, AROUND_EVERY, AROUND_WAIT, blank, REPAINT_EVERY, FROST_PASS, frostPassAt, frostPic, frostRoom, sent, names, sizes, set, send, shown } = graphics
  const { beam, lights, hostOf, onBlob, under, innermost, flashOf, aimOf, shineOf } = interaction
  const { NEAR, NEAR_NAMES, NEAR_PAIR, NEAR_VALUES, nears } = neighbors
  /** What uFrostPass.x holds now. */
  let frostPassHeld = 0
  /**
   * Where glass with `refraction.part` reads its picture of the page, in device px of its canvas:
   * null where that is not bounded (see `part`), or is most of the canvas anyway.
   * The shader reads the page (`bent` in FRAGMENT) only where the glass covers the pixel, within
   * under 1.5 CSS px of its edge, at `uCenter + local / (uMag·h + 1)`, pushed `refract·(1 + 0.35
   * uDisp)` design units at most, and down the mip levels to max(blurCenter, blurEdge) +
   * uBlurShift: a reading of level k and its neighbours come from within 2^(k+2) px of level 0,
   * on canvases of odd sizes too. The part is rounded out to PART.grain px, so that the canvas it
   * is copied into (which only grows) reaches its size in a few steps.
   */
  const PART = { grain: 32, most: 0.85 }
  const partOf = (v: GlassView, m: GlassLens, dpr: number, devW: number, devH: number, skip: number): Part | null => {
    const r = m.refraction
    if (!r?.part || skip || (r.blur ?? 0) > 0 || (r.radial ?? 0) > 0 || (r.bezel && r.bezel.depth > 0) || r.magnify <= -1) return null
    if (m.blob || (m.droplet && m.droplet.r > 0) || m.droplets?.length) return null
    if (v.button === true && COHESION.on && nears.get(v)?.length) return null
    const unit = m.unit
    const s = r.magnify >= 0 ? 1 : 1 / (1 + r.magnify)
    const hx = Math.max(m.hx, unit / 2) + 2
    const hy = Math.max(m.hy, unit / 2) + 2
    const push = Math.abs(r.refract) * (1 + 0.35 * Math.abs(r.dispersion)) * unit
    const lod = Math.max(r.blurCenter, r.blurEdge) + Math.log2(Math.max((unit * dpr) / 2.27, 1e-3))
    const reach = 2 ** (Math.ceil(Math.max(lod, 0)) + 2) + 4
    // (A reading past the canvas is one of its edge.)
    const span = (lo: number, hi: number, size: number) => {
      const from = Math.max(0, Math.floor(clamp(lo * dpr, 0, size) - reach))
      const to = Math.min(size, Math.ceil(clamp(hi * dpr, 0, size) + reach))
      const length = Math.min(size, Math.ceil((to - from) / PART.grain) * PART.grain)
      return [Math.max(0, Math.min(from, size - length)), length] as const
    }
    const [x, w] = span(m.cx + Math.min(0, s * (m.bodyX - hx)) - push, m.cx + Math.max(0, s * (m.bodyX + hx)) + push, devW)
    const [y, h] = span(m.cy - s * hy - push, m.cy + s * hy + push, devH)
    return w * h < PART.most * devW * devH ? { x, y, w, h } : null
  }
  /** The texture holds all of what the glass reads (a part of the picture, or all of it). */
  const holds = (held: Part | null, part: Part | null) =>
    !held || (!!part && held.x <= part.x && held.y <= part.y && held.x + held.w >= part.x + part.w && held.y + held.h >= part.y + part.h)

  /**
   * Where a frame of the glass is anything but empty, in device px of its canvas (the top row
   * first): the body and the shadow it casts. Null: all of the canvas, or most of it anyway.
   * Past the body's edge (under two device px of it, where the edge is smoothed) the shader writes
   * the shadow alone, and the shadow is nothing where the body is further off than it reaches: its
   * near part ends `shadowSoftness` design units from the body moved down by `shadowOffset`, its
   * far part 1.5 × that from the body moved down by 1.6 × that (`near` and `far` in FRAGMENT; a
   * rounded box is never nearer than the box around it). So only that much of the canvas is asked
   * of the GPU and copied out: on a canvas much larger than its glass (a thumb that travels along
   * a track) the rest was worked out pixel by pixel to come out empty.
   * Not bounded this way: a halo (light past the edge), a blob or droplets (more than the body),
   * glass melted into another.
   */
  const SHOWN = { pad: 3, most: 0.85 }
  type Shown = { x: number; y: number; w: number; h: number }
  const shownOf = (m: GlassLens, dpr: number, devW: number, devH: number, melted: number, halo: boolean): Shown | null => {
    if (melted || halo || m.blob || (m.droplet && m.droplet.r > 0) || m.droplets?.length) return null
    const unit = m.unit
    // (Design units, as the shader has them: uHalf, uShadowSoft, uShadowOffset.)
    const hx = Math.max(m.hx / unit, 0.5)
    const hy = Math.max(m.hy / unit, 0.5)
    let side = hx
    let up = hy
    let down = hy
    if (m.shadow * m.strength > 0) {
      const soft = m.shadowSoftness
      const off = m.shadowOffset
      if (!(soft > 0) || !Number.isFinite(off)) return null
      side = hx + 1.5 * soft
      up = hy + Math.max(0, soft - off, 1.5 * soft - 1.6 * off)
      down = hy + Math.max(0, soft + off, 1.5 * soft + 1.6 * off)
    }
    const k = unit * dpr
    const cx = (m.cx + m.bodyX) / unit
    const cy = m.cy / unit
    const x0 = Math.max(0, Math.floor((cx - side) * k) - SHOWN.pad)
    const x1 = Math.min(devW, Math.ceil((cx + side) * k) + SHOWN.pad)
    const y0 = Math.max(0, Math.floor((cy - up) * k) - SHOWN.pad)
    const y1 = Math.min(devH, Math.ceil((cy + down) * k) + SHOWN.pad)
    if (!(x1 > x0 && y1 > y0)) return null
    return (x1 - x0) * (y1 - y0) < SHOWN.most * devW * devH ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null
  }

  const draw = (v: GlassView, refresh: boolean, repaint: boolean, read?: GlassLens | null) => {
    const m = read !== undefined ? read : v.lens(refresh)
    let on = shown.get(v)
    if (!on) shown.set(v, (on = { sent: [], box: '' }))
    if (!m || m.width < 2 || m.height < 2) {
      v.ctx.clearRect(0, 0, v.canvas.width, v.canvas.height)
      on.sent.length = 0
      return
    }
    // The canvas's box is written only when it changes.
    const box = `${m.left}|${m.top}|${m.width}|${m.height}`
    if (box !== on.box) {
      on.box = box
      const st = v.canvas.style
      st.left = `${m.left}px`
      st.top = `${m.top}px`
      st.width = `${m.width}px`
      st.height = `${m.height}px`
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const devW = Math.max(2, Math.round(m.width * dpr))
    const devH = Math.max(2, Math.round(m.height * dpr))
    if (v.canvas.width !== devW || v.canvas.height !== devH) {
      v.canvas.width = devW
      v.canvas.height = devH
      on.sent.length = 0
    }

    // Nothing is asked of the GPU until this frame is known to differ from the one on the canvas:
    // the layers are painted here, on plain 2D canvases, and put into their textures at the end.
    const unit = m.unit
    const r = m.refraction
    /** The layers are the ones this view was last drawn with. */
    let fresh = true
    let p: Painted | undefined
    /** The layers painted on this frame, to upload. */
    let layers: Layers | undefined
    // A painter that takes only `back` has no front layer: none is cleared or uploaded.
    const fronted = !!r && r.paint.length > 1
    const skip = backSkipOf(m, dpr)
    /** What of the page's picture the glass reads (`refraction.part`): null = all of it. */
    const part = r?.part ? partOf(v, m, dpr, devW, devH, skip) : null
    if (r) {
      p = painted.get(v)
      if (!p) painted.set(v, (p = { back: { tex: null, w: 0, h: 0 }, front: { tex: null, w: 0, h: 0 }, w: 0, h: 0, skip: 0, at: 0, held: null }))
      const now = performance.now()
      const sized = p.w === devW && p.h === devH && p.skip === skip
      // (A texture that holds only a part of the picture is painted again once the glass reads past it.)
      const held = holds(p.held, part)
      fresh = !repaint && sized && held && now - p.at < REPAINT_EVERY
      if (!fresh) {
        // The page's picture, smaller where the frost never reads it at full size (BACK_SKIP),
        // and fitted to its canvas, so that it covers the glass's canvas exactly as before.
        const bw = skip ? Math.max(2, Math.ceil(devW / 2 ** skip)) : devW
        const bh = skip ? Math.max(2, Math.ceil(devH / 2 ** skip)) : devH
        const l = layersFor(bw, bh, fronted ? devW : 0, fronted ? devH : 0)
        l.back.ctx!.setTransform(1, 0, 0, 1, 0, 0)
        l.back.ctx!.clearRect(0, 0, bw, bh)
        if (skip) l.back.ctx!.setTransform(bw / m.width, 0, 0, bh / m.height, 0, 0)
        else l.back.ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
        if (fronted && l.front) {
          l.front.ctx!.setTransform(1, 0, 0, 1, 0, 0)
          l.front.ctx!.clearRect(0, 0, devW, devH)
          l.front.ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
        }
        // A painter that says nothing changed keeps the textures it already has.
        fresh = r.paint(l.back.ctx!, (l.front ?? front).ctx!) === false && sized && held
        if (!fresh) {
          layers = l
          p.w = devW
          p.h = devH
          p.skip = skip
          p.at = now
        }
      }
    }
    sent.length = names.length = sizes.length = 0
    // The surroundings, for the reflection. The picture is taken when it is first needed, and
    // again when sizes and colours are re-read or the canvas changes size, AROUND_EVERY apart at
    // most (a change that comes sooner waits its turn). A scroll takes none: what surrounds the
    // glass rides along. Until then the picture stays where it was taken, even if the canvas has
    // moved since.
    // Only clear glass mirrors: in full while its own colour covers it no more than a clear
    // button's tint does (0.6), less as the cover grows, and not at all once the glass is its
    // own colour (tinted glass, a lens frosted over at rest, a control painted in its fill).
    // Unlit glass mirrors nothing either. Glass that mirrors nothing takes no picture.
    // (Unlit is a strength of 1e-4, never 0: the shadow is divided by it. A mirror that faint is
    // under a thousandth of a level on screen, and its picture was a walk of the page for nothing.)
    const clear = r ? clamp((1 - r.frost) / 0.4) : 0
    const mirror = m.strength * Math.max(0, m.tune?.mirror ?? 1) * clear
    const f = mirror > 1e-3 ? m.reflection : undefined
    if (refresh && m.reflection && !f) {
      const idle = mirrored.get(v)
      if (idle) idle.due = true
    }
    /** A picture of the surroundings taken on this frame, to upload. */
    let picture: Mirrored | undefined
    if (f) {
      let a = mirrored.get(v)
      if (!a) mirrored.set(v, (a = { pic: { tex: null, w: 0, h: 0 }, w: 0, h: 0, at: 0, left: 0, top: 0, reach: 0, due: true, timer: 0, busy: false }))
      const taken = a
      const reach = clamp(f.height * MIRROR.reach, MIRROR.reachMin, Math.max(MIRROR.reachMin, MIRROR.reachMax))
      const aw = Math.max(2, Math.ceil((m.width + 2 * reach) * AROUND_SCALE))
      const ah = Math.max(2, Math.ceil((m.height + 2 * reach) * AROUND_SCALE))
      const now = performance.now()
      if (refresh || (f.live && repaint) || a.w !== aw || a.h !== ah || a.reach !== reach) a.due = true
      if (a.due && a.w && activity.busy && !f.live && now - a.at < AROUND_WAIT) {
        // It waits for all to be still (see AROUND_WAIT): the picture it has is kept meanwhile.
        a.busy = true
      } else if (a.due && a.w && now - a.at < AROUND_EVERY) {
        if (!a.timer)
          a.timer = window.setTimeout(
            () => {
              taken.timer = 0
              if (mirrored.get(v) !== taken) return
              v.repaint = true
              wake()
            },
            AROUND_EVERY - (now - a.at),
          )
      } else if (a.due) {
        a.due = false
        if (around.canvas.width !== aw || around.canvas.height !== ah) {
          around.canvas.width = aw
          around.canvas.height = ah
        }
        const c = around.ctx!
        c.setTransform(1, 0, 0, 1, 0, 0)
        c.clearRect(0, 0, aw, ah)
        c.setTransform(AROUND_SCALE, 0, 0, AROUND_SCALE, reach * AROUND_SCALE, reach * AROUND_SCALE)
        f.paint(c, reach)
        picture = a
        a.w = aw
        a.h = ah
        a.at = now
        a.left = m.left
        a.top = m.top
        a.reach = reach
        pictured.push(a)
        fresh = false
      }
      set('uAroundBox', (a.left - m.left - a.reach) / unit, (a.top - m.top - a.reach) / unit, a.w / AROUND_SCALE / unit, a.h / AROUND_SCALE / unit)
      set('uAroundScale', AROUND_SCALE * unit)
      set('uReach', reach / unit)
    } else {
      set('uAroundBox', 0, 0, 1, 1)
      set('uAroundScale', 1)
      set('uReach', 0)
    }
    set('uTextured', r ? 1 : 0)
    set('uRefract', r?.refract ?? 0)
    set('uMag', r?.magnify ?? 0)
    set('uDisp', r?.dispersion ?? 0)
    set('uBlurCenter', r?.blurCenter ?? 0)
    set('uBlurEdge', r?.blurEdge ?? 0)
    // Blur level follows screen density (reference: 2.27 device px per design unit).
    set('uBlurShift', Math.log2(Math.max((unit * dpr) / 2.27, 1e-3)))
    set('uFrost', r?.frost ?? 0)
    set('uBackSkip', skip)
    set('uFrostBlur', Math.max(0, r?.blur ?? 0) / unit)
    set('uFrostMix', clamp(r?.blurMix ?? 1))
    // Radial bend: a share of the viewport per axis, as the SVG card's map was.
    const radial = Math.max(0, r?.radial ?? 0)
    set('uRadial', (radial * window.innerWidth) / unit, (radial * window.innerHeight) / unit)
    // Bezel bend: the bevel's width and the pull at the edge, in design units.
    const bezel = r?.bezel && r.bezel.depth > 0 ? r.bezel : undefined
    set('uBezel', bezel ? bezel.depth / unit : 0, bezel ? bezel.bend / unit : 0, bezel ? clamp(bezel.zoom ?? 1, 0.25, 8) : 1, bezel ? Math.max(0, bezel.split ?? 0) : 0)
    set('uBezelShine', bezel ? clamp(bezel.shine ?? 0) : 0)
    set('uCssPx', 1 / unit)
    set('uSize', devW, devH)
    set('uUnit', unit * dpr)
    set('uDevicePx', 1 / (unit * dpr))
    set('uCenter', m.cx / unit, m.cy / unit)
    set('uHalf', Math.max(m.hx / unit, 0.5), Math.max(m.hy / unit, 0.5))
    const radius = Math.max(0, Math.min(m.radius, m.hx - 0.5, m.hy - 0.5) / unit)
    set('uRadius', radius)
    // (A bezel turns its way in round corners at least as round as it is wide.)
    const band = r ? (bezel ? bezel.depth / unit : (m.band ?? 0)) : 0
    set('uBand', band)
    const field = (corner: number) => Math.min(Math.max(corner, band), Math.max(0, (Math.min(m.hx, m.hy) - 0.5) / unit))
    set('uFieldRadius', field(radius))
    // Each corner's own radius, where the lens gives one; the body's radius in all four otherwise.
    const fittedCorner = (value: number | undefined) => {
      if (value === undefined) return radius
      return Math.max(0, Math.min(value, m.hx - 0.5, m.hy - 0.5) / unit)
    }
    const tl = fittedCorner(m.corners?.[0])
    const tr = fittedCorner(m.corners?.[1])
    const br = fittedCorner(m.corners?.[2])
    const bl = fittedCorner(m.corners?.[3])
    set('uCorners', tl, tr, br, bl)
    set('uFieldCorners', field(tl), field(tr), field(br), field(bl))
    set('uBodyX', m.bodyX / unit)
    set('uDrop', (m.droplet?.x ?? 0) / unit, (m.droplet?.r ?? 0) / unit, (m.droplet?.k ?? 0) / unit)
    const drops = m.droplets
    const dropCount = Math.min(DROP_NAMES.length, drops?.length ?? 0)
    set('uDropCount', dropCount)
    for (let i = 0; i < dropCount; i++) {
      const name = DROP_NAMES[i]
      const drop = drops?.[i]
      if (name && drop) set(name, drop.x / unit, drop.y / unit, drop.r / unit, drop.k / unit)
    }
    const blob = m.blob
    set('uBlob', (blob?.x ?? 0) / unit, (blob?.y ?? 0) / unit, (blob?.hx ?? 0) / unit, (blob?.hy ?? 0) / unit)
    set('uBlobShape', (blob?.r ?? 0) / unit, (blob?.k ?? 0) / unit)
    set('uBlobNeck', (blob?.neck?.x ?? 0) / unit, (blob?.neck?.w ?? 0) / unit)
    set('uBlobFade', blob?.fade?.amount ?? 0, blob?.fade?.reach ?? 0.5)
    const mat = blob?.material
    set('uBlobMat', clamp(mat?.frost ?? 0), Math.max(0, mat?.blur ?? 0) / unit, Math.max(0.05, mat?.bendCurve ?? 1.6), 0.35 * Math.max(0.05, mat?.bendDepth ?? 1))
    set('uBlobLine', Math.max(0, mat?.borderWidth ?? 0) / unit, clamp(mat?.borderAlpha ?? 0), mat ? 1 : 0, clamp(mat?.borderShade ?? 1))
    // (Without a colour or a saturation of its own, the blob's glass has the body's.)
    const look = mat?.color ?? m.color
    set('uBlobLook', look[0], look[1], look[2], Math.max(0, mat?.saturation ?? m.tune?.saturation ?? 1))
    set('uBevel', Math.max(m.bevel, 2))
    const k = m.tune ?? {}
    set('uRim', 0.55 * m.strength * (k.rim ?? 1))
    set('uCaustic', 0.08 * m.strength * (k.caustic ?? 1))
    set('uInner', 0.1 * m.strength * (k.inner ?? 1))
    set('uTopRefl', 0.3 * m.strength * (k.reflection ?? 1))
    set('uTopBase', 0.02 * m.strength * (k.reflection ?? 1))
    set('uRimWidth', Math.max(0.05, k.rimWidth ?? 1))
    set('uFresnel', 0.02 * (k.fresnel ?? 1))
    // The band is as deep as a share of the glass's shorter half, and of its reach on glass taller than that.
    const reached = m.reflection ? clamp(m.reflection.height * MIRROR.reach, MIRROR.reachMin, Math.max(MIRROR.reachMin, MIRROR.reachMax)) : 0
    const deep = (Math.max(0.01, MIRROR.depth) * Math.max(1, Math.min(m.hx, m.hy, reached || Infinity))) / unit
    set('uMirror', clamp(MIRROR.line) * mirror, MIRROR.band * mirror, deep, clamp(MIRROR.dim))
    set('uSoft', (Math.max(0, MIRROR.soft) * reached) / unit)
    const shares = Math.max(MIRROR.near + MIRROR.mid + MIRROR.far, 1e-3)
    set('uSeen', MIRROR.near / shares, MIRROR.mid / shares, MIRROR.far / shares, Math.max(0, MIRROR.gain))
    // The far side of the rim light takes the surroundings' colour on clear glass only.
    set('uBounce', Math.max(0, MIRROR.bounce), clamp(MIRROR.tint) * clear)
    set('uFall', Math.max(0.05, MIRROR.fall))
    set('uUnder', Math.max(0, MIRROR.under), Math.max(MIRROR.under + 1e-3, MIRROR.underFull))
    set('uBendCurve', Math.max(0.05, k.bendCurve ?? 1.6))
    set('uEdgeBand', 0.35 * Math.max(0.05, k.bendDepth ?? 1))
    set('uSaturation', Math.max(0, k.saturation ?? 1))
    set('uFrostEdge', Math.max(0.05, k.frostEdge ?? 1))
    set('uShadow', m.shadow * m.strength)
    set('uShadowSoft', m.shadowSoftness)
    set('uShadowOffset', m.shadowOffset)
    set('uShadowFlush', m.shadowFlush ? 1 : 0)
    set('uSurface', ...m.surface)
    set('uColor', ...m.color)
    set('uEdgeClear', m.edgeClear)
    set('uBorder', ...(m.border ?? m.color))
    // Under an outline the border line is as much wider as the outline covers of it.
    const outlined = m.outline && m.outline.alpha > 0 ? Math.max(0, m.outline.width) : 0
    set('uBorderWidth', m.border ? (Math.max(0, m.borderWidth ?? 1) + outlined) / unit : 0)
    set('uOutline', ...(m.outline?.color ?? m.color), outlined ? clamp(m.outline!.alpha) : 0)
    set('uOutlineWidth', outlined / unit)
    set('uBorderAlpha', clamp(m.borderAlpha ?? 1))
    const { aim, mix: lightMix } = aimOf(m)
    set('uLightDir', Math.cos(aim), Math.sin(aim))
    set('uLightMix', lightMix)
    const glow = m.glow ?? flashOf(v)
    set('uGlow', (glow?.x ?? 0) / unit, (glow?.y ?? 0) / unit, (glow?.r ?? 0) / unit, Math.max(0, glow?.amount ?? 0))
    set('uGlowHalo', glow?.halo ? (glow.halo.around === 'blob' && blob ? 2 : 1) : 0, clamp(glow?.halo?.amount ?? 0))
    set('uGlowBlob', clamp(glow?.blob ?? 1))
    // Pointer light: what the pointer is doing to this glass is worked out here, where the
    // glass's place on screen is fresh; the light itself is advanced once a frame (stepLight).
    let lit = lights.get(v)
    // A glass that continues another takes that one's light (see `lightOf`), measured from here.
    const shared = m.lightOf && m.lightOf !== v ? lights.get(m.lightOf) : undefined
    if (shared) {
      lit = { ...shared, x: shared.x + shared.sx - shared.bodyX - m.screenX, y: shared.y + shared.sy - m.screenY }
    } else if (LIGHT.on && m.pointerLight !== false) {
      if (!lit) {
        const host = hostOf(v)
        lit = { glow: { x: 0, v: 0 }, x: 0, y: 0, press: false, key: false, free: !!host && getComputedStyle(host).pointerEvents === 'none', sx: 0, sy: 0, hx: 0, hy: 0, bodyX: 0, blob: null, onBlob: false }
        lights.set(v, lit)
      }
      lit.sx = m.screenX + m.bodyX
      lit.sy = m.screenY
      lit.hx = m.hx
      lit.hy = m.hy
      lit.bodyX = m.bodyX
      lit.blob = blob ? { x: blob.x, y: blob.y, hx: blob.hx, hy: blob.hy } : null
      // A held pointer lights the glass it is on, or comes onto (a lens arriving under it), until it lets go.
      // The light stays at the point of the glass it began at: it does not follow the pointer.
      const press = lit.press || (beam.id !== -1 && under(v, lit) && innermost(v))
      if (press !== lit.press) {
        activity.relit = true
        if (press) {
          lit.x = beam.x - m.screenX
          lit.y = beam.y - m.screenY
          lit.onBlob = onBlob(lit) && (Math.abs(beam.x - lit.sx) > lit.hx || Math.abs(beam.y - lit.sy) > lit.hy)
        }
      }
      lit.press = press
    }
    const light = lit ? shineOf(lit, m) : null
    if (light) set('uLight', light[0] / unit, light[1] / unit, light[2] / unit, light[3])
    else set('uLight', 0, 0, 1, 0)
    // The glass it melts into (COHESION), as its shader takes them (see uNear in FRAGMENT).
    const near = v.button === true && COHESION.on ? nears.get(v) : undefined
    const count = near ? Math.min(NEAR, near.length / NEAR_VALUES) : 0
    set('uNearCount', count)
    if (count) set('uNearFade', Math.max(0.01, COHESION.lightFade))
    for (let i = 0; i < count; i++) {
      const names = NEAR_NAMES[i]
      const pair = NEAR_PAIR[i]
      if (!near || !names || !pair) break
      for (const [j, name] of names.entries()) {
        const at = i * NEAR_VALUES + j * 4
        set(name, near[at] ?? 0, near[at + 1], near[at + 2], near[at + 3])
      }
      const at = (i + 1) * NEAR_VALUES
      set(pair, near[at - 2] ?? 0, near[at - 1])
    }
    // The same layers and the same uniforms as the frame on the canvas: nothing to draw.
    if (fresh && on.sent.length === sent.length && sent.every((value, i) => value === on.sent[i])) return
    on.sent = sent.slice()
    // The shared GL canvas only grows; each view is drawn into its bottom-left corner.
    if (glCanvas.width < devW || glCanvas.height < devH) {
      glCanvas.width = Math.max(glCanvas.width, devW)
      glCanvas.height = Math.max(glCanvas.height, devH)
    }
    gl.viewport(0, 0, devW, devH)
    // What lies beneath, what rides on top and what surrounds the glass: the pictures taken on
    // this frame are uploaded, the others are the ones this view already has.
    gl.activeTexture(gl.TEXTURE0)
    if (p && layers) p.held = upload(p.back, layers.back.canvas, true, part)
    else gl.bindTexture(gl.TEXTURE_2D, p?.back.tex ?? blank.back)
    gl.activeTexture(gl.TEXTURE1)
    if (p && layers?.front && fronted) upload(p.front, layers.front.canvas, false)
    else gl.bindTexture(gl.TEXTURE_2D, (fronted && p?.front.tex) || blank.front)
    gl.activeTexture(gl.TEXTURE2)
    if (picture) upload(picture.pic, around.canvas, true)
    else gl.bindTexture(gl.TEXTURE_2D, (f && mirrored.get(v)?.pic.tex) || blank.back)
    send()
    // The frost's own pass (FROST_PASS): on large, softly frosted glass the frost is drawn first,
    // into a smaller picture that the glass then reads.
    const sigma = r && !blob?.material ? Math.max(0, r.blur ?? 0) * Math.min(1, Math.max(0.05, k.frostEdge ?? 1)) * dpr : 0
    const texel = sigma >= FROST_PASS.sigma && 4 * m.hx * m.hy * dpr * dpr >= FROST_PASS.area ? Math.min(FROST_PASS.most, Math.floor(sigma / FROST_PASS.texel)) : 0
    const fw = texel >= 2 ? Math.ceil(devW / texel) + 1 : 0
    const fh = texel >= 2 ? Math.ceil(devH / texel) + 1 : 0
    if (texel >= 2 && frostRoom(fw, fh)) {
      const sx = 1 / (texel * frostPic.w)
      const sy = 1 / (texel * frostPic.h)
      // The picture is not bound while it is drawn into.
      gl.activeTexture(gl.TEXTURE3)
      gl.bindTexture(gl.TEXTURE_2D, blank.front)
      gl.bindFramebuffer(gl.FRAMEBUFFER, frostPic.fbo)
      // Nothing of what it held is kept: a GPU that draws in tiles need not load it back.
      gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0])
      gl.viewport(0, 0, fw, fh)
      gl.uniform4f(frostPassAt, 1, texel, sx, sy)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, devW, devH)
      gl.bindTexture(gl.TEXTURE_2D, frostPic.tex)
      gl.uniform4f(frostPassAt, 2, texel, sx, sy)
      frostPassHeld = 2
    } else if (frostPassHeld) {
      gl.uniform4f(frostPassAt, 0, 1, 0, 0)
      frostPassHeld = 0
    }
    // Only where this frame is anything but empty (see `shownOf`): the rest of the canvas is cleared.
    const only = shownOf(m, dpr, devW, devH, count, !!glow?.halo)
    if (only) {
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(only.x, devH - only.y - only.h, only.w, only.h)
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    v.ctx.clearRect(0, 0, devW, devH)
    if (only) {
      gl.disable(gl.SCISSOR_TEST)
      v.ctx.drawImage(glCanvas, only.x, glCanvas.height - devH + only.y, only.w, only.h, only.x, only.y, only.w, only.h)
    } else v.ctx.drawImage(glCanvas, 0, glCanvas.height - devH, devW, devH, 0, 0, devW, devH)
    v.drawn?.()
  }
  return draw
}
