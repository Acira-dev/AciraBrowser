// SPDX-License-Identifier: AGPL-3.0-only
// The Backtest page's channels. `runBacktest` is read-only (rules.backtest {runIds, draft}: the core re-checks recorded actions with its real rule engine; nothing runs, nothing is saved).
// `applyDraft` is the ONLY thing here that changes anything, and only when the person presses "Apply this change to my rules": it goes through the normal save path of the Rules page
// (rules.upsert / rules.delete, each returning an undo token) and the default posture setting, exactly as the Rules and Behaviour pages do.
import { ipc } from '../../ipc/client'
import { deleteRule, undoRuleChange, upsertRule } from '../rules/api'
import { toRuleInput, type StoredRule } from '../rules/model'
import type { Say } from '@contracts'
import { activeRules, wireOp, type BacktestResult, type Draft, type DraftOp } from './model'

export function runBacktest(runIds: readonly string[], draft?: Draft): Promise<BacktestResult> {
  const rules = draft ? activeRules(draft).map(wireOp) : []
  const hasDraft = !!draft && (rules.length > 0 || draft.posture !== undefined)
  return ipc().invoke<BacktestResult>('rules.backtest', { runIds: runIds.slice(0, 20), ...(hasDraft ? { draft: { ...(rules.length ? { rules } : {}), ...(draft!.posture ? { posture: draft!.posture } : {}) } } : {}) })
}

/** What the connected AI drafted from the person's sentence. Nothing is saved by asking. */
export interface DraftedWords { ops: Array<Extract<DraftOp, { op: 'add' }> & { ticked: boolean; loosens: boolean }>; notes: Say[]; refused?: Say }
export const draftFromWords = (text: string, runIds: readonly string[]): Promise<DraftedWords> => ipc().invoke<DraftedWords>('rules.draftFromWords', { text, runIds: runIds.slice(0, 20) })
/** Can a connected AI answer a side question? (No: the field is not shown.) */
export const wordsAvailable = (): Promise<boolean> => ipc().invoke<{ available?: boolean } | undefined>('rules.draftFromWords', { probe: true }).then((r) => r?.available === true, () => false)

export interface Applied { count: number; undo: () => Promise<void> }

/** Saves the draft's rule edits through the normal path, then the posture as the default. Stops at the first refusal (what was saved before it can still be undone). */
export async function applyDraft(draft: Draft, saved: readonly StoredRule[]): Promise<Applied> {
  const tokens: string[] = []
  let count = 0
  let before: unknown
  try {
    for (const op of activeRules(draft)) {
      if (op.op === 'add') {
        const r = await upsertRule(op.rule)
        if (r.undo) tokens.push(r.undo)
      } else if (op.op === 'edit') {
        const base = saved.find((s) => s.id === op.id)
        if (!base) continue
        const r = await upsertRule(toRuleInput(base, op.rule))
        if (r.undo) tokens.push(r.undo)
      } else {
        const r = await deleteRule(op.id)
        if (r.undo) tokens.push(r.undo)
      }
      count++
    }
    if (draft.posture) {
      before = await ipc().invoke('settings.get', { key: 'defaultPosture' }).catch(() => undefined)
      await ipc().invoke('settings.set', { key: 'defaultPosture', value: draft.posture })
      count++
    }
  } catch (e) {
    await undoAll(tokens)
    throw e
  }
  const posture = draft.posture
  return {
    count,
    undo: async () => {
      await undoAll(tokens)
      if (posture) await ipc().invoke('settings.set', { key: 'defaultPosture', value: typeof before === 'string' ? before : 'ask_first' }).catch(() => undefined)
    },
  }
}

async function undoAll(tokens: readonly string[]): Promise<void> {
  for (const t of [...tokens].reverse()) await undoRuleChange(t).catch(() => false)
}
