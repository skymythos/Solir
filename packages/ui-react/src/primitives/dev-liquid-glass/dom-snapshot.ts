// dom-snapshot — paints a DOM subtree into a Canvas2D context at its on-screen position.
//
// A WebGL lens cannot read the page's pixels, so glass that bends the page needs the
// page as a texture. This paints a good-enough picture of it: backgrounds (colours,
// gradients and images, with their size, position and repeat), rounded borders, text,
// inline SVG icons, canvases, images and video (with object-fit) and backdrop blur.
// Siblings are painted in CSS order: negative z-index, content, positioned, positive z-index.
// It is not a browser renderer: no shadows, conic gradients, masks, rotation or
// ::before/::after. An image from another origin is requested again with CORS; if its
// server does not allow that it is left out, because a canvas such an image has touched
// can never become a WebGL texture. Used by `material="clear"` glass, by GlassBadge and,
// through `drawAround`, for what every rim mirrors of the page around it.
//
import { type Box, isVisibleColor, isClean, isLoaded, imageCopy, drawFitted, drawSvg } from './snapshot-images'
import { paintBackgrounds } from './snapshot-backgrounds'

// ── Text and backdrop blur ───────────────────────────────────────────────────

/** Draws one text node line by line, where the page laid it out and in its own font. */
function drawText(
  ctx: CanvasRenderingContext2D,
  node: Text,
  style: CSSStyleDeclaration,
  originX: number,
  originY: number,
  lang: string | undefined,
  isVisible: (rect: DOMRect) => boolean,
  range: Range,
) {
  const raw = node.textContent ?? ''
  let text = raw.replace(/\s+/g, ' ').trim()
  if (!text) return
  range.selectNodeContents(node)
  const lines = [...range.getClientRects()].filter((rect) => rect.width > 0.5)
  // No line of it shows: its font is not set up and nothing is measured.
  if (!lines.some(isVisible)) return
  // The page shows the transformed text. Upper and lower case follow the page's
  // language (Turkish i → İ); browsers capitalise without it.
  const transform = style.textTransform
  if (transform === 'uppercase') text = text.toLocaleUpperCase(lang)
  else if (transform === 'lowercase') text = text.toLocaleLowerCase(lang)
  else if (transform === 'capitalize') text = text.replace(/(^|\s)(\S)/g, (_, gap: string, letter: string) => gap + letter.toUpperCase())
  const rtl = style.direction === 'rtl'
  ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  if ('letterSpacing' in ctx) ctx.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing
  ctx.direction = rtl ? 'rtl' : 'ltr'
  ctx.textAlign = 'left'
  ctx.fillStyle = style.color
  ctx.textBaseline = 'alphabetic'
  const metrics = ctx.measureText('Hgİş')
  const ascent = metrics.fontBoundingBoxAscent
  const descent = metrics.fontBoundingBoxDescent
  const space = ctx.measureText(' ').width
  // Fill each line with as many words as fit (a single line takes them all).
  const words = text.split(' ')
  let next = 0
  lines.forEach((rect, i) => {
    let line = ''
    if (i === lines.length - 1) line = words.slice(next).join(' ')
    else {
      while (next < words.length) {
        const word = words[next]
        if (word === undefined) break
        let candidate = word
        if (line) candidate = line + ' ' + word
        if (line && ctx.measureText(candidate).width > rect.width + 1) break
        line = candidate
        next++
      }
    }
    if (!line || !isVisible(rect)) return
    // A leading space takes room only after an inline neighbour (not at the start of a
    // block): then the line box is wider than its words, and the text starts further in.
    const lead = i === 0 && !rtl && /^\s/.test(raw) && rect.width - ctx.measureText(line).width > space * 0.5 ? space : 0
    const baseline = rect.top - originY + (rect.height - (ascent + descent)) / 2 + ascent
    ctx.fillText(line, rect.left - originX + lead, baseline)
  })
}

