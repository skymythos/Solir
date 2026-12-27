import type { GlassView, GlassLens } from './glass-types'
import { clamp } from './glass-motion'
import { VERTEX, FRAGMENT } from './shader'

// Shared canvases for textured lenses: what lies beneath, and what rides on top.
// Each view keeps its own pair of textures, so a frame that only moves the light re-uses them.
const layer = () => {
  const canvas = document.createElement('canvas')
  return { canvas, ctx: canvas.getContext('2d') }
}
/** A picture on the GPU, and the size its storage was made for (0 = none yet). */
type Picture = { tex: WebGLTexture | null; w: number; h: number }
/** A part of a picture, in its px, the top row first. */
export type Part = { x: number; y: number; w: number; h: number }
type Layer = ReturnType<typeof layer>
export type Layers = { back: Layer; front: Layer | null; used: number }
/** `held`: what of the page's picture its texture holds (refraction.part), null = all of it. */
export type Painted = { back: Picture; front: Picture; w: number; h: number; skip: number; at: number; held: Part | null }
/** `busy`: a picture is due (or was taken) while something on the page moved or was lit: it is taken once all is still. */
export type Mirrored = { pic: Picture; w: number; h: number; at: number; left: number; top: number; reach: number; due: boolean; timer: number; busy: boolean }

export type Graphics = NonNullable<ReturnType<typeof createGraphics>>

