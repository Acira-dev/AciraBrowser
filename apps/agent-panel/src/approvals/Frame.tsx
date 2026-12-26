// SPDX-License-Identifier: AGPL-3.0-only
// Screenshot with the target boxed. The panel draws the box from ApprovalRequest.box (frame pixel space); if the box
// is missing or does not fit the frame, nothing is drawn: never a guessed box.
import { Key } from '../../../../src/features/agent-ui/Parts'
import type { Rect } from '@contracts'
import { Maximize2, X } from '@/ui/icons'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { frameUrl } from '../ipc/frames'
import { isTerminal, pendingApprovalIds, runsStore } from '../state/runs'
import { flipZoom, useZoomPresence } from '../ui/motion/b-zoom'
import { SensitiveTile } from '../ui/SensitiveTile'
import { ipc } from '../ipc/client'
import { fitInside, LIGHTBOX_MARGIN } from './lightboxFit'
import { closeLargePicture, LARGE_CLOSED_EVENT, openLargePicture } from './lightboxOpen'


import { tr } from '../ui/tr'
export function boxStyle(box: Rect | undefined, natural: { w: number; h: number } | undefined): { left: string; top: string; width: string; height: string } | undefined {
  if (!box || !natural || natural.w <= 0 || natural.h <= 0) return undefined
  const { x, y, width, height } = box
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return undefined
  // Tolerate sub-pixel overhang, refuse a box that is outside the frame.
  if (x < -2 || y < -2 || x + width > natural.w + 2 || y + height > natural.h + 2) return undefined
  const pct = (n: number, d: number) => `${Math.max(0, Math.min(100, (n / d) * 100))}%`
  return { left: pct(x, natural.w), top: pct(y, natural.h), width: pct(width, natural.w), height: pct(height, natural.h) }
}

/** How the card's well shows the screenshot: the picture drawn `scale` times its natural size, shifted by (x, y) css px, in a
 *  well `height` px tall. x or y below 0 centre a picture smaller than the well. */