let scratch: HTMLCanvasElement | undefined

/**
 * Blurs a box of the canvas in place (the counterpart of `backdrop-filter: blur()`).
 * Like CSS, only what is inside the box is blurred and its edge pixels repeat outwards,
 * so content next to a frosted bar does not bleed into it.
 */
function blurBackdrop(ctx: CanvasRenderingContext2D, box: Box, radius: number, blurPx: number) {
  const matrix = ctx.getTransform()
  const scale = matrix.a
  // (A context may be scaled a hair differently each way: the engine fits a small picture to its canvas.)
  const scaleY = matrix.d
  const left = Math.max(0, Math.floor(box.x * scale + matrix.e))
  const top = Math.max(0, Math.floor(box.y * scaleY + matrix.f))
  const w = Math.min(ctx.canvas.width, Math.ceil((box.x + box.w) * scale + matrix.e)) - left
  const h = Math.min(ctx.canvas.height, Math.ceil((box.y + box.h) * scaleY + matrix.f)) - top
  if (w < 1 || h < 1) return
  const pad = Math.ceil(blurPx * scale * 3)
  scratch ??= document.createElement('canvas')
  scratch.width = w + 2 * pad
  scratch.height = h + 2 * pad
  const copy = scratch.getContext('2d')
  if (!copy) return
  copy.imageSmoothingEnabled = false
  copy.drawImage(ctx.canvas, left, top, w, h, pad, pad, w, h)
  copy.drawImage(scratch, pad, pad, 1, h, 0, pad, pad, h)
  copy.drawImage(scratch, pad + w - 1, pad, 1, h, pad + w, pad, pad, h)
  copy.drawImage(scratch, 0, pad, w + 2 * pad, 1, 0, 0, w + 2 * pad, pad)
  copy.drawImage(scratch, 0, pad + h - 1, w + 2 * pad, 1, 0, pad + h, w + 2 * pad, pad)
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(box.x, box.y, box.w, box.h, radius)
  ctx.clip()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.clearRect(left, top, w, h)
  ctx.filter = `blur(${blurPx * scale}px)`
  ctx.drawImage(scratch, left - pad, top - pad)
  ctx.restore()
}

// ── The walk ─────────────────────────────────────────────────────────────────

/**
 * Where a child paints among its siblings (CSS 2.1 appendix E, per parent):
 * 0 negative z-index, 1 content in the flow, 2 positioned and stacking boxes, 3 positive z-index.
 */
function layerOf(style: CSSStyleDeclaration, inFlexOrGrid: boolean): [layer: number, z: number] {
  const positioned = style.position !== 'static'
  const z = (positioned || inFlexOrGrid) && style.zIndex !== 'auto' ? parseInt(style.zIndex, 10) || 0 : 0
  if (z) return [z < 0 ? 0 : 3, z]
  const stacks =
    positioned ||
    style.opacity !== '1' ||
    style.transform !== 'none' ||
    style.filter !== 'none' ||
    style.isolation === 'isolate' ||
    (style.backdropFilter || 'none') !== 'none'
  return [stacks ? 2 : 1, 0]
}

type DomSnapshotOptions = {
  /**
   * The viewport point that lands on the context's origin, in CSS px.
   * Pass a `getBoundingClientRect()` result; only `left` and `top` are read.
   */
  origin: { left: number; top: number }
  /** Visit only elements whose box intersects this viewport rectangle. */
  region?: { left: number; top: number; right: number; bottom: number }
  /**
   * Fixed and sticky elements are painted only where they reach this viewport rectangle (default:
   * wherever they reach the region). For a picture taken wider than what is read from it now: what
   * is pinned to the viewport is no part of the page around, and would be left behind by a scroll.
   */
  pinnedIn?: { left: number; top: number; right: number; bottom: number }
  /** Return true to leave an element and everything inside it out. */
  skip?: (element: Element) => boolean
  /** Called when an image or an SVG that was not ready has loaded: draw again. */
  onStale?: () => void
  /** Any string that changes when icon colours may have changed, such as the theme name. */
  cacheKey?: string
  /**
   * Filled in by the walk, for a caller that wants to know whether its picture survives a scroll:
   * `pinned` gets every fixed or sticky element met, `touched` says one of them reaches the region,
   * and `loose` that something painted may move by itself (an animation, an inline transform, a fixed background).
   */
  found?: { pinned: Element[]; touched: boolean; loose: boolean }
}

