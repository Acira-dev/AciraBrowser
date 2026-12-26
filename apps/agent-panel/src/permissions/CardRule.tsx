// SPDX-License-Identifier: AGPL-3.0-only
// One rule of the plan as a row of "What it may do" (MayRow.tsx): what the kind of action is called, where the rule comes from and what the engine lets the person choose. The panel only PROPOSES a change (card.edit); the policy
// engine clamps it, so a locked floor or a saved Block cannot be loosened from here: its place shows a lock, and a press on it says why.
import type { ActionClass, CardRow, CardRowSource, Decision, Provenance } from '@contracts'
import { ArrowDownToLine, ArrowUpRight, Bell, Check, ClipboardCheck, Eye, Globe, KeyRound, Paperclip, Send, ShieldCheck, ShoppingBag, Trash2, UserRound, Users, type LucideIcon } from '@/ui/icons'
import type { CardEdit } from '../ipc/types'
import { classLabel, decisionLabel, elementLabel, hostOf, keptForSite, lockedReasonFor } from '../features/rules/model'
import { tr, trRich, useTr, type MessageId } from '../ui/tr'
import { DECISIONS, MayRow } from './MayRow'

/** The kind of action as a glyph (spec 2.10); anything the table does not name reads as a plain shield. */
const CLASS_ICON: Partial<Record<ActionClass | '*', LucideIcon>> = {
  purchase: ShoppingBag, payment_entry: ShoppingBag, credential_entry: KeyRound, credential_fill: KeyRound, card_fill: KeyRound, submit_form: ClipboardCheck, send_message: Send, delete: Trash2, read: Eye,
  cart_add: ShoppingBag, navigate: Globe, nav_new_origin: Globe, nav_with_data: ArrowUpRight, private_network: Globe, oauth_consent: UserRound, legal_assent: UserRound, account_switch: UserRound, connector_write: Send, input_text: ClipboardCheck, click: ClipboardCheck, file_download: ArrowDownToLine, file_upload: Paperclip, account_change: UserRound, subscribe: Bell, post_public: Users, transfer: ArrowUpRight,
}

// read when drawn (not when the file loads): the language and the connected AI's name ('Suggested by Claude') are known only then
const SOURCE_LABEL = (): Record<CardRowSource, string> => ({ your_rule: tr("pn.permissions.CardRule.yourRule"), default: tr('pc.src.default'), your_request: tr("pn.permissions.CardRule.youAsked"), your_choice: tr('pc.src.your_choice'), suggested: tr('pc.src.suggested_ai'), not_asked: tr('pc.src.not_asked') })
const FROM_PROVENANCE = (): Record<Provenance, string> => ({ your_default: tr("pn.permissions.CardRule.yourRule"), acira_default: tr('pc.src.default'), from_message: tr("pn.permissions.CardRule.youAsked"), ai_suggestion: tr('pc.src.suggested_ai'), from_approval: tr('pc.src.approved'), from_skill: tr('pc.src.skill') })
export const sourceLabel = (row: CardRow): string => (row.source ? SOURCE_LABEL()[row.source] : FROM_PROVENANCE()[row.provenance])

const STRICT: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }

export interface CardRuleProps {
  row: CardRow
  /** The card is a draft the person can still change (before Run). */
  editable: boolean
  onChange: (patch: Omit<CardEdit, 'ruleId'>) => void
  /** FIX-4: what the general rule of this kind of action says for every other site, when this row is the person's own request for one named site (said once, on the row's quiet second line) */
  elsewhere?: Decision
  /** R101 W-UX: the site of a site rule, said on the row ("on shop.example") now that the card groups by decision, not by site */
  where?: string
  /** DSNB12: the card names the task's sites and asks about every OTHER website (its "Other websites" row): this row then says what it really covers, the task's own sites. At run time a site outside the plan asks even where this row allows (policy/step-decide.ts, scope.not_in_plan). */
  ofTask?: boolean
}