export interface Crop { scale: number; x: number; y: number; height: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * The target is always whole and centred in the well (P1, 17 Nov: a 140 px strip showed the top of the checkout while
 * "Place order" was cut off at the bottom edge). The picture is zoomed up to twice the fit-to-width size so a small
 * button reads, never so far that the target loses its surroundings; the well keeps its `cap` height when the target
 * fits, grows up to `max` when it does not, and only past that is the picture scaled down (the expand control shows it
 * whole). With no usable target the top of the page is shown at full width, as before.
 */
export function cropFor(box: Rect | undefined, natural: { w: number; h: number } | undefined, wellW: number, cap = 140, max = 260): Crop | undefined {
  if (!natural || natural.w <= 0 || natural.h <= 0 || !(wellW > 0)) return undefined
  const fit = wellW / natural.w
  if (!box || !boxStyle(box, natural)) return { scale: fit, x: 0, y: 0, height: Math.min(cap, natural.h * fit) }
  const m = 24 // css px of page kept around the target on every side (audit 99 APR-3: at least 24, so a box is never cut through its middle)
  let s = Math.max(fit, Math.min(1, fit * 2, (wellW * 0.5) / box.width))
  s = Math.min(s, (wellW - 2 * m) / box.width) // the target's width always fits
  let height = Math.max(cap, box.height * s + 2 * m)
  if (height > max) { s = (max - 2 * m) / box.height; height = max }
  const imgW = natural.w * s, imgH = natural.h * s
  height = Math.min(height, Math.max(imgH, box.height * s + 2 * m))
  const cx = (box.x + box.width / 2) * s, cy = (box.y + box.height / 2) * s
  const x = imgW > wellW ? clamp(cx - wellW / 2, 0, imgW - wellW) : (imgW - wellW) / 2
  const y = imgH > height ? clamp(cy - height / 2, 0, imgH - height) : (imgH - height) / 2
  return { scale: s, x, y, height }
}

export function Frame({ runId, seq, box, alt, note, onShowPage, caption }: { runId: string; seq: number | undefined; box?: Rect; alt: string; /** AP-4: 'masked' = fields the vault filled are covered in the picture; 'withheld' = no picture because a vault fill is on screen. */ note?: 'masked' | 'withheld' | 'sensitive'; /** APR-3: with no usable picture, the person can bring the page to the front instead. */ onShowPage?: () => void; /** A quiet line under the picture (QUA-7: a trial card's picture is the page AFTER the test click). */ caption?: string }) {
  const [natural, setNatural] = useState<{ w: number; h: number }>()
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState(false)
  /** 14.11: the large view is drawn by main in the middle of the browser window (desktop/agent/lightbox.cjs); the panel draws none of its own while that is so */
  const [outside, setOutside] = useState(false)
  const well = useRef<HTMLButtonElement>(null)
  const [wellW, setWellW] = useState(0)
  const [cap, setCap] = useState(140)
  useLayoutEffect(() => {
    const el = well.current
    if (!el) return
    const read = () => {
      setWellW(el.clientWidth)
      const v = parseFloat(getComputedStyle(el).getPropertyValue('--frame-h'))
      if (Number.isFinite(v) && v > 0) setCap(v)
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [seq, failed])
  useEffect(() => {
    if (!zoom || outside) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      setZoom(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [zoom, outside])
  // MOTION-B2 row 13: the large view grows out of the small picture and goes back into it (motion only: `zoom` is the state and changes at once)
  const [instant, setInstant] = useState(false)
  const { mounted, closing } = useZoomPresence(zoom, instant)
  // the room the large picture has inside the panel (the fallback), re-read when the window changes size
  const [room, setRoom] = useState(() => ({ w: typeof window === 'undefined' ? 0 : window.innerWidth, h: typeof window === 'undefined' ? 0 : window.innerHeight }))
  useEffect(() => {
    if (!zoom || outside) return
    const read = () => setRoom({ w: window.innerWidth, h: window.innerHeight })
    read()
    window.addEventListener('resize', read)
    return () => window.removeEventListener('resize', read)
  }, [zoom, outside])
  const outsideRef = useRef(false)
  outsideRef.current = outside
  const lbShade = useRef<HTMLDivElement>(null)
  const lbBody = useRef<HTMLDivElement>(null)
  const lbClose = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!zoom) return
    setInstant(false)
    lbShade.current?.removeAttribute('inert') // the state decides, never the end of an animation: a view opened again during its exit is a live one
    lbClose.current?.focus({ preventScroll: true })
    flipZoom('in', well.current, lbBody.current, lbShade.current)
  }, [zoom])
  useLayoutEffect(() => {
    if (!closing) return
    // F-B1: the exit layer is NEVER `inert` and never `pointer-events: none`: it still covers the card, so a click during the exit lands on its backdrop (which only closes, already closed) and can
    // never fall through to Allow / Deny underneath. It is hidden from assistive tech and its close button leaves the tab order instead.
    lbShade.current?.removeAttribute('inert')
    flipZoom('out', well.current, lbBody.current, lbShade.current)
  }, [closing])
  // focus goes back to the screenshot when the large view closes (unless the person already moved it somewhere else on purpose)
  const wasZoom = useRef(false)
  useEffect(() => {
    if (wasZoom.current && !zoom) {
      const a = document.activeElement
      if (!a || a === document.body || a.closest('.ap-lightbox') || !a.isConnected) well.current?.focus({ preventScroll: true })
    }
    wasZoom.current = zoom
  }, [zoom])
  // a NEW question arriving (or the run ending) closes the large view at once, with no exit: it never sits over the card that has to be answered
  // SMOOTH 4 (review round 4 LOW): also while the large view is still LEAVING (its exit layer covers the page for ~230 ms): a new question removes the layer at once, so it can never swallow a click meant for the new card
  useEffect(() => {
    if (!zoom && !closing) return
    const waiting = (): string[] => { const run = runsStore.get().runs[runId]; return run && !isTerminal(run.state) ? pendingApprovalIds(run) : [] }
    const first = new Set(waiting())
    return runsStore.subscribe(() => {
      const run = runsStore.get().runs[runId]
      if ((run && isTerminal(run.state)) || waiting().some(id => !first.has(id))) { if (outsideRef.current) closeLargePicture(true); setInstant(true); setZoom(false); setOutside(false) }
    })
  }, [zoom, closing, runId])
  // main closed its large view (Escape, its button, a click beside the picture, the surface going away): back to rest, focus to the picture
  useEffect(() => {
    const onClosed = () => { if (!outsideRef.current) return; setInstant(true); setZoom(false); setOutside(false); well.current?.focus({ preventScroll: true }) }
    window.addEventListener(LARGE_CLOSED_EVENT, onClosed)
    return () => window.removeEventListener(LARGE_CLOSED_EVENT, onClosed)
  }, [])
  if (seq === undefined || failed) {
    // R101 W-REC (founder Y): the picture of a sensitive page is sealed; once the question is answered there is no way to show it but the replay, after the unlock
    if (note === 'sensitive') return <p className="ap-frame__none" data-testid="frame-sensitive"><SensitiveTile kind="line" /></p>
    if (note === 'withheld') return <p className="ap-frame__none" data-testid="frame-withheld">{tr("pn.approvals.Frame.noPictureASavedCard")}</p>
    // U2-04: a step with no picture says nothing about it (the old "No picture for this step." beside a link to the page contradicted itself);
    // only a capture that FAILED says so. The way to the page stays, as a 24px target.
    if (!failed && !onShowPage) return null
    return (
      <p className="ap-frame__none" data-testid="frame-none">
        {failed ? tr("pn.approvals.Frame.thePageCouldNotBe") : null}
        {onShowPage && <>{failed ? ' ' : null}<Key className="ap-frame__show" onClick={onShowPage}>{tr("pn.approvals.Frame.showThePage")}</Key></>}
      </p>
    )
  }
  const src = frameUrl(runId, seq)
  const bs = boxStyle(box, natural)
  // 14.11: the large view opens in the middle of the browser window, drawn by main (desktop/agent/lightbox.cjs: the panel is only as wide as the side panel). Main answers {ok:false} when it cannot
  // (no window, no such picture): the large view is then drawn in the panel as before. The panel keeps the state (`zoom`); `outside` only says who draws it.
  const openLarge = () => {
    setZoom(true)
    const el = well.current
    if (!el || !ipc().available) return
    setOutside(true)
    void openLargePicture({ url: src, alt, box, from: el, label: tr("pn.approvals.Frame.screenshot"), closeLabel: tr("pn.approvals.Frame.closeScreenshot") }).then(ok => { if (!ok) setOutside(false) })
  }
  // APR-3 / APQ-4: at most 180 px tall, 120 when the pane is short (under 600 px), so the card fits 378 x 578
  const maxH = typeof window !== 'undefined' && window.innerHeight > 0 && window.innerHeight < 600 ? 120 : 180
  const crop = cropFor(box, natural, wellW, Math.min(cap, maxH), maxH)
  // Before the well is measured (or with no layout, as in tests) the CSS strip still shifts towards the target (--cy)
  const cy = box && natural && natural.h > 0 ? Math.min(1, Math.max(0, (box.y + box.height / 2) / natural.h)) : 0
  const innerStyle: CSSProperties = crop && natural
    ? { width: natural.w * crop.scale, height: natural.h * crop.scale, transform: `translate(${-crop.x}px, ${-crop.y}px)` }
    : ({ '--cy': String(cy) } as CSSProperties)
  // 14.11: the large picture's wrapper is exactly the drawn picture (the box is placed in percent of it): the whole picture, fitted to the room, never wider than its own wrapper
  const fit = natural ? fitInside(natural, { w: room.w - 2 * LIGHTBOX_MARGIN, h: room.h - 2 * LIGHTBOX_MARGIN }) : undefined
  const largeStyle: CSSProperties | undefined = fit ? { width: fit.w, height: fit.h } : undefined
  const inner = (cropped: boolean) => (
    <span className="ap-frame__inner" style={cropped ? innerStyle : largeStyle}>
      <img src={src} alt={alt} onLoad={e => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={() => setFailed(true)} draggable={false} />
      {bs && <span className="ap-frame__box" style={bs} data-testid={cropped ? 'target-box' : undefined} />}
    </span>
  )
  return (
    <>
      <button ref={well} type="button" className="ap-frame" data-crop={crop ? '' : undefined} style={crop ? { height: crop.height } : undefined} tabIndex={-1} onClick={openLarge} aria-label={tr("pn.approvals.Frame.enlargeScreenshot")}>
        {inner(true)}
        <span className="ap-frame__zoom" aria-hidden="true"><Maximize2 size={14} /></span>
      </button>
      {caption && <p className="ap-frame__none" data-testid="frame-caption">{caption}</p>}
      {note === 'masked' && <p className="ap-frame__none" data-testid="frame-masked">{tr("pn.approvals.Frame.theSavedCardOrPassword")}</p>}
      {natural && !bs && box && <p className="ap-frame__none">{tr("pn.approvals.Frame.couldnTMarkTheTarget")}</p>}
      {mounted && !outside && (
        <div ref={lbShade} className="ap-lightbox" role="dialog" aria-label={tr("pn.approvals.Frame.screenshot")} aria-hidden={closing || undefined} data-closing={closing || undefined} onClick={() => setZoom(false)}>
          <button ref={lbClose} type="button" tabIndex={closing ? -1 : undefined} className="ap-lightbox__close" aria-label={tr("pn.approvals.Frame.closeScreenshot")} onClick={() => setZoom(false)}><X size={16} /></button>
          <div ref={lbBody} className="ap-lightbox__body" onClick={e => e.stopPropagation()}>{inner(false)}</div>
        </div>
      )}
    </>
  )
}
