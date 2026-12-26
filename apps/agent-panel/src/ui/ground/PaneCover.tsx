// SPDX-License-Identifier: AGPL-3.0-only
// The side panel's ground without a theme (the founder, 21 Dec 2026: the chat "should be matching" the sidebar "and blending in with it"): there is none. The pane is see-through and what is seen is the window's own frame, which the
// browser paints under it anyway (src/styles/agent-side-pane.css), so the sidebar, the top bar and the chat are one paint: glass, your own colours, the gradient, light and dark. Nothing is copied and nothing is drawn here at rest.
//   But a page may lie under the pane while it slides, while the window is too narrow for both, or while the interface floats over it. For those moments this one layer covers the pane, in the frame's own colours (its field at the window's
//   size, placed where the pane stands, so it is the same picture as the frame beside it, only opaque). Main decides (desktop/agent/panel.cjs `syncCover`): it asks for the cover before anything can get under, and lets it go once the
//   page has made room. The change is a short fade of one layer's opacity, never a step.
//   With a theme on the ground is Ground.tsx, as in 14.11, and this draws nothing.
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { groundLook, onGroundLook } from '../tokens'

declare global { interface Window { /** Main's door: `on` the cover is there (true) or lets the frame show (false), in `ms`. Answers what the pane is now, once it is on screen. */ __aciraCover?: (on: boolean, ms: number) => Promise<'solid' | 'clear' | 'theme'> } }

/** Main keeps the pane 6 px in from the window's right and bottom edges (Ground.tsx FRAME_EDGE); a view's outer size is its window's. */
const EDGE = 6
const frames = (): Promise<void> => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))

export function PaneCover() {
  const host = useRef<HTMLDivElement>(null), field = useRef<HTMLDivElement>(null)
  const look = useSyncExternalStore(onGroundLook, () => { const l = groundLook(); return `${l.light ? 1 : 0}|${l.base}|${l.dark ? 1 : 0}` })
  const theme = look.startsWith('1'), base = look.split('|')[1] ?? ''
  useEffect(() => {
    const html = document.documentElement
    if (theme) return
    html.dataset.ground = 'clear'
    return () => { if (html.dataset.ground === 'clear') delete html.dataset.ground }
  }, [theme])
  // the frame's field is the window's: it keeps its place in the window while the pane or the window changes size
  useEffect(() => {
    if (theme) return
    const place = () => {
      const el = field.current; if (!el) return
      const W = window.outerWidth, H = window.outerHeight, w = window.innerWidth, h = window.innerHeight
      el.style.width = `${Math.max(W, w)}px`; el.style.height = `${Math.max(H, h)}px`
      el.style.left = `${Math.min(0, w + EDGE - W)}px`; el.style.top = `${Math.min(0, h + EDGE - H)}px`
    }
    place(); window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [theme])
  useEffect(() => {
    let turn = 0
    window.__aciraCover = async (on, ms) => {
      const el = host.current; if (theme || !el) return 'theme'
      const mine = ++turn, time = Math.max(0, Math.min(600, Number(ms) || 0))
      el.style.transition = time ? `opacity ${time}ms ${on ? 'linear' : 'ease-out'}` : 'none'
      if (on) el.style.visibility = 'visible'
      void el.offsetWidth
      el.style.opacity = on ? '1' : '0'
      if (time) await new Promise(done => window.setTimeout(done, time))
      if (mine !== turn) return on ? 'clear' : 'solid' // asked for the other thing meanwhile: this answer is not the last word
      if (!on) el.style.visibility = 'hidden' // nothing is composited at rest
      await frames()
      return on ? 'solid' : 'clear'
    }
    return () => { delete window.__aciraCover }
  }, [theme])
  if (theme) return null
  return <div ref={host} className="ap-cover" aria-hidden="true"><div ref={field} className="ap-cover__field" style={{ background: `var(--frame-solid, ${base})` }} /></div>
}
