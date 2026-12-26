// SPDX-License-Identifier: AGPL-3.0-only
/* The one pattern of every question, error, limit and result card (founder's design of 21 Dec 2026): a plain sentence as the title, one line of reason, at most one block of detail, at most two keys and, under
 * them, one quiet line (`foot`). Everything else is one press away, in the same place, through `sheet`: a `Head` with the way back. The card is one element for its whole life: a press changes what is inside,
 * never the card itself. Words come in ready from the caller; nothing is decided here.
 * MOVEMENT (MOTION.md of 21 Dec 2026): a sheet opens as a window that grows out of the key that was pressed and closes into it, one curve, 460 ms. The old content stays only outside the window (the window is opaque, so it cuts the old
 * content away where it opens), so two texts never lie on each other; the card's height travels with it. Only transform / clip-path / height; the start is measured once, at the press; reduced motion: at once. */
import { forwardRef, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { Head } from '../../../../src/features/agent-ui/Parts'
import './askCard.css'

/** the key that was pressed, in the card's own coordinates */
export interface Origin { x: number; y: number; w: number; h: number }
export interface AskCardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode
  /** the one line of reason, under the title */
  line?: ReactNode
  /** a small word beside the title (time left) */
  beside?: ReactNode
  /** the detail: one row or block */
  children?: ReactNode
  /** at most two keys (`Key`) */
  keys?: ReactNode
  /** the quiet line under the keys */
  foot?: ReactNode
  /** a sheet is open: it takes the place of title, line, detail and keys; the card stays */
  sheet?: { title: ReactNode; note?: ReactNode; back: string; onBack: () => void; body: ReactNode; keys?: ReactNode } | null
  /** the key the sheet grows out of and goes back into */
  origin?: Origin
  /** the stable id of the title (aria) */
  titleId?: string
  tone?: 'plain' | 'danger' | 'quiet'
}

import { cut, DUR, EZ, moves, pace, rectOf, type Rect } from '@browser/features/agent-ui/motion'

export const AskCard = forwardRef<HTMLDivElement, AskCardProps>(function AskCard({ title, line, beside, children, keys, foot, sheet, origin, titleId, tone = 'plain', className, ...rest }, ref) {
  const own = useRef<HTMLDivElement | null>(null), live = useRef<HTMLDivElement>(null), old = useRef<HTMLDivElement>(null)
  const isSheet = !!sheet
  const drawn = useRef<{ node: ReactNode; sheet: boolean; height: number } | null>(null)
  const [ghost, setGhost] = useState<{ node: ReactNode; open: boolean; height: number; n: number } | null>(null)
  const first = useRef(true), seen = useRef(isSheet)

  const body: ReactNode = sheet ? (
    <div className="ac-sheet" onKeyDown={e => { if (e.key !== 'Escape' || e.nativeEvent.isComposing) return; e.preventDefault(); e.stopPropagation(); sheet.onBack() }} data-escape-back="">
      <Head title={sheet.title} note={sheet.note} back={sheet.back} onBack={sheet.onBack} />
      <div className="au-sheet">{sheet.body}</div>
      {sheet.keys && <div className="au-keys">{sheet.keys}</div>}
    </div>
  ) : (
    <>
      {(title || line || children) && (
        <div className="ac-words">
          {(title || line) && (
            <div className="au-ask">
              {title && <h3 id={titleId} className="au-ask__title ac-title"><span>{title}</span>{beside && <small className="ac-beside tnum">{beside}</small>}</h3>}
              {line && <p className="au-ask__line ac-line">{line}</p>}
            </div>
          )}
          {children && <div className="ac-detail">{children}</div>}
        </div>
      )}
      {(keys || foot) && (
        <div className="ac-end">
          {keys && <div className="au-keys">{keys}</div>}
          {foot && <div className="ac-foot">{foot}</div>}
        </div>
      )}
    </>
  )

  // the view changed: the content that was there stays one more moment (outside the window), then goes
  useLayoutEffect(() => {
    if (first.current) { first.current = false; seen.current = isSheet; return }
    if (seen.current === isSheet) return
    seen.current = isSheet
    const was = drawn.current
    if (!was || !moves()) return
    setGhost({ node: was.node, open: isSheet, height: was.height, n: (ghost?.n ?? 0) + 1 })
  }, [isSheet]) // eslint-disable-line react-hooks/exhaustive-deps
  // what is on screen after this render (the next change starts from it)
  useLayoutEffect(() => { drawn.current = { node: body, sheet: isSheet, height: own.current?.getBoundingClientRect().height ?? 0 } })

  useLayoutEffect(() => {
    const card = own.current, real = live.current, past = old.current
    if (!ghost || !card || !real || !past) return
    const c = rectOf(card), S0 = origin ?? { x: c.w / 2, y: c.h, w: 0, h: 0 }
    const S: Rect = { l: c.l + S0.x, t: c.t + S0.y, r: c.l + S0.x + S0.w, b: c.t + S0.y + S0.h, w: S0.w, h: S0.h }
    const q = { duration: DUR * pace(), easing: EZ, fill: 'forwards' as const }
    // the window is the sheet: it is the new content when opening, the old one when closing
    const W = ghost.open ? real : past
    const F = rectOf(W)
    const grow = ghost.open
    const anims: Animation[] = []
    anims.push(W.animate(grow ? [{ clipPath: cut(F, S, 12) }, { clipPath: cut(F, F, 24) }] : [{ clipPath: cut(F, F, 24) }, { clipPath: cut(F, S, 12) }], q))
    if (!card.closest('.au-box')) anims.push(card.animate([{ height: `${ghost.height}px` }, { height: `${c.h}px` }], { ...q, fill: 'none' })) // inside the box the box itself carries the height
    // a window's own content comes in a little after the glass starts and leaves before it ends
    anims.push(W.animate(grow ? [{ opacity: 0 }, { opacity: 0, offset: .12 }, { opacity: 1, offset: .5 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 1, offset: .5 }, { opacity: 0, offset: .88 }, { opacity: 0 }], { ...q }))
    const end = () => { anims.forEach(a => { try { a.cancel() } catch { /* gone */ } }); setGhost(null) }
    anims[0]!.finished.then(end, () => undefined)
    return () => { anims.forEach(a => { try { a.cancel() } catch { /* gone */ } }) }
  }, [ghost?.n]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div {...rest} ref={el => { own.current = el; if (typeof ref === 'function') ref(el); else if (ref) ref.current = el }} className={`au ac${className ? ` ${className}` : ''}`} data-tone={(rest as Record<string, unknown>)['data-tone'] as string | undefined ?? (tone === 'plain' ? undefined : tone)} data-sheet={sheet ? '' : undefined} data-moving={ghost ? (ghost.open ? 'open' : 'close') : undefined}>
      <div ref={live} className="ac-layer">{body}</div>
      {ghost && <div ref={old} className="ac-layer ac-layer--old" inert aria-hidden="true">{ghost.node}</div>}
    </div>
  )
})
