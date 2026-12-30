// SPDX-License-Identifier: AGPL-3.0-only
// The panel's ground (the founder's try build 19, 10 Dec; the team's pick A, "Frame light"): the theme's frame light, made by the panel itself on
// its own device pixels (ui/ground/math.ts says how), under everything in the side pane. No picture: the window frame's own lamps, coming in from the
// page's side, on the frame's own colour, so the sidebar and the panel read as one surface lit by one light.
//  - Made once per light, look, colour and size, in a few tens of milliseconds, then still: no work per frame. It is a picture the page paints
//    itself (an uncompressed BMP at the device's own pixels, 1:1): a canvas would be a layer of its own, and the whole chat over it would need one too.
//  - Never stretched: each picture keeps its own pixel size, anchored at the pane's top left (where the light comes in), so while the pane is resized
//    it is cut, not scaled (a scaled dither swims); it is made again 160 ms after the size settles.
//  - Every new ground crossfades over the last (two layers; the old picture is let go once covered), on the panel's motion speed (none with Reduce
//    motion); only the fade itself is composited.
import { useEffect, useRef, useState } from 'react'
import { groundLook, heldOnLight, onGroundLook } from '../tokens'
import { lightBacks } from '@browser/ui/paneInk'
import { diagColourAt, diagPlace, diagStops } from '@browser/ui/frameField'
import grainUrl from '@browser/templates/layer/grain.png'
import { bmpOf, CELL_CSS, cellsOf, frameGround, groundUnder, parseLight, present, type FieldAt, type GroundCells, type Place, type Tile } from './math'

/** Device pixels per pixel of the field the light is made at (a light this soft needs no finer sampling: math.ts present() upsamples it smoothly). */
const FIELD_STEP = 8
/** The settle after the last size change before the ground is made again. */
const SETTLE_MS = 160
/** The crossfade (times the panel's motion scale, ui/premium/ground.css), after which the covered picture is let go. */
const FADE_MS = 180

type Size = { W: number; H: number; dpr: number }
/** The frame's own grain tile (the template layer's url(GRAIN), 128 px laid at 64 px: one speck a device pixel at 2x), read once. */
let grainTile: Promise<{ data: Uint8ClampedArray; size: number } | null> | null = null
function loadGrain(): Promise<{ data: Uint8ClampedArray; size: number } | null> {
  grainTile ??= (async () => {
    const img = new Image(); img.src = grainUrl
    try { await img.decode() } catch { return null }
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
    const g = c.getContext('2d', { willReadFrequently: true }); if (!g) return null
    g.drawImage(img, 0, 0)
    return { data: g.getImageData(0, 0, c.width, c.height).data, size: c.width }
  })()
  return grainTile
}
/** The side panel's place in the window (window pixels): main keeps it 6 px in from the window's right and bottom edges (desktop/agent/panel.cjs framed),
 *  and the panel's own window reports the window's content size (outerWidth / outerHeight of a view are its window's). */
const FRAME_EDGE = 6
function placeOf(W: number, H: number): Place | null {
  const Ww = window.outerWidth, Wh = window.outerHeight, x0 = Ww - FRAME_EDGE - W, y0 = Wh - FRAME_EDGE - H
  return Ww > W && Wh > H && x0 >= 0 && y0 >= 0 ? { Ww, Wh, x0, y0, W, H } : null
}
const HEX = /^#[0-9a-f]{6}$/i
/** 14.10: the pieces that cover what is under them with the ground itself (math.ts groundUnder; ui/premium/ground.css): each is given the ground's colour
 *  under it as --ap-under. A helper's own view (opaque, over the chat) is given the ground's picture itself, placed where it lies. */
const COVERS = '.ap-step__icon:not(:empty), .ap-progress__node, .ap-livemeta__tools'
/** ... and the plates (a step of ink over the ground): each is opaque, so what sits in it or sticks over its content keeps the plate's own colour; a plate
 *  inside another takes the outer one's ground, so the two stay one surface. */
const PLATES = '.ap-ask, .ap-recchoice, .ap-status, .ap-endcard'
const PICTURED = '.ap-subview'
/** How far round a piece its cover reaches (the clearance ring and the soft edge are drawn outside its box). */
const COVER_REACH = 3