export function createGraphics() {
  const glCanvas = document.createElement('canvas')
  const gl = glCanvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false })
  if (!gl) return null
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)
    if (!s) return null
    gl.shaderSource(s, src)
    gl.compileShader(s)
    return s
  }
  const vs = compile(gl.VERTEX_SHADER, VERTEX)
  const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT)
  const program = gl.createProgram()
  if (!vs || !fs || !program) return null
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  // A shader's own status is asked for only when linking fails: every such question waits for
  // the GPU, and a program that linked has answered it.
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    for (const s of [vs, fs]) if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.warn('[liquid-glass] shader failed to compile', gl.getShaderInfoLog(s))
    return null
  }
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const attr = gl.getAttribLocation(program, 'a')
  gl.enableVertexAttribArray(attr)
  gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 0, 0)

  const filters = (mipmapped: boolean) => {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmapped ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
  }
  const texture = (mipmapped: boolean) => {
    const tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    filters(mipmapped)
    if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D)
    return tex
  }
  /** The part to upload, copied out of its canvas pixel for pixel (see `upload`). */
  const strip = layer()
  /**
   * Puts a canvas into a picture, on the texture unit that is active. Its storage is made once
   * for a size (with every mip level, where the picture is seen blurred) and a canvas of that size
   * is then written into it in place: asking for a new image on every upload makes the GPU give
   * the texture new storage each time.
   * With `part`, only that part of the canvas is written, once the storage is there: the part it
   * wrote is returned, null for all of it. (The part is copied into a canvas of its own size and
   * that one is uploaded: browsers do not agree on which part of a canvas a sub-rectangle upload
   * takes once it is flipped, as these are.)
   */
  const upload = (to: Picture, from: HTMLCanvasElement, mipmapped: boolean, part?: Part | null): Part | null => {
    const w = from.width
    const h = from.height
    if (!to.tex || to.w !== w || to.h !== h) {
      if (to.tex) gl.deleteTexture(to.tex)
      to.tex = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, to.tex)
      filters(mipmapped)
      gl.texStorage2D(gl.TEXTURE_2D, mipmapped ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, gl.RGBA8, w, h)
      to.w = w
      to.h = h
      part = null
    } else gl.bindTexture(gl.TEXTURE_2D, to.tex)
    if (part && strip.ctx) {
      // The canvas it is copied into only grows (a canvas given a new size is made anew): a part
      // smaller than it is widened to its size, more of the picture and never less.
      const sw = Math.min(w, Math.max(strip.canvas.width, part.w))
      const sh = Math.min(h, Math.max(strip.canvas.height, part.h))
      if (strip.canvas.width !== sw || strip.canvas.height !== sh) {
        strip.canvas.width = sw
        strip.canvas.height = sh
      }
      part = { x: Math.min(part.x, w - sw), y: Math.min(part.y, h - sh), w: sw, h: sh }
      const c = strip.ctx
      c.globalCompositeOperation = 'copy'
      c.imageSmoothingEnabled = false
      c.drawImage(from, part.x, part.y, part.w, part.h, 0, 0, part.w, part.h)
      // Flipped, the part's bottom row lands as many rows up as there are beneath it.
      gl.texSubImage2D(gl.TEXTURE_2D, 0, part.x, h - part.y - part.h, gl.RGBA, gl.UNSIGNED_BYTE, strip.canvas)
    } else {
      part = null
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, from)
    }
    if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D)
    return part ?? null
  }
  const back = layer()
  const front = layer()
  if (!back.ctx || !front.ctx) return null
  // The pair is kept per size, for the sizes last drawn: one pair sized to every view in turn was
  // given a new backing store for each of them, on every frame. The front canvas is made when a
  // painter first asks for one.
  const LAYER_SIZES = 12
  const layersOf = new Map<string, Layers>()
  let layerUse = 0
  const sized = (w: number, h: number) => {
    const l = layer()
    l.canvas.width = w
    l.canvas.height = h
    return l
  }
  const layersFor = (w: number, h: number, fw: number, fh: number) => {
    const key = `${w}x${h}|${fw}x${fh}`
    let l = layersOf.get(key)
    if (!l) {
      if (layersOf.size >= LAYER_SIZES) {
        // The size drawn longest ago gives its canvases back.
        let oldest = ''
        let least = Infinity
        for (const [k, o] of layersOf) if (o.used < least) [oldest, least] = [k, o.used]
        const gone = layersOf.get(oldest)
        for (const o of gone ? [gone.back, gone.front] : []) if (o) o.canvas.width = o.canvas.height = 0
        layersOf.delete(oldest)
      }
      layersOf.set(key, (l = { back: sized(w, h), front: null, used: 0 }))
    }
    if (fw && !l.front) l.front = sized(fw, fh)
    l.used = ++layerUse
    return l
  }
  /**
   * Glass frosted all over shows nothing of the page sharper than its frost: every reading of the
   * page is at mip level log2(0.8 × the frost's softness in device px) − 0.5 or above (frosted in
   * FRAGMENT). The levels beneath that are never read. So the page is painted that many halvings
   * smaller to begin with, `most` at most, and the shader reads it that many levels lower
   * (uBackSkip): a quarter or a sixteenth of the pixels to paint, upload and build mipmaps from,
   * on every frame of live glass. Glass that shows the page sharp anywhere (no frost, a frost
   * mixed with the sharp bend, a blob with a glass of its own) keeps the full picture.
   */
  const BACK_SKIP = { most: 2 }
  const backSkipOf = (m: GlassLens, dpr: number) => {
    const r = m.refraction
    if (!r || m.blob?.material || clamp(r.blurMix ?? 1) < 1) return 0
    const soft = Math.max(0, r.blur ?? 0) * Math.min(1, Math.max(0.05, m.tune?.frostEdge ?? 1)) * dpr
    return soft > 0 ? clamp(Math.floor(Math.log2(soft * 0.8) - 0.5), 0, BACK_SKIP.most) : 0
  }
  const painted = new Map<GlassView, Painted>()
  // A third, small one for what surrounds a lens (its reflection), and each view's own texture of it:
  // where the picture was taken (the canvas's box then, CSS px) and how far past it it reaches.
  const around = layer()
  if (!around.ctx) return null
  /** The pictures of the surroundings taken on this frame. */
  const pictured: Mirrored[] = []
  const mirrored = new Map<GlassView, Mirrored>()
  /** Texels per CSS px of that picture: it is only ever seen blurred. */
  const AROUND_SCALE = 0.5
  /** It is taken again this often, at most (ms). */
  const AROUND_EVERY = 400
  /**
   * While something on the page moves or is lit, a picture already taken is kept, at most this long
   * (ms), and taken again once all is still: taken half way, it would keep a neighbour lit by a
   * press after its light has gone (until something took it again). `live` glass does not wait.
   */
  const AROUND_WAIT = 2000
  /** Something on the page moved or was lit on the last frame, or so far on this one. */
  // What a lens without layers samples (and ignores): a texture unit is never left empty.
  const blank = { back: texture(true), front: texture(false) }
  // (The frost's picture has a texture unit of its own, never left empty either.)
  gl.activeTexture(gl.TEXTURE3)
  gl.bindTexture(gl.TEXTURE_2D, blank.front)
  gl.activeTexture(gl.TEXTURE0)
  /** The page behind a still lens is read again this often while only the light moves (ms). */
  const REPAINT_EVERY = 120
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  gl.uniform1i(gl.getUniformLocation(program, 'uBack'), 0)
  gl.uniform1i(gl.getUniformLocation(program, 'uFront'), 1)
  gl.uniform1i(gl.getUniformLocation(program, 'uAround'), 2)
  /**
   * The frost's own pass. Frost is 32 readings of the page for every pixel of the glass, most of
   * what the GPU does for a frosted card. From `area` device px of glass up, and where the frost
   * is at least `sigma` device px soft, it is first worked out into a picture a fraction of the
   * size: one texel for every (its softness ÷ `texel`) px each way, `most` at most, since a frost
   * that soft has nothing finer to show. The glass then reads that picture, except along its rim
   * (frostDeep in FRAGMENT). Smaller glass gains nothing from a second pass and keeps the one.
   * Measured on the same cards drawn both ways, the two pictures differ by 5 levels in 255 at
   * most, and by more than 1 on fewer than one pixel in a thousand. A blob with a glass of its own (a surface that opens)
   * frosts by a different amount at every point, and keeps the one pass too.
   */
  const FROST_PASS = { area: 150_000, sigma: 5, texel: 2.5, most: 3 }
  gl.uniform1i(gl.getUniformLocation(program, 'uFrostPic'), 3)
  const frostPassAt = gl.getUniformLocation(program, 'uFrostPass')
  const frostPic = { tex: null as WebGLTexture | null, fbo: null as WebGLFramebuffer | null, w: 0, h: 0, broken: false }
  /** Makes room in the frost's picture for w × h texels (it only grows). False where this GPU cannot draw into it. */
  const frostRoom = (w: number, h: number) => {
    if (frostPic.broken) return false
    if (frostPic.tex && frostPic.w >= w && frostPic.h >= h) return true
    const tw = Math.max(frostPic.w, w)
    const th = Math.max(frostPic.h, h)
    if (frostPic.tex) gl.deleteTexture(frostPic.tex)
    frostPic.tex = gl.createTexture()
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, frostPic.tex)
    filters(false)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, tw, th)
    frostPic.fbo ??= gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, frostPic.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, frostPic.tex, 0)
    // Asked once for each size the picture grows to: the answer waits for the GPU.
    frostPic.broken = gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    frostPic.w = tw
    frostPic.h = th
    return !frostPic.broken
  }
  const locations = new Map<string, WebGLUniformLocation | null>()
  const u = (name: string) => {
    if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name))
    return locations.get(name) ?? null
  }
  // Every uniform of a frame goes through `set`, which keeps the values: a view whose frame
  // would come out exactly as the one already on its canvas is not drawn again, and nothing is
  // asked of the GPU for it. A frame that is drawn sends them with `send`: only those that differ
  // from what the program (one for every view) already holds.
  const sent: number[] = []
  const names: string[] = []
  const sizes: number[] = []
  const set = (name: string, a: number, b?: number, c?: number, d?: number) => {
    names.push(name)
    sizes.push(b === undefined ? 1 : c === undefined ? 2 : d === undefined ? 3 : 4)
    sent.push(a, b ?? 0, c ?? 0, d ?? 0)
  }
  const held = new Map<string, [number, number, number, number]>()
  const send = () => {
    for (const [i,name] of names.entries()) {
      const at = i * 4
      const a = sent[at]
      const b = sent[at + 1]
      const c = sent[at + 2]
      const d = sent[at + 3]
      if (a === undefined || b === undefined || c === undefined || d === undefined) throw new Error("Incomplete glass uniform " + name)
      const h = held.get(name)
      if (h && h[0] === a && h[1] === b && h[2] === c && h[3] === d) continue
      if (!h) held.set(name, [a, b, c, d])
      else [h[0], h[1], h[2], h[3]] = [a, b, c, d]
      const to = u(name)
      if (sizes[i] === 1) gl.uniform1f(to, a)
      else if (sizes[i] === 2) gl.uniform2f(to, a, b)
      else if (sizes[i] === 3) gl.uniform3f(to, a, b, c)
      else gl.uniform4f(to, a, b, c, d)
    }
  }
  /** What a view's canvas shows now: its uniforms (empty = nothing usable) and its CSS box. */
  const shown = new WeakMap<GlassView, { sent: number[]; box: string }>()

  return { glCanvas, gl, upload, front, layersFor, backSkipOf, painted, around, pictured, mirrored, AROUND_SCALE, AROUND_EVERY, AROUND_WAIT, blank, REPAINT_EVERY, FROST_PASS, frostPassAt, frostPic, frostRoom, sent, names, sizes, set, send, shown }
}
