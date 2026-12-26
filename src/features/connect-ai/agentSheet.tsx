// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-13: a coding agent whose own tools Acira cannot fully keep off ("limited isolation") is not an error. Its row carries one quiet caution badge; the badge (and "Use") open
// this small sheet: three short plain lines about what the agent can still do by itself, what Acira does about it, and that Acira has not verified it. "Use" asks the same sheet as a
// confirm ("Use it" / "Cancel"). The gate itself stays in the core (acp/service.ts needs_ack, acp/host.ts): this is only how it is shown. Every host (onboarding card, side panel, Settings)
// mounts the same sheet and badge; a failure to start is the only thing in the list that uses the error tone.
import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Info } from '../../components/AppIcons'
import { ct, ctLine, type CoreLine } from './strings'

/** What the badge and the sheet need to know about one agent. */
export interface LimitedAgent {
  /** As people name it ("Codex"). */
  name: string
  /** The three short lines from the core (ids + English). */
  lines?: CoreLine[]
  /** For the setup sheet: what the one-click Set up does, in three short lines. */
  setupLines?: CoreLine[]
  /** The full note (English), used only when the core sent no lines. */
  note?: string
}

/** The quiet "Limited isolation" badge: caution ink (never the error red), a real button with an info glyph, so it is reachable by keyboard and opens the sheet. */
export function LimitedBadge({ agent, onOpen }: { agent: LimitedAgent; onOpen: () => void }) {
  return (
    <button type="button" className="cai-badge" aria-haspopup="dialog" aria-label={ct('agent.limitedAbout', { name: agent.name })} data-cai-badge="limited" onClick={onOpen}>
      <span className="cai-badge-text">{ct('agent.limited')}</span>
      <Info size={12} className="cai-badge-icon" aria-hidden="true" />
    </button>
  )
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'

/** Focus moves into the sheet, Tab cycles inside it, Esc closes it (and is not Stop: the panel's own Esc never sees it), focus goes back to where it came from. */
function useSheetKeys(ref: RefObject<HTMLElement | null>, onClose: () => void): void {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    ref.current?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      const root = ref.current
      if (!root) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close.current(); return }
      if (e.key !== 'Tab') return
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => !(el as HTMLButtonElement).disabled)
      if (items.length === 0) { e.preventDefault(); root.focus({ preventScroll: true }); return }
      const first = items[0]!, last = items[items.length - 1]!, at = document.activeElement
      if (!root.contains(at)) { e.preventDefault(); (e.shiftKey ? last : first).focus({ preventScroll: true }) }
      else if (e.shiftKey && (at === first || at === root)) { e.preventDefault(); last.focus({ preventScroll: true }) }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus({ preventScroll: true }) }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true })
    }
  }, [ref])
}

/**
 * `confirm`: "Use {name} with limited isolation?", the three lines, "Cancel" and "Use it" (nothing starts before "Use it"). `info`: the same lines under "{name}: limited isolation" and one Close.
 * Drawn in the host window's `.app` layer (a portal), so the Connect component's own clipping and view animation never cut it and the host's tokens still apply.
 */
export function AgentSheet({ agent, mode, onUse, onClose: leave }: { agent: LimitedAgent; mode: 'confirm' | 'info' | 'setup'; onUse?: () => void; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const titleId = useId(), bodyId = useId()
  // B15: the sheet leaves the way it came (140 ms, like the Ask first pop-up) before the host takes it away
  const [closing, setClosing] = useState(false)
  const done = useRef(leave)
  done.current = leave
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const onClose = (): void => { if (timer.current) return; setClosing(true); timer.current = setTimeout(() => done.current(), 140) }
  useSheetKeys(root, onClose)
  const source = mode === 'setup' ? agent.setupLines : agent.lines
  const lines = source && source.length > 0 ? source.map(ctLine) : mode === 'setup' ? [ct('agent.setupSheet.title', { name: agent.name })] : [agent.note || ct('agent.note')]
  const layer = (typeof document !== 'undefined' && (document.querySelector('.app') ?? document.body)) || undefined
  if (!layer) return null
  return createPortal(
    <div className="cai-scrim" data-closing={closing || undefined} onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={root} className="cai-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId} tabIndex={-1} data-mode={mode}>
        <h2 id={titleId} className="cai-sheet-title">{ct(mode === 'confirm' ? 'agent.sheet.title' : mode === 'setup' ? 'agent.setupSheet.title' : 'agent.sheet.about', { name: agent.name })}</h2>
        <div id={bodyId} className="cai-sheet-lines">
          {lines.map((line, i) => <p key={i} className="cai-sheet-line" data-fact={mode !== 'setup' && lines.length > 1 && i === lines.length - 1 ? 'unverified' : undefined}>{line}</p>)}
        </div>
        <div className="cai-sheet-actions">
          {mode === 'confirm' || mode === 'setup'
            ? <>
                <button type="button" className="acira-button acira-button-secondary" onClick={onClose}>{ct('cancel')}</button>
                <button type="button" className="acira-button acira-button-primary" onClick={onUse}>{mode === 'setup' ? ct('setUp') : ct('agent.sheet.use')}</button>
              </>
            : <button type="button" className="acira-button acira-button-secondary" onClick={onClose}>{ct('agent.sheet.close')}</button>}
        </div>
      </div>
    </div>,
    layer,
  )
}

/** The sheet's first name (R101 UI-13): kept so nothing that imported it breaks. */
export const LimitedSheet = AgentSheet