export function Ground() {
  const [look, setLook] = useState(groundLook)
  const [size, setSize] = useState<Size | null>(null)
  // the window's size: a panel that keeps its own size while the window changes stands elsewhere in the frame's field
  const [moved, setMoved] = useState(0)
  useEffect(() => {
    let last = `${window.outerWidth}x${window.outerHeight}`, timer = 0
    const check = () => { window.clearTimeout(timer); timer = window.setTimeout(() => { const now = `${window.outerWidth}x${window.outerHeight}`; if (now !== last) { last = now; setMoved(m => m + 1) } }, SETTLE_MS) }
    window.addEventListener('resize', check); window.addEventListener('focus', check)
    return () => { window.removeEventListener('resize', check); window.removeEventListener('focus', check); window.clearTimeout(timer) }
  }, [])
  const host = useRef<HTMLDivElement>(null), layers = useRef<(HTMLDivElement | null)[]>([null, null]), urls = useRef(['', '']), front = useRef(-1)
  // the ground on show, as cells of its own presented pixels (math.ts cellsOf), with its picture: what the covering pieces take their colour from
  const shownCells = useRef<{ cells: GroundCells; dpr: number; url: string; w: number; h: number } | null>(null), coverFrame = useRef(0)
  const paintCovers = useRef(() => {})
  paintCovers.current = () => {
    coverFrame.current = 0
    const el = host.current, now = shownCells.current, pane = el?.closest<HTMLElement>('.ap-app')
    if (!el || !now || !pane) return
    const o = el.getBoundingClientRect(), d = now.dpr
    const set = (piece: HTMLElement, v: string) => { if (piece.dataset.under === v) return; piece.dataset.under = v; if (v) piece.style.setProperty('--ap-under', v); else piece.style.removeProperty('--ap-under') }
    const under = (piece: HTMLElement, reach: number) => {
      const r = piece.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return null
      const c = groundUnder(now.cells, (r.left - o.left - reach) * d, (r.top - o.top - reach) * d, (r.width + 2 * reach) * d, (r.height + 2 * reach) * d)
      return c ? `rgb(${c[0]} ${c[1]} ${c[2]})` : ''
    }
    // plates in document order: an outer one before what it holds
    const plates = new Map<HTMLElement, string>()
    for (const plate of pane.querySelectorAll<HTMLElement>(PLATES)) {
      const outer = plate.parentElement?.closest<HTMLElement>(PLATES), v = outer && plates.has(outer) ? plates.get(outer)! : under(plate, 0)
      if (v === null) continue
      plates.set(plate, v); set(plate, v)
    }
    for (const piece of pane.querySelectorAll<HTMLElement>(COVERS)) { const v = under(piece, COVER_REACH); if (v !== null) set(piece, v) }
    for (const view of pane.querySelectorAll<HTMLElement>(PICTURED)) {
      const r = view.getBoundingClientRect(), at = `${Math.round((o.left - r.left) * 100) / 100}px ${Math.round((o.top - r.top) * 100) / 100}px`
      if (view.dataset.under === now.url + at) continue
      view.dataset.under = now.url + at
      view.style.setProperty('--ap-ground-pic', `url("${now.url}") ${at} / ${now.w}px ${now.h}px no-repeat` /* i18n-ignore: a CSS value */)
    }
  }
  // the pieces move with the chat (scroll, new rows, a fold opened, a size change): their colour follows, at most once a frame, only while there is a ground
  const shownNow = Boolean(parseLight(look.light)) && HEX.test(look.base)
  useEffect(() => {
    const pane = host.current?.closest<HTMLElement>('.ap-app')
    if (!shownNow || !pane) return
    const soon = () => { if (!coverFrame.current) coverFrame.current = requestAnimationFrame(() => paintCovers.current()) }
    const mo = new MutationObserver(soon), ro = new ResizeObserver(soon)
    mo.observe(pane, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['open', 'aria-expanded', 'data-state', 'hidden'] }); ro.observe(pane)
    pane.addEventListener('scroll', soon, { capture: true, passive: true })
    soon()
    return () => {
      mo.disconnect(); ro.disconnect(); pane.removeEventListener('scroll', soon, { capture: true }); cancelAnimationFrame(coverFrame.current); coverFrame.current = 0
      for (const piece of pane.querySelectorAll<HTMLElement>(`${COVERS}, ${PLATES}, ${PICTURED}`)) { delete piece.dataset.under; piece.style.removeProperty('--ap-under'); piece.style.removeProperty('--ap-ground-pic') }
      pane.style.removeProperty('--ap-ground-mean'); shownCells.current = null
    }
  }, [shownNow])
  // the pictures' addresses are let go with the ground
  useEffect(() => () => { for (const u of urls.current) if (u) URL.revokeObjectURL(u) }, [])
  useEffect(() => onGroundLook(() => setLook(groundLook())), [])
  const shown = shownNow
  // the pane's size in device pixels, settled
  useEffect(() => {
    const el = host.current; if (!el) return
    let timer = 0
    const ro = new ResizeObserver(entries => {
      const e = entries[0]; if (!e) return
      const dp = e.devicePixelContentBoxSize?.[0], dpr = window.devicePixelRatio || 1
      const W = Math.round(dp ? dp.inlineSize : e.contentRect.width * dpr), H = Math.round(dp ? dp.blockSize : e.contentRect.height * dpr)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setSize(s => (s && s.W === W && s.H === H && s.dpr === dpr ? s : { W, H, dpr })), SETTLE_MS)
    })
    try { ro.observe(el, { box: 'device-pixel-content-box' }) } catch { ro.observe(el) }
    return () => { ro.disconnect(); window.clearTimeout(timer) }
  }, [shown])
  // <html data-ground> while there is a ground: the regions above it let it through (ui/premium/ground.css)
  useEffect(() => {
    const html = document.documentElement
    if (!shown) return // the window's own frame is the ground now (PaneCover.tsx)
    html.dataset.ground = 'frame'
    return () => { if (html.dataset.ground === 'frame') delete html.dataset.ground }
  }, [shown])
  useEffect(() => {
    const light = parseLight(look.light), base = HEX.test(look.base) ? ([1, 3, 5].map(i => parseInt(look.base.slice(i, i + 2), 16) / 255) as [number, number, number]) : null
    if (!light || !base || !size || size.W < 8 || size.H < 8) return
    const { W, H, dpr } = size, w = Math.max(4, Math.ceil(W / FIELD_STEP)), h = Math.max(4, Math.ceil(H / FIELD_STEP))
    const next = front.current === 0 ? 1 : 0, layer = layers.current[next]
    if (!layer) return
    let live = true, timer = 0
    const t0 = performance.now()
    // where the panel stands in the window: the frame's field and light are the window's, so each pixel is read at its window place
    const place = placeOf(W / dpr, H / dpr) ?? { Ww: W / dpr, Wh: H / dpr, x0: 0, y0: 0, W: W / dpr, H: H / dpr }
    // the frame's field (ui/frameField.ts, the browser's own): its colour at each window point; the panel's own frame colour without one
    const stops = light.field ? diagStops(light.field, look.dark, undefined, light.angle) : null
    const fieldAt: FieldAt = stops ? (x, y) => { const c = diagColourAt(stops, diagPlace(light.right ? place.Ww - x : x, y, place.Ww, place.Wh, light.angle)); return [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255) as [number, number, number] } : () => base
    const lit = frameGround(light, fieldAt, place, w, h, look.dark)
    // the ground is exactly the frame; where its light is strong the panel's inks are raised just enough for 4.5:1 on every part of it (@browser/ui/paneInk.ts, worn by tokens.ts heldOnLight)
    const backs = lightBacks(lit.field.rgb)
    void loadGrain().then(grain => {
      if (!live) return
      // the tile repeats from the window's corner (the layer's origin), 64 of the browser's pixels a tile: at Interface 100 % and 2x, one speck a device pixel
      const tile: Tile | null = grain ? { ...grain, step: Math.max(0.25, (64 * (light.toolbar / 36) * dpr) / grain.size), ox: Math.round(place.x0 * dpr), oy: Math.round(place.y0 * dpr) } : null
    // the pixels as a picture the page paints itself, 1:1 on the device pixels (math.ts bmpOf: no canvas, so no layer of its own under the chat)
    const px = present(lit.field, W, H, lit.grain, undefined, tile), cells = cellsOf(px, W, H, CELL_CSS * dpr)
    const url = URL.createObjectURL(bmpOf(px, W, H)), img = new Image()
    img.src = url
    void img.decode().then(() => {
      if (!live) { URL.revokeObjectURL(url); return }
      const was = urls.current[next]; if (was) URL.revokeObjectURL(was)
      urls.current[next] = url
      layer.style.width = `${W / dpr}px`; layer.style.height = `${H / dpr}px`
      layer.style.backgroundImage = `url("${url}")`; layer.style.backgroundSize = `${W / dpr}px ${H / dpr}px`
      const el = host.current, oldIndex = front.current, old = layers.current[oldIndex] ?? null
      if (el) { el.dataset.bakeMs = String(Math.round(performance.now() - t0)); el.dataset.drawn = `${look.dark ? 'dark' : 'light'}|${W}x${H}|${look.base}` } // what was made, and how long it took (read by the rig)
      // the raised inks with the picture that needs them (on the side pane only: nothing outside the ground's reach changes)
      const pane = host.current?.closest<HTMLElement>('.ap-app')
      heldOnLight(backs)
      // the covering pieces take the new ground's colour with it (the mean of the whole ground until each has its own)
      shownCells.current = { cells, dpr, url, w: W / dpr, h: H / dpr }
      if (pane) { const m = groundUnder(cells, 0, 0, W, H); if (m) pane.style.setProperty('--ap-ground-mean', `rgb(${m[0]} ${m[1]} ${m[2]})`) }
      paintCovers.current()
      if (old) { old.removeAttribute('data-shown'); old.dataset.leaving = '' }
      layer.removeAttribute('data-leaving'); layer.dataset.shown = ''
      front.current = next
      if (!old) return
      const scale = Number(getComputedStyle(el ?? document.documentElement).getPropertyValue('--motion-scale')) || 0
      // once covered, the old picture is let go
      timer = window.setTimeout(() => {
        if (front.current !== next) return
        old.removeAttribute('data-leaving'); old.style.backgroundImage = 'none'
        const u = urls.current[oldIndex]; if (u) { URL.revokeObjectURL(u); urls.current[oldIndex] = '' }
      }, FADE_MS * Math.max(0, scale) + 60)
    }, () => URL.revokeObjectURL(url))
    })
    return () => { live = false; window.clearTimeout(timer) }
  }, [look, size, moved])
  if (!shown) return null
  return (
    <div ref={host} className="ap-ground" aria-hidden="true" style={{ backgroundColor: look.base }}>
      <div ref={c => { layers.current[0] = c }} className="ap-ground__layer" />
      <div ref={c => { layers.current[1] = c }} className="ap-ground__layer" />
    </div>
  )
}
