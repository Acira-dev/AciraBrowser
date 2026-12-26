// SPDX-License-Identifier: AGPL-3.0-only
// "What Acira used" (founder, 26 Nov): after a run, one quiet line per protection that was actually used (the vault, the safety check, the questions asked of you), each with its icon.
// It sits in the receipt under the answer, on the same quiet text as the receipt line, and shows nothing for a protection the run did not use. It only names what the run's own steps,
// events and approvals carry (run/protections.ts): no secret, and nothing beyond the masked labels the steps already show.
import { Hand, KeyRound, ShieldWarn, ShieldCheck } from '@/ui/icons'
import type { ReactNode } from 'react'
import type { RunView } from '../state/runs'
import { currentLocale, tr, type MessageId } from '../ui/tr'
import { LearnedNotice } from '../features/rules/Learned'
import { protectionsUsed, type Protections, type VaultItem } from './protections'

const list = (items: string[]): string => {
  try { return new Intl.ListFormat(currentLocale(), { style: 'long', type: 'conjunction' }).format(items) } catch { return items.join(', ') }
}

function itemWords(i: VaultItem): string {
  switch (i.kind) {
    case 'login': return i.label ? tr('us.item.login', { account: i.label }) : tr('us.item.loginPlain')
    case 'card': return i.label ? tr('us.item.card', { label: i.label }) : tr('us.item.cardPlain')
    case 'totp': return tr('us.item.totp')
    case 'mailcode': return tr('us.item.mailcode')
    case 'maillink': return tr('us.item.maillink')
    default: return tr('us.item.password')
  }
}

/** The vault line: what was used, and (only when the run's measured count says no secret reached the AI) that the AI saw none of it. */
export function vaultLine(p: Protections, noSecretReachedAi: boolean): string | undefined {
  if (p.vault.length === 0) return undefined
  const items = list(p.vault.map(itemWords))
  return noSecretReachedAi ? tr('us.vault.safe', { items, count: p.vault.length }) : tr('us.vault.used', { items })
}

/** The safety-check line: counts from the run's own safety decisions; a block or the careful mode is named, with the warning shield.
 *  FIX14: "N blocked: it went beyond what you asked" counts ONLY steps the agent itself tried and the check refused (Protections.blocked). Held requests to other sites are other facts (summary.source 'page' = a page's
 *  own, 'effect' = inside an agent action's window): never in this count and never these words (each is a quiet row of the run's details: run/activity.ts). Zero refused steps = no "blocked" and no reason, so nothing reads as an accusation. */
export function checkLine(p: Protections): { text: string; warn: boolean } | undefined {
  if (p.cleared === 0 && p.blocked === 0 && !p.careful) return undefined
  const parts: string[] = []
  if (p.cleared > 0) parts.push(tr('us.check.cleared', { count: p.cleared }))
  if (p.blocked > 0) parts.push(tr('us.check.blocked', { count: p.blocked }))
  if (p.careful) parts.push(tr('us.check.careful'))
  const why = p.blocked > 0 ? tr('us.check.why') : ''
  return { text: tr('us.check.line', { parts: list(parts), why }), warn: p.blocked > 0 || p.careful }
}

/** The "asked you" line, and the card code you typed yourself. */
export function handLine(p: Protections): string | undefined {
  const out: string[] = []
  if (p.askedCount > 0) {
    const when = list(p.askedClasses.map(k => tr(k.key as MessageId, k.site ? { site: k.site } : undefined)))
    out.push(tr('us.hand.asked', { count: p.askedCount, when }))
  }
  if (p.typedCode) out.push(tr('us.hand.code'))
  return out.length > 0 ? out.join(' ') : undefined
}

/** R101 LEARN: the line for answers learned from the person: what was not asked again, and where (the same words as the Rules page's Learned group). */
export function learnedLine(p: Protections): string | undefined {
  if (p.learned.length === 0) return undefined
  const WHAT = { form: 'rs.learned.what.form', control: 'rs.learned.what.control', field: 'rs.learned.what.field', nav: 'rs.learned.what.nav' } as const
  const items = list([...new Set(p.learned.map(l => tr('rs.learned.row', { what: tr(WHAT[l.what]), site: l.site })))])
  return tr('us.learned.line', { items })
}

type UsedRow = { key: string; /** a warning, or something to undo: never hidden inside the line of the work */ loud?: boolean; icon: ReactNode; text: string; /** a small control after the text (R101 LEARN3: Undo for what this run learned) */ action?: { id: string; site: string } }

export function usedLines(run: RunView): UsedRow[] {
  const p = protectionsUsed(run)
  const rows: UsedRow[] = []
  const vault = vaultLine(p, run.receipt?.secretsToAi === 0)
  if (vault) rows.push({ key: 'vault', icon: <KeyRound size={14} />, text: vault })
  const check = checkLine(p)
  if (check) rows.push({ key: 'check', icon: check.warn ? <ShieldWarn size={14} /> : <ShieldCheck size={14} />, text: check.text, loud: check.warn })
  const hand = handLine(p)
  if (hand) rows.push({ key: 'hand', icon: <Hand size={14} />, text: hand })
  const learned = learnedLine(p)
  if (learned) rows.push({ key: 'learned', icon: <ShieldCheck size={14} />, text: learned })
  // R101 LEARN3: the person's yes was learned in THIS run: said where they read the result (the chat line sits inside the closed "Worked for" fold), with Undo
  for (const l of p.learnedNow) rows.push({ key: `learnedNow:${l.id}`, icon: <ShieldCheck size={14} />, text: tr('say.notice.learned', { site: l.site }), action: { id: l.id, site: l.site }, loud: true })
  return rows
}

export function UsedBlock({ run, only }: { run: RunView; only?: 'loud' | 'quiet' }) {
  const rows = usedLines(run).filter(r => !only || (only === 'loud') === !!r.loud)
  if (rows.length === 0) return null
  return (
    <ul className="ap-used" data-testid="used" aria-label={tr('us.aria')}>
      {rows.map(r => <li key={r.key} className="ap-used__row" data-used={r.key}><span className="ap-used__icon" aria-hidden="true">{r.icon}</span><span>{r.action ? <LearnedNotice id={r.action.id} site={r.action.site} text={r.text} plain /> : r.text}</span></li>)}
    </ul>
  )
}
