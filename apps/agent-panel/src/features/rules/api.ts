// SPDX-License-Identifier: AGPL-3.0-only
// Thin typed wrappers over the rules.* / elements.pick IPC channels. Main re-validates everything: the panel only
// proposes. Every mutation returns an undo token that the UI turns into the "Undo" toast.
import { ipc } from '../../ipc/client'
import { showToast } from '../../state/app'
import type { Decision, PermissionCard, PlanChange, PlanReport, PlanView } from '@contracts'
import { type DiscussResult, normalizeRulesList, type PickedElement, type RuleInput, type RuleRevisionInfo, type RulesList, type StoredRule } from './model'

import { tr } from '../../ui/tr'
export async function listRules(): Promise<RulesList> {
  return normalizeRulesList(await ipc().invoke<unknown>('rules.list', {}))
}

export interface Mutation<T = unknown> {
  rule?: StoredRule
  undo?: string
  removed?: number
  extra?: T
}

export async function upsertRule(input: RuleInput): Promise<Mutation> {
  const r = await ipc().invoke<{ rule?: StoredRule; undo?: string } | undefined>('rules.upsert', input)
  return { rule: r?.rule, undo: r?.undo }
}

export async function deleteRule(id: string): Promise<Mutation> {
  const r = await ipc().invoke<{ undo?: string } | undefined>('rules.delete', { id })
  return { undo: r?.undo }
}

export async function resetRules(which: 'general' | 'all'): Promise<Mutation> {
  const r = await ipc().invoke<{ undo?: string; removed?: number } | undefined>('rules.delete', { reset: which })
  return { undo: r?.undo, removed: r?.removed }
}

export async function ruleRevisions(id: string): Promise<RuleRevisionInfo[]> {
  const r = await ipc().invoke<{ revisions?: RuleRevisionInfo[] } | RuleRevisionInfo[] | undefined>('rules.revisions', { id })
  return Array.isArray(r) ? r : r?.revisions ?? []
}

export async function revertRule(id: string, revision: number): Promise<Mutation> {
  const r = await ipc().invoke<{ rule?: StoredRule; undo?: string } | undefined>('rules.revert', { id, revision })
  return { rule: r?.rule, undo: r?.undo }
}

export async function undoRuleChange(token: string): Promise<boolean> {
  const r = await ipc().invoke<{ undone?: boolean } | undefined>('rules.revert', { undo: token })
  return !!r?.undone
}

/** Opens the in-page element picker (main, trusted overlay). Resolves to what an Element rule matches on, or null if cancelled. */
export async function pickElement(): Promise<PickedElement | null> {
  try {
    const r = await ipc().invoke<PickedElement | { element?: PickedElement } | null | undefined>('elements.pick', {})
    const pick = r && 'origin' in r ? r : (r as { element?: PickedElement } | null | undefined)?.element
    return pick && typeof pick.origin === 'string' ? pick : null
  } catch (e) {
    if (e instanceof Error && /CANCELLED/i.test(`${(e as { code?: string }).code ?? ''} ${e.message}`)) return null
    // 99 RUL-1: never a raw code (TARGET_SOURCE_UNAVAILABLE ...) in the person's face
    const code = e instanceof Error ? `${(e as { code?: string }).code ?? ''} ${e.message}` : ''
    if (/TARGET_SOURCE_UNAVAILABLE|NO_PAGE_TAB/.test(code)) throw new Error(tr("pn.rules.api.openThePageFirstThen"))
    if (/TARGET_SELECTION_ACTIVE/.test(code)) throw new Error(tr("pn.rules.api.aPickIsAlreadyOpen"))
    if (/TARGET_METADATA_UNSUPPORTED/.test(code)) throw new Error(tr("pn.rules.api.thatElementCanTBe"))
    if (/\b[A-Z]{3,}(?:_[A-Z]+)+\b/.test(code)) throw new Error(tr("pn.rules.api.thePageCouldNotBe"))
    throw e
  }
}

