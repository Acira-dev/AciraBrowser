// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS ChatFooter.tsx, ChatModeToggle.tsx and components/chat/ChatProviderSelector.tsx @ a7e536e
// (Copyright 2025 BrowserOS, AGPL-3.0-or-later). Modified for Acira: the Agent/Chat toggle becomes the 3-way posture
// button of the message box and its sheet (three modes, one line each), and the tab and rules rows of the + sheet.
import type { IconName } from '@browser/features/agent-ui/icons'
import { Item, Slide, TextButton } from '@browser/features/agent-ui/Parts'
import { Icon } from '@browser/features/agent-ui/icons'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useCareFade } from '../state/careWait'
import type { Posture } from '@contracts'
import { openRulesSheet } from '../state/app'
import { motionAllowed } from '../ui/usePresence'

import { tr } from '../ui/tr'
/** R101 E1/E2 (spec 2.9): the three modes and what each one does in five words. "Follow my rules" was a name nobody could tell from "Ask first"; it is "Act freely" now:
 *  the difference is who stops it (Ask first = Acira asks before it sends, buys or deletes; Act freely = only your own rules stop it). No footer note: the third row says it. */
export const POSTURE_CHIP: Record<Posture, string> = { read_only: tr("setup.care.readOnly"), ask_first: tr("setup.care.askFirst"), skip_confirmations: tr("setup.care.actFreely") }
/** R101 final (founder question "why Ask first / Act freely if the card appears anyway?"): the lines say WHEN THE TASK CARD APPEARS, which is what the posture decides on every path
 *  (runtime/run-manager.ts preRunCard and the dispatcher's rules gate): Read only = never acts, no card; Ask first = the plan and its rules before it acts; Act freely = no plan card (the locked floors and your rules still stop it). */
export const POSTURE_LINE: Record<Posture, string> = {
  read_only: tr("setup.care.readOnlyLine"),
  ask_first: tr("setup.care.askFirstLine"),
  skip_confirmations: tr("setup.care.actFreelyLine"),
}
/** The task card's "You see this because you're on Ask first." link opens the composer's posture menu through this event (the chip answers it); false when no menu is on screen to open. */
export const OPEN_POSTURE_MENU = 'acira:open-posture-menu'
export function openPostureMenu(): boolean {
  if (typeof window === 'undefined') return false
  const request = new CustomEvent<{ handled: boolean }>(OPEN_POSTURE_MENU, { detail: { handled: false } })
  window.dispatchEvent(request)
  return request.detail.handled
}
/** The three modes' glyphs: asks (the shield), looks, goes ahead. */
export const POSTURE_ICON: Record<Posture, IconName> = { read_only: 'eye', ask_first: 'shield', skip_confirmations: 'bolt' }
/** The order of the sheet: the one that asks first. */
export const POSTURE_ORDER: readonly Posture[] = ['ask_first', 'read_only', 'skip_confirmations']
/** After a press the plate is seen sliding to the choice before the sheet leaves (a keyboard choice closes at once). */
export const MODE_STAYS_MS = 260

/** The mode in the message box: its glyph and its name. Pressing it opens the three modes inside the box (ModeSheet); the task card's "Ask first" link asks for them through OPEN_POSTURE_MENU. */
export function ModeButton({ posture, open, onToggle, planFirst, onPlanFirst, care }: { posture: Posture; /** B15: the chat's own choice is still being read (state/careWait.ts): nothing is drawn in the chip's place, then it fades in */ care?: 'wait' | 'in'; open: boolean; onToggle: (open?: boolean) => void; /** UX audit (22 Dec 2026): 14.11's card light, lit, one press: a right-click on the mode toggles "Show me the plan first" for this message; the mark shows it is on */ planFirst?: boolean; onPlanFirst?: () => void }) {
  const show = useRef(onToggle); show.current = onToggle
  const chip = useRef<HTMLButtonElement>(null)
  useCareFade(chip, care)
  useEffect(() => {
    const ask = (event: Event) => { const detail = (event as CustomEvent<{ handled: boolean }>).detail; if (detail) detail.handled = true; show.current(true) }
    window.addEventListener(OPEN_POSTURE_MENU, ask)
    return () => window.removeEventListener(OPEN_POSTURE_MENU, ask)
  }, [])
  return <TextButton ref={chip} icon={POSTURE_ICON[posture]} className="ap-mode" data-care={care} data-posture={posture} aria-haspopup="menu" aria-expanded={open} title={`${POSTURE_CHIP[posture]}: ${POSTURE_LINE[posture]}`} aria-label={tr("pn.chat.ChipRow.beforeActing", { posture: POSTURE_CHIP[posture] })} onClick={() => onToggle()} onContextMenu={onPlanFirst ? e => { e.preventDefault(); onPlanFirst() } : undefined} data-plan-first={planFirst || undefined}><span className="ap-mode__word">{POSTURE_CHIP[posture]}</span><span className="ap-mode__plan" data-on={planFirst || undefined} aria-hidden="true"><Icon name="list" size={16} /></span></TextButton>
}

/** All three modes with what each one means, the chosen one on its plate. `foot`: what belongs to this one message (CardLight). */
export function ModeSheet({ posture, onChange, onDone, foot }: { posture: Posture; onChange: (p: Posture) => void; onDone: () => void; foot?: (opened: Posture) => ReactNode }) {
  const root = useRef<HTMLDivElement>(null), leave = useRef<number | undefined>(undefined), pointer = useRef(false)
  const [opened] = useState(posture)
  useEffect(() => { const id = requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true })); return () => { cancelAnimationFrame(id); window.clearTimeout(leave.current) } }, [])
  const pick = (p: Posture) => { onChange(p); window.clearTimeout(leave.current); if (pointer.current && motionAllowed()) leave.current = window.setTimeout(onDone, MODE_STAYS_MS); else onDone() }
  return (
    <div ref={root} className="ap-modes" onPointerDown={() => { pointer.current = true }} onKeyDown={() => { pointer.current = false }}>
      <Slide label={tr("nt.cb.postureMenu")} value={posture} onPick={pick} options={POSTURE_ORDER.map(p => ({ id: p, icon: POSTURE_ICON[p], title: POSTURE_CHIP[p], note: POSTURE_LINE[p] }))} />
      {/* the switch belongs to the mode the sheet opened with: a choice moves the plate and nothing else (it is there, or not, the next time) */}
      {foot?.(opened)}
    </div>
  )
}

export function TabsChip({ count, open, onClick }: { count: number; open: boolean; onClick: () => void }) {
  return <Item icon="tab" data-tab-mention-trigger aria-expanded={open} aria-haspopup="listbox" title={tr("pn.chat.ChipRow.attachTabs")} value={count > 0 ? `${count}` : '@'} onClick={onClick}>{tr("pn.keys.addTab")}</Item>
}

/** R101 W-RULES B: this row of the + sheet opens the chat's Rules sheet (the same sheet as the chat's ... menu): one place for a chat's rules. */
export function RulesChip({ chatId, count }: { chatId: string; runId?: string; count?: number }) {
  return <Item icon="shield" more data-closes-menu data-testid="rules-button" aria-haspopup="dialog" title={tr("pn.chat.ChipRow.rulesInForceForThis")} aria-label={tr("pn.chat.ChipRow.rules", { count: count ? ` · ${count}` : '' })} value={count ? tr("pn.keys.rulesOn", { count }) : undefined} onClick={() => openRulesSheet(chatId)}>{tr("aciraSettings.rules")}</Item>
}
