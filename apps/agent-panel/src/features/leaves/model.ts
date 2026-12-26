// SPDX-License-Identifier: AGPL-3.0-only
// "What leaves this computer": words for the measured numbers (S3, competitor report item 8). Only measured numbers are shown; where the agent cannot
// measure something the text says "not measured" / "unknown". Pure: no React, no IPC.
import type { LeavesView, Receipt } from '@contracts'
import { plainModelName } from '../model/modelChoice'

import { tr, listFacts } from '../../ui/tr'
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  if (n < 1024) return `${Math.round(n)} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** "3 sites", "3 Websites", "3 сайта": the catalog's own plural, never an English ending added to a word. */
const counted = (id: Parameters<typeof tr>[0], count: number): string => tr(id, { count })

/** What each safety rule watches for, in a sentence (the ledger carries only the rule's code: "B3" is never shown to a person). */
const RULE_IDS: Record<string, Parameters<typeof tr>[0]> = {
  B1: 'pn.leaves.model.aPageTriedToSteer', B2: 'pn.leaves.model.why.B2', B3: 'pn.leaves.model.why.B3', B4: 'pn.leaves.model.why.B4', B5: 'pn.leaves.model.why.B5', B6: 'pn.leaves.model.why.B6',
  B7: 'pn.leaves.model.why.B7', B8: 'pn.leaves.model.aPopupDownloadOrPermission', B8d: 'pn.leaves.model.why.B8d', C2: 'pn.leaves.model.why.C2', C3: 'pn.leaves.model.why.C3',
}
export const ruleWords = (ruleId: string): string => tr(RULE_IDS[ruleId] ?? 'pn.leaves.model.why.other')
const DID = { allow: 'pn.leaves.model.did.allow', block: 'pn.leaves.model.did.block', ask_user: 'pn.leaves.model.did.ask_user' } as const
/** "Blocked 2 times: a page tried to steer Acira" */
export const checkLine = (q: { ruleId: string; outcome: 'allow' | 'block' | 'ask_user'; count: number }): string => tr(DID[q.outcome], { count: q.count, rule: ruleWords(q.ruleId) })

const sentToModel = (bytes: string, images: number, model: string): string => images ? tr('pn.leaves.model.textAndShotsWent', { bytes, shots: counted('pn.n.screenshot', images), model }) : tr('pn.leaves.model.textWent', { bytes, model })

/** The one-line summary under a finished run. Null when this receipt predates the measurement (nothing is claimed). */
export function leavesLine(r: Pick<Receipt, 'leaves'> | undefined): string | null {
  const l = r?.leaves
  if (!l) return null
  const hosts = l.sites.length
  const sent = hosts === 0 ? tr("pn.leaves.model.noSiteReceivedAnythingFrom") : tr("pn.leaves.model.aciraSentDataTo", { site: counted('pn.n.site', hosts) })
  const model = l.model.provider ? (l.model.local === true ? tr("pn.leaves.model.theAiRanOnThis") : sentToModel(formatBytes(l.model.textChars), l.model.images, plainModelName(l.model.provider))) : tr("pn.leaves.model.noAiWasUsed")
  const secrets = l.secrets.toModel === 0 ? tr("pn.leaves.model.noSecretsReachedTheAi") : tr("pn.leaves.model.reachedTheAi", { count: l.secrets.toModel })
  return `${sent} · ${model} · ${secrets}`
}

export interface LeavesRow { label: string; value: string; note?: string }

/** The expanded view: one row per fact, each phrased from the numbers. */
export function leavesRows(l: LeavesView): LeavesRow[] {
  const rows: LeavesRow[] = []
  for (const s of l.sites) {
    const parts = [counted('pn.n.action', s.actions)]
    if (s.typedBytes > 0) parts.push(tr('pn.leaves.model.typed', { bytes: formatBytes(s.typedBytes) }))
    if (s.urlBytes > 0) parts.push(tr('pn.leaves.model.ofAddress', { bytes: formatBytes(s.urlBytes) }))
    if (s.savedLogins > 0) parts.push(counted('pn.n.savedLogin', s.savedLogins))
    if (s.savedCards > 0) parts.push(counted('pn.n.savedCard', s.savedCards))
    rows.push({ label: s.host, value: listFacts(parts) })
  }
  if (l.sites.length === 0) rows.push({ label: tr("rs.sites"), value: tr("pn.leaves.model.nothingWasTypedOpenedOr") })
  rows.push({ label: tr("pn.leaves.model.pagesOwnRequests"), value: tr('pn.leaves.model.notMeasured'), note: tr('pn.leaves.model.pagesContactThemselves') })
  if (l.model.provider) {
    rows.push({
      label: tr("pn.leaves.model.toTheAi2", { provider: plainModelName(l.model.provider) }),
      value: `${counted('pn.n.textResult', l.model.textItems)}, ${formatBytes(l.model.textChars)}; ${counted('pn.n.screenshot', l.model.images)}, ${formatBytes(l.model.imageBytes)}`,
      ...(l.model.local === true ? { note: tr("pn.leaves.model.thisModelRunsOnThis") } : l.model.local === null ? { note: tr("pn.leaves.model.whetherThisModelRunsOn") } : {}),
    })
  } else rows.push({ label: tr("pn.leaves.model.toTheAi"), value: tr("pn.leaves.model.nothingNoAiWasUsed") })
  rows.push({
    label: tr("pn.leaves.model.secretsThatReachedTheAi"),
    value: String(l.secrets.toModel),
    note: tr("pn.leaves.model.countedAfterHidingThem", { AI: l.secrets.masked > 0 ? tr("pn.leaves.model.hiddenBeforeItCouldReach", { count: l.secrets.masked }) : '', cards: l.secrets.vaultToModel > 0 ? tr('pn.leaves.model.fromYourVault', { count: l.secrets.vaultToModel }) : '' }),
  })
  rows.push({ label: tr("pn.leaves.model.savedLoginsCardsTypedInto"), value: String(l.secrets.filledIntoSites), note: tr("pn.leaves.model.theyGoToTheSite") })
  rows.push({ label: tr("pn.leaves.model.anotherAccountSDataThat"), value: String(l.secrets.crossProfileLeft) })
  for (const q of l.quarantine) rows.push({ label: tr("al.dr.safety"), value: checkLine(q) })
  return rows
}

// ---- Settings summary -------------------------------------------------------------------------------------------------------------------

export interface LeavesSummaryView {
  runs: { total: number; measured: number; unknown: number; firstAt?: number; lastAt?: number }
  sites: Array<{ host: string; runs: number; actions: number; typedBytes: number; urlBytes: number; savedLogins: number; savedCards: number }>
  models: Array<{ provider: string; local: boolean | null; runs: number; textChars: number; images: number; imageBytes: number }>
  secrets: { toModel: number; vaultToModel: number; masked: number; filledIntoSites: number; crossProfileLeft: number }
  quarantine: Array<{ ruleId: string; outcome: 'allow' | 'block' | 'ask_user'; count: number }>
  pageRequests: 'not_measured'
  endpoints: Array<{ id: string; label: string; host: string; when: string }>
}

/** Accepts only a well-formed summary; anything else is "not available" (never a guess). */
export function normalizeSummary(raw: unknown): LeavesSummaryView | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<LeavesSummaryView>
  if (!r.runs || typeof r.runs.total !== 'number' || !Array.isArray(r.sites) || !Array.isArray(r.endpoints) || !r.secrets) return null
  return { ...(r as LeavesSummaryView), models: Array.isArray(r.models) ? r.models : [], quarantine: Array.isArray(r.quarantine) ? r.quarantine : [], pageRequests: 'not_measured' }
}

export function summaryHeadline(s: LeavesSummaryView): string {
  if (s.runs.total === 0) return tr("pn.leaves.model.noFinishedRunsYetSo")
  const known = s.runs.measured
  const unknown = s.runs.unknown
  const base = tr("pn.leaves.model.acrossWithMeasurementsReceivedData", { runs: known, AI: s.secrets.toModel === 0 ? tr("pn.leaves.model.0SecretsReachedTheAi") : tr("pn.leaves.model.reachedTheAi", { count: s.secrets.toModel }), sites: s.sites.length })
  return unknown > 0 ? tr("pn.leaves.model.notMeasuredSoNumbersAre", { base: base, count: unknown }) : base
}
