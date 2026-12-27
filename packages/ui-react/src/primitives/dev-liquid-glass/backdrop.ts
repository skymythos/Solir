import type { GlassView, Rgb, GlassEngine } from './glass-types'
import { drawDom } from './dom-snapshot'
import { rgbCss } from './glass-motion'

/**
 * Glass with room in its picture of the page (`slack`) that has come to rest away from where
 * the picture was taken takes one where it now is, `after` ms after it was last drawn. A
 * picture of the page is the most a frame of glass can cost, so none is taken while any such
 * glass still moves (a tile that has come to rest waits for the others), and no two glasses
 * take theirs on the same frame: `apart` ms lie between one and the next.
 */
const SETTLE = { after: 120, apart: 50 }
/** When the next of those pictures may be taken, and when glass with room in its picture last moved. */
let settleFrom = 0
let movedAt = 0
/**
 * Asks for a picture of the page once things have come to rest (SETTLE): `take` runs when no
 * glass with room in its picture still moves and no other glass has just taken its own. `hold`
 * is given the timer each time one is set, and 0 once `take` has run: clear it to call the
 * picture off. (GlassPopup's surfaces ask through it too: one queue for the page.)
 */
function whenSettled(hold: (timer: number) => void, take: () => void) {
  const settle = () => {
    const wait = Math.max(settleFrom, movedAt + SETTLE.after) - performance.now()
    if (wait > 0) return hold(window.setTimeout(settle, wait))
    settleFrom = performance.now() + SETTLE.apart
    hold(0)
    take()
  }
  hold(window.setTimeout(settle, SETTLE.after))
}

export function createPage() {
  const page = {
    canvas: document.createElement('canvas'),
    ctx: null as CanvasRenderingContext2D | null,
    key: '',
    at: 0,
    stale: true,
    /** The surface colour the picture was last filled with. */
    fill: '',
    // Where the glass and the page were when the picture was taken, and what the walk found:
    // elements pinned to the viewport, and whether everything else scrolls as one piece.
    size: '',
    lx: 0,
    ly: 0,
    sx: 0,
    sy: 0,
    pinned: [] as Element[],
    /** Those of them the glass touched when the picture was taken, the only ones painted into it, and where, measured from the glass's place then. */
    painted: [] as Element[],
    pins: [] as { left: number; top: number; right: number; bottom: number }[],
    rigid: false,
    // A picture with room to spare (`slack`): how much each way (device px), the scale and offset
    // it was drawn at, and the part of the page it holds, measured from where the glass was.
    ex: 0,
    ey: 0,
    a: 1,
    d: 1,
    e: 0,
    f: 0,
    box: { left: 0, top: 0, right: 0, bottom: 0 },
    /** The size of the glass's canvas and the place the picture was read from, the last time it was. */
    read: '',
    /** A scroll asked for the frame being drawn: the page went by as one piece, nothing behind the glass changed. */
    scrolled: false,
    timer: 0,
    /** The glass this one melted into when the picture was taken (COHESION): left out of it. */
    near: undefined as Element[] | undefined,
  }
  return page
}

interface PagePaint {
  page: ReturnType<typeof createPage>
  host: HTMLElement
  view: GlassView
  engine: GlassEngine
  backdrop?: string
  except?: string
  live: boolean
  roomX: number
  roomY: number
  w: number
  h: number
  surface: Rgb
  padX: number
  padTop: number
  padBottom: number
  spare: number
}