/**
 * Paints `root` and everything inside it into `ctx`. The context must already be
 * scaled so that one unit is one CSS px. Boxes that clip their overflow clip their
 * children; fixed and sticky elements are painted last, on top.
 */
/** A computed `clip-path` of the `inset()` or `path()` kind as a canvas path; anything else is not clipped. */
function clipShape(value: string, box: Box): Path2D | null {
  if (!value || value === 'none') return null
  const path = /^path\((?:[a-z-]+\s*,\s*)?["'](.*)["']\)$/s.exec(value)
  if (path) {
    const shape = new Path2D()
    shape.addPath(new Path2D(path[1]), new DOMMatrix().translate(box.x, box.y))
    return shape
  }
  const inset = /^inset\((.*)\)$/s.exec(value)
  if (!inset?.[1]) return null
  const [sides = '', round = ''] = inset[1].split(/\s+round\s+/)
  const length = (token: string, of: number) => (token.endsWith('%') ? (parseFloat(token) / 100) * of : parseFloat(token) || 0)
  const [first = '', second = first, third = first, fourth = second] = sides.trim().split(/\s+/)
  const top = length(first, box.h)
  const right = length(second, box.w)
  const bottom = length(third, box.h)
  const left = length(fourth, box.w)
  const w = Math.max(0, box.w - left - right)
  const h = Math.max(0, box.h - top - bottom)
  const shape = new Path2D()
  const radius = length(round.trim().split(/\s+/)[0] ?? '', Math.min(w,h))
  shape.roundRect(box.x + left, box.y + top, w, h, Math.min(radius, w / 2, h / 2))
  return shape
}

/** Screen-reader-only text (a 1 px square) and empty boxes: never painted. */
const isEmpty = (rect: DOMRect) => rect.width <= 0 || rect.height <= 0 || (rect.width <= 1 && rect.height <= 1)

let locale: { of: string; is: string | undefined } | undefined
/** The page's language as a locale, worked out once for each value of `lang`. */
function localeOf(lang: string) {
  if (locale?.of === lang) return locale.is
  let is: string | undefined
  try {
    is = Intl.getCanonicalLocales(lang)[0]
  } catch {
    // Not a language tag: the default locale's rules apply.
  }
  locale = { of: lang, is }
  return is
}

export function drawDom(ctx: CanvasRenderingContext2D, root: Element, options: DomSnapshotOptions) {
  const { origin, region, pinnedIn, skip, onStale, cacheKey = document.documentElement.className, found } = options
  const originX = origin.left
  const originY = origin.top
  const deferred: { element: Element; opacity: number }[] = []
  const intersects = (rect: DOMRect) =>
    !region || (rect.right > region.left && rect.left < region.right && rect.bottom > region.top && rect.top < region.bottom)
  const lang = localeOf(document.documentElement.lang)
  const range = document.createRange()

  const walk = (element: Element, parentOpacity: number, isDeferred = false, style = getComputedStyle(element), measured?: DOMRect) => {
    if (skip?.(element)) return
    if (style.display === 'none' || style.visibility === 'hidden') return
    const opacity = parentOpacity * Number(style.opacity)
    if (opacity < 0.01) return
    if (!isDeferred && element !== root && (style.position === 'fixed' || style.position === 'sticky')) {
      deferred.push({ element, opacity: parentOpacity })
      found?.pinned.push(element)
      return
    }
    const drawChildren = () => {
      const inFlexOrGrid = /flex|grid/.test(style.display)
      const children: { node: ChildNode; childStyle: CSSStyleDeclaration | null; layer: number; z: number; rect?: DOMRect }[] = []
      for (const node of element.childNodes) {
        if (!(node instanceof Element)) {
          children.push({ node, childStyle: null, layer: 1, z: 0 })
          continue
        }
        const childStyle = getComputedStyle(node)
        // Most siblings on the way down to the region lie outside it, and nothing of such a box is
        // painted (see `walk`): it is left out here, before its place among its siblings is worked
        // out, which takes most of what is read of an element. Kept whatever its box: an element
        // pinned to the viewport (it is met again at the end, and reported in `found`) and one
        // without a box of its own (`display: contents`).
        let rect: DOMRect | undefined
        if (childStyle.position !== 'fixed' && childStyle.position !== 'sticky' && childStyle.display !== 'contents') {
          rect = node.getBoundingClientRect()
          if (isEmpty(rect) || !intersects(rect)) continue
        }
        const [layer, z] = layerOf(childStyle, inFlexOrGrid)
        children.push({ node, childStyle, layer, z, rect })
      }
      // The sort is stable: within a layer, document order.
      children.sort((a, b) => a.layer - b.layer || a.z - b.z)
      for (const { node, childStyle, rect } of children) {
        if (childStyle) walk(node as Element, opacity, false, childStyle, rect)
        else if (node.nodeType === Node.TEXT_NODE) {
          ctx.globalAlpha = opacity
          drawText(ctx, node as Text, style, originX, originY, lang, intersects, range)
        }
      }
    }
    if (style.display === 'contents') {
      drawChildren()
      return
    }
    // (Nothing on the page moves during a walk: a box measured among its siblings is still right.)
    const rect = measured ?? element.getBoundingClientRect()
    // Screen-reader-only text (a 1 px square) and empty boxes are not painted, a hairline is;
    // nothing outside the region is visited.
    if (isEmpty(rect) || !intersects(rect)) return
    if (found) {
      if (isDeferred) found.touched = true
      else if (!found.loose) {
        // A transform from a stylesheet stays put (a centred box); one written inline is a script's, and may follow the scroll.
        const inline = (element as HTMLElement).style as CSSStyleDeclaration | undefined
        found.loose =
          style.animationName !== 'none' ||
          (style.backgroundImage !== 'none' && style.backgroundAttachment.includes('fixed')) ||
          (!!inline && !!(inline.transform || inline.translate || inline.rotate || inline.scale))
      }
    }
    const box: Box = { x: rect.left - originX, y: rect.top - originY, w: rect.width, h: rect.height }
    // A `clip-path` (inset or path) cuts the box and everything inside it, as on screen.
    const shape = clipShape(style.clipPath, box)
    if (shape) {
      ctx.save()
      ctx.clip(shape)
    }
    try {
      paintBox(element, style, rect, box, opacity, drawChildren)
    } finally {
      if (shape) ctx.restore()
    }
  }
  const paintBox = (element: Element, style: CSSStyleDeclaration, rect: DOMRect, box: Box, opacity: number, drawChildren: () => void) => {
    const radius = Math.min(parseFloat(style.borderTopLeftRadius) || 0, rect.width / 2, rect.height / 2)
    // Frosted veil (backdrop-filter: blur): blur what is already painted beneath it first,
    // otherwise text behind a translucent veil shows up sharp in the glass.
    const backdropBlur = /blur\(([\d.]+)px\)/.exec(style.backdropFilter)
    if (backdropBlur) blurBackdrop(ctx, box, radius, Number(backdropBlur[1]))
    ctx.globalAlpha = opacity
    // `background-clip: text` paints the background inside the letters only: no box.
    const hasBox = style.backgroundClip !== 'text'
    if (hasBox && isVisibleColor(style.backgroundColor)) {
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.w, box.h, radius)
      ctx.fillStyle = style.backgroundColor
      ctx.fill()
    }
    if (hasBox && style.backgroundImage !== 'none') {
      // The part of the box inside the region: only the tiles that reach it are painted.
      const bounds = { ...box }
      if (region) {
        bounds.x = Math.max(box.x, region.left - originX)
        bounds.y = Math.max(box.y, region.top - originY)
        bounds.w = Math.min(box.x + box.w, region.right - originX) - bounds.x
        bounds.h = Math.min(box.y + box.h, region.bottom - originY) - bounds.y
      }
      // A fixed background is laid out in the viewport, whatever the element's box.
      const area: Box = style.backgroundAttachment.includes('fixed') ? { x: -originX, y: -originY, w: innerWidth, h: innerHeight } : box
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.w, box.h, radius)
      ctx.clip()
      paintBackgrounds(ctx, style, area, bounds, onStale)
      ctx.restore()
    }
    const borderWidth = parseFloat(style.borderTopWidth) || 0
    if (borderWidth > 0 && style.borderTopStyle !== 'none' && isVisibleColor(style.borderTopColor)) {
      ctx.beginPath()
      ctx.roundRect(box.x + borderWidth / 2, box.y + borderWidth / 2, box.w - borderWidth, box.h - borderWidth, Math.max(0, radius - borderWidth / 2))
      ctx.lineWidth = borderWidth
      ctx.strokeStyle = style.borderTopColor
      ctx.setLineDash(style.borderTopStyle === 'dashed' ? [4, 3] : [])
      ctx.stroke()
      ctx.setLineDash([])
    }
    if (element instanceof SVGSVGElement) {
      drawSvg(ctx, element, style.color, box, onStale, cacheKey)
      return
    }
    if (element instanceof HTMLCanvasElement) {
      if (element.width && element.height && isClean(element)) ctx.drawImage(element, box.x, box.y, box.w, box.h)
      return
    }
    if (element instanceof HTMLImageElement) {
      const src = element.currentSrc || element.src
      if (!src) return
      // The element itself when the canvas stays readable, otherwise our own CORS copy.
      const image = element.complete && element.naturalWidth && isClean(element, src) ? element : imageCopy(src)
      if (isLoaded(image, onStale) && isClean(image, src)) drawFitted(ctx, image, image.naturalWidth, image.naturalHeight, box, radius, style)
      return
    }
    if (element instanceof HTMLVideoElement) {
      // The current frame; `live` glass follows the playback.
      if (element.readyState >= 2 && element.videoWidth && isClean(element, element.currentSrc)) drawFitted(ctx, element, element.videoWidth, element.videoHeight, box, radius, style)
      return
    }
    const clips = element !== root && style.overflow !== 'visible' && element !== document.body && element !== document.documentElement
    if (clips) {
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.w, box.h, radius)
      ctx.clip()
    }
    drawChildren()
    if (clips) ctx.restore()
  }
  walk(root, 1)
  for (const {element,opacity} of deferred) {
    if (pinnedIn) {
      const rect = element.getBoundingClientRect()
      if (!(rect.right > pinnedIn.left && rect.left < pinnedIn.right && rect.bottom > pinnedIn.top && rect.top < pinnedIn.bottom)) continue
    }
    walk(element, opacity, true)
  }
  ctx.globalAlpha = 1
}

/**
 * Paints what surrounds a box of the viewport, `reach` px past it on every side, with the box's
 * top-left on the context's origin: what a glass rim mirrors (`GlassLens.reflection`).
 */
export function drawAround(
  ctx: CanvasRenderingContext2D,
  root: Element,
  box: { left: number; top: number; width: number; height: number },
  reach: number,
  options: Pick<DomSnapshotOptions, 'skip' | 'onStale'>,
) {
  drawDom(ctx, root, {
    ...options,
    origin: box,
    region: { left: box.left - reach, top: box.top - reach, right: box.left + box.width + reach, bottom: box.top + box.height + reach },
  })
}