/** Toast with an Undo action for a mutation (the token comes from main). */
export function toastUndo(text: string, undoToken: string | undefined, onUndone?: () => void): void {
  if (!undoToken) {
    showToast(text)
    return
  }
  showToast(text, {
    label: tr("toast.undo"),
    run: () => {
      void undoRuleChange(undoToken).then((ok) => {
        if (ok) onUndone?.()
      })
    },
  })
}

// ---- plain-language rules and proposed-rule cards -------------------------------------------------------------------------

/** A sentence becomes a proposed-rule card (or edits the open one). Nothing applies until applyProposedCard. */
export async function discussRule(input: { text: string; cardId?: string; runId?: string; ruleId?: string }): Promise<DiscussResult> {
  const r = await ipc().invoke<Partial<DiscussResult> | undefined>('card.discuss', input)
  return { understood: !!r?.understood, ...(r?.card ? { card: r.card } : {}), notes: Array.isArray(r?.notes) ? r!.notes! : [], source: r?.source ?? 'none' }
}

export async function editProposedCard(cardId: string, edits: Array<{ ruleId: string; decision?: Decision; enabled?: boolean; scope?: 'task' | 'saved' }>): Promise<PermissionCard> {
  const r = await ipc().invoke<PermissionCard | { card?: PermissionCard } | undefined>('card.edit', { cardId, edits })
  const card = r && 'cardId' in r ? r : r?.card
  if (!card) throw new Error(tr("pn.rules.api.thatCardIsNoLonger"))
  return card
}

/** `scope` is the chip of a Before -> After card (this chat / always): sent only when the person's card has one; main honours it for a card the person's own words made. */
export async function applyProposedCard(cardId: string, scope?: 'task' | 'saved'): Promise<{ applied: number; saved: number; card?: PermissionCard; undo: string[] }> {
  const r = await ipc().invoke<{ applied?: number; saved?: number; card?: PermissionCard; undo?: string[] } | undefined>('card.apply', { cardId, ...(scope ? { scope } : {}) })
  return { applied: r?.applied ?? 0, saved: r?.saved ?? 0, ...(r?.card ? { card: r.card } : {}), undo: r?.undo ?? [] }
}

/** Cancel on a proposed-rule card: main closes the draft for good (a reload does not bring it back). Never throws: a card that is already gone is gone. */
export async function discardProposedCard(cardId: string): Promise<void> {
  try {
    await ipc().invoke('card.discard', { cardId })
  } catch {
    /* already closed */
  }
}

// ---- the Rules sheet of a chat (R101 W-RULES B): plan.get reads, plan.apply is the person's explicit Save --------------------------------------------------

/** The plan of a chat: its sites, rows, taken-away sites, allow-list, the saved rules that touch its sites and what never changes. Null when main cannot answer. */
export async function getPlan(chatId: string): Promise<PlanView | null> {
  const r = await ipc().invoke<PlanView | null | undefined>('plan.get', { chatId })
  return r && typeof r === 'object' && Array.isArray(r.rows) && Array.isArray(r.sites) ? r : null
}

/** Save a change to the plan of a chat. A change that tightens reaches the running task at once; the report says what was closed, withdrawn or already sent, and what was refused. */
export async function applyPlan(chatId: string, change: PlanChange): Promise<PlanReport> {
  const r = await ipc().invoke<PlanReport | undefined>('plan.apply', { chatId, change })
  if (!r || typeof r !== 'object' || !r.view) throw new Error(tr("pn.rules.api.planApplyNoReport"))
  return r
}

/** One Undo toast for several rule changes. */
export function toastUndoMany(text: string, tokens: readonly string[], onUndone?: () => void): void {
  if (tokens.length === 0) {
    showToast(text)
    return
  }
  showToast(text, {
    label: tr("toast.undo"),
    run: () => {
      void Promise.all(tokens.map((t) => undoRuleChange(t))).then((oks) => {
        if (oks.some(Boolean)) onUndone?.()
      })
    },
  })
}