export function CardRule({ row, editable, onChange, where, elsewhere, ofTask }: CardRuleProps) {
  const tr = useTr()
  const { rule } = row
  // R101 CARD: a plan row says what it is in the person's words ("Start a subscription or repeat order", "Other websites"); every other row keeps the engine's label
  // the kind of action is worded from the catalog (say.row.*) in the person's language; the core's English label is only the fallback for a kind the catalog does not know
  const catalogLabel = (): string | undefined => { if (rule.actionClass === '*') return undefined; const id = `say.row.${rule.actionClass}` as MessageId; const w = tr(id); return w !== id ? w : undefined }
  const label = row.what ? tr(`pc.what.${row.what}` as MessageId) : ofTask && rule.actionClass === 'nav_new_origin' && rule.scope !== 'website' ? tr('pc.what.task_sites') : rule.scope === 'element' ? row.label ?? elementLabel(rule.element) : catalogLabel() ?? row.label ?? classLabel(rule.actionClass)
  const locked = rule.locked || (rule.layer !== 'task' && row.lockedReason !== undefined)
  // UPLOAD1: the engine says the loosest choice it takes on this row (a locked verdict of the kind, the person's saved rule): nothing looser is offered, and the menu says why
  const held = !locked && row.role !== 'where' && row.loosest !== undefined && STRICT[row.loosest] > STRICT.allow
  const reason = row.lockedReason ?? (held && rule.layer === 'user' ? tr("pn.rules.RuleRow.youCanChangeThisIn", { reason: `${sourceLabel(row)}.` }) : lockedReasonFor(rule.actionClass, held ? (row.loosest as Decision) : rule.decision))
  const Icon = row.role === 'where' ? Globe : CLASS_ICON[rule.actionClass] ?? ShieldCheck
  // a looser offer of the model: off until it is ticked (the checkbox lives in the icon column, so the text edge never moves)
  const offer = row.suggested || (rule.layer === 'task' && rule.source === 'ai_suggested')
  const site = rule.scope === 'website' && rule.origin ? hostOf(rule.origin) : undefined
  // what the menu may offer: never looser than a locked row; the site rows also say whether the choice is for this task or always
  // R101 CARD: "Other websites" is Ask or Block (it is never Allow: the person who wants no bounds says so in Settings)
  const choices = row.role === 'where' ? DECISIONS.filter(d => d !== 'allow') : locked ? DECISIONS.filter(d => STRICT[d] >= STRICT[rule.decision]) : held ? DECISIONS.filter(d => STRICT[d] >= STRICT[row.loosest as Decision]) : DECISIONS
  const canEdit = editable && (!(locked || held) || choices.length > 1)

  const from = row.source === 'default' || (!row.source && row.provenance === 'acira_default') ? '' : sourceLabel(row)
  // UX audit (22 Dec 2026): 14.11's "was Allow" on a row the person or the engine changed, as a quiet second line
  const was = row.previousDecision && row.previousDecision !== rule.decision ? tr('pn.au.was', { decision: decisionLabel(row.previousDecision) }) : ''
  const sub = [from, elsewhere ? tr(`agent.card.elsewhere.${elsewhere}`) : '', was].filter(Boolean)
  return (
    <MayRow data-testid="rule-row" data-locked={locked || undefined} data-suggested={row.suggested || undefined} data-added={row.added || undefined} data-role={row.role} data-provenance={row.provenance} data-source={row.source}
      icon={offer && editable ? <><input type="checkbox" className="au-rule__check" checked={!row.suggested} aria-label={tr("pn.rules.RuleRow.useThisAiSuggestion", { label: label })} onChange={e => onChange({ enabled: e.target.checked })} />{!row.suggested && <span className="au-rule__tick" aria-hidden="true"><Check size={14} /></span>}</> : <Icon size={20} />}
      label={<><span>{label}</span>{where && <span className="au-rule__where"> on {where}</span>}</>} title={where ? `${label} on ${where}` : label}
      sub={sub.length > 0 ? sub.map((w, i) => <span key={i} data-testid={elsewhere && i === sub.length - 1 ? 'row-elsewhere' : undefined}>{i > 0 ? ' · ' : ''}{w}</span>) : undefined}
      decision={rule.decision} choices={choices} why={row.role === 'where' ? undefined : locked ? tr("pn.rules.RuleRow.youCanChangeThisIn", { reason: reason }) : reason} editable={canEdit} onPick={d => onChange({ decision: d })}
      // a rule for one site: for this task, or kept for that site from now on. RULED 25 Dec 2026 (review round, N2): the words say what the core will store (`keep`), and a press only ever keeps the row to this task:
      // it never makes a lasting rule (it did, and the words did not change)
      extra={canEdit && site && !locked ? <button type="button" className="au-rule__scope" onClick={() => onChange({ scope: 'task' })}>{!keptForSite(row) ? tr("pn.permissions.CardRule.onlyThisTask") : trRich("pn.rules.RuleRow.alwaysOn", { site: site })}</button> : undefined} />
  )
}