export function paintPage(back: CanvasRenderingContext2D, options: PagePaint) {
  const { page, host, view, engine, backdrop, except, live, roomX, roomY } = options
  const { w, h, surface, padX, padTop, padBottom, spare } = options
  back.translate(padX, padTop)
  const fill = rgbCss(surface)
  const recoloured = fill !== page.fill
  page.fill = fill
  back.fillStyle = fill
  back.fillRect(-padX, -padTop, w + 2 * padX + spare, h + padTop + padBottom)
  const root = (backdrop ? host.closest(backdrop) : null) ?? document.body
  const r = host.getBoundingClientRect()
  const lx = r.left + (r.width - w) / 2
  const ly = r.top + (r.height - h) / 2
  const target = back.canvas
  const key = `${target.width}:${target.height}:${Math.round(lx * 2)}:${Math.round(ly * 2)}:${Math.round(scrollX)}:${Math.round(scrollY)}`
  const now = performance.now()
  if (!page.ctx) page.ctx = page.canvas.getContext('2d')
  const region = { left: lx - padX, top: ly - padTop, right: lx + w + padX, bottom: ly + h + padBottom }
  // How far the glass has gone over the page since the picture was taken.
  const dx = lx - page.lx + scrollX - page.sx
  const dy = ly - page.ly + scrollY - page.sy
  // Scrolling with the page, the glass keeps the same page behind it: the picture it has
  // is still right. Not when something in it moves by itself, or is pinned to the
  // viewport (a sticky header) and is in what the glass reads: in the page as it is
  // now, or in the picture, where it was painted when that was taken.
  // Without a scroll since, what is pinned is as still as the rest of the page: the
  // picture is only short of a pinned element the glass has come to since (it holds
  // those the glass touched when it was taken, and no other).
  const touching = page.pinned.filter((el) => {
    const b = el.getBoundingClientRect()
    return b.width > 0 && b.height > 0 && b.right > region.left && b.left < region.right && b.bottom > region.top && b.top < region.bottom
  })
  const still =
    scrollX === page.sx && scrollY === page.sy
      ? touching.every((el) => page.painted.includes(el))
      : page.rigid && !touching.length && !page.pins.some((b) => b.right > dx - padX && b.left < dx + w + padX && b.bottom > dy - padTop && b.top < dy + h + padBottom)
  const rides = !live && still && page.size === `${target.width}:${target.height}` && Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05
  // A picture taken with room to spare (`slack`) still holds the page behind glass that
  // has moved or grown since, as long as all the glass reads lies inside it: the same
  // picture is read from where the glass now is. Under the same terms as a scroll.
  // The page is still (that is what `slack` says), so the picture's age is not held
  // against it: glass asked to draw again where it already was reads the one it has.
  const at = back.getTransform()
  const moved = key !== page.key
  // (A twentieth of a px either way, as a scroll is given: glass with no room one way has not moved that way.)
  const holds =
    !live &&
    page.ex + page.ey > 0 &&
    still &&
    at.a === page.a &&
    at.d === page.d &&
    dx - padX > page.box.left - 0.05 &&
    dy - padTop > page.box.top - 0.05 &&
    dx + w + padX < page.box.right + 0.05 &&
    dy + h + padBottom < page.box.bottom + 0.05
  const byScroll = page.scrolled
  page.scrolled = false
  // Glass this one melts into (COHESION) is the same body now: the picture leaves it out.
  if (page.near !== view.near) {
    page.near = view.near
    page.stale = true
  }
  // The page is re-painted when the glass moves over it, and at most every 120 ms otherwise.
  // `live` reads it again every frame at 60 Hz, and every second or third frame on a faster display.
  // Not while the page scrolls and the glass rides along (`carried`): nothing behind it
  // changes then, and a picture every 120 ms of a scroll is a hitch every 120 ms on a
  // phone. It takes one once the scroll has ended instead, for what the scroll brought in.
  // (Glass inside its picture takes the next one where it comes to rest, or at once
  // when the colour of the page itself has changed: a theme.)
  const aged = now - page.at > (live ? 12 : 120)
  const carried = rides && byScroll
  const again = !!page.ctx && (page.stale || (holds ? recoloured : (moved && !rides) || (aged && !carried)))
  clearTimeout(page.timer)
  page.timer = 0
  if (page.ctx && again) {
    page.stale = false
    page.key = key
    page.at = now
    page.size = `${target.width}:${target.height}`
    page.lx = lx
    page.ly = ly
    page.sx = scrollX
    page.sy = scrollY
    const rx = live ? 0 : roomX
    const ry = live ? 0 : roomY
    const ex = Math.round(rx * at.a)
    const ey = Math.round(ry * at.d)
    page.ex = ex
    page.ey = ey
    page.a = at.a
    page.d = at.d
    page.e = at.e
    page.f = at.f
    page.box = { left: -padX - rx, top: -padTop - ry, right: w + padX + rx, bottom: h + padBottom + ry }
    const reach = { left: region.left - rx, top: region.top - ry, right: region.right + rx, bottom: region.bottom + ry }
    if (page.canvas.width !== target.width + 2 * ex || page.canvas.height !== target.height + 2 * ey) {
      page.canvas.width = target.width + 2 * ex
      page.canvas.height = target.height + 2 * ey
    }
    const pc2 = page.ctx
    pc2.setTransform(1, 0, 0, 1, 0, 0)
    pc2.clearRect(0, 0, page.canvas.width, page.canvas.height)
    pc2.setTransform(at.a, at.b, at.c, at.d, at.e + ex, at.f + ey)
    const found = { pinned: [] as Element[], touched: false, loose: false }
    drawDom(pc2, root, {
      origin: { left: lx, top: ly },
      region: reach,
      // (What is pinned to the viewport is pictured where the glass itself is, not in the room around it.)
      pinnedIn: region,
      skip: (el) => el === host || el.hasAttribute('data-glass-skip') || !!view.near?.includes(el) || (!!except && el.matches(except)),
      onStale: () => {
        page.stale = true
        view.dirty = true
        engine.wake()
      },
      found,
    })
    page.pinned = found.pinned
    page.rigid = !found.loose
    page.painted = []
    page.pins = []
    for (const el of found.touched ? found.pinned : []) {
      const b = el.getBoundingClientRect()
      if (!(b.width > 0 && b.height > 0 && b.right > region.left && b.left < region.right && b.bottom > region.top && b.top < region.bottom)) continue
      page.painted.push(el)
      page.pins.push({ left: b.left - lx, top: b.top - ly, right: b.right - lx, bottom: b.bottom - ly })
    }
  }
  back.save()
  back.setTransform(1, 0, 0, 1, 0, 0)
  // Whole device pixels: the picture is not resampled on the way.
  const kept = holds && !again
  const ox = kept ? -Math.round(page.ex + page.a * dx + page.e - at.e) : -page.ex
  const oy = kept ? -Math.round(page.ey + page.d * dy + page.f - at.f) : -page.ey
  back.drawImage(page.canvas, ox, oy)
  back.restore()
  // Away from where the picture was taken, or asked to draw again with one that has
  // aged: once the glass has been still for a moment it takes a picture of its own,
  // where it rests. One glass at a time (SETTLE). A scroll is no reason for glass with
  // room in its picture (the page is still by its own word); other glass that a scroll
  // carried along takes one picture after it.
  if (kept ? !rides || (!byScroll && now - page.at > SETTLE.after) : carried && aged && !again) {
    whenSettled(
      (timer) => (page.timer = timer),
      () => {
        page.stale = true
        view.repaint = true
        engine.wake()
      },
    )
  }
  // The same picture of the page, read from the same place as last time: the engine keeps its texture.
  const read = `${target.width}:${target.height}:${ox}:${oy}`
  const shifted = read !== page.read
  page.read = read
  if (kept && shifted) movedAt = now
  return again || recoloured || shifted
}
