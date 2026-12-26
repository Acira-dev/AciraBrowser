// SPDX-License-Identifier: AGPL-3.0-only
// One row of the permission card (S4): plain name, the decision as a pill, the rule's source and scope underneath
// ("your default . everywhere"), a lock with the reason on locked rows, an unchecked checkbox on AI suggestions that are
// looser than the default, and "was Ask" when a revision changed the row. Editing opens the shared RuleEditor.
// Audit 99 PLAN-1: the verdict is a visible control ("Ask ▾"), the whole row opens it, a pencil shows on rows with something more to change
// (a site, a control, a spending limit), and a locked row says why when it is clicked or hovered instead of doing nothing.
import { useState } from 'react'
import { ChevronDown, Lock as LockKeyhole, Pencil } from '@/ui/icons'
import type { CardRow, Provenance, Rule } from '@contracts'
import type { RuleRowProps } from '../../app/registry'
import { openSettings } from '../../state/app'
import { RuleEditor } from './RuleEditor'
import { allowOnlyOf, classLabel, decisionLabel, elementLabel, hostOf, keptForSite, lockedReasonFor, onlyWords, PROVENANCE_LABEL, ruleWarning, scopeLabel } from './model'
import { tr, trRich } from '../../ui/tr'
import './rules.css'

/** UX pass FB (U3-17): who made the rule and where it applies, in the person's words, so a row never needs a second look to be understood. */
const WHO: Record<Provenance, string> = { your_default: tr("pn.rules.RuleRow.yourSavedRule"), acira_default: tr("pn.rules.RuleRow.aciraSDefault"), from_message: tr("pn.rules.RuleRow.fromYourMessage"), ai_suggestion: tr("pn.rules.RuleRow.aciraSuggests"), from_approval: tr("pn.rules.RuleRow.fromAnApproval"), from_skill: tr("pn.rules.RuleRow.fromASkill") }
/** The line under a row of the plan card. A plain shipped default for every site says nothing more than its word, so it has no line. */
/** "*.shop.test" is "shop.test and its subdomains"; the port of a test server is never part of a site's name. */
const siteWords = (site: string): string => { const h = site.replace(/:\d+$/, ''); return h.startsWith('*.') ? `${h.slice(2)} and its subdomains` : h }
export function cardSubLine(row: CardRow, rule: Rule, locked: boolean, reason: string, rawSite: string | undefined): string | undefined {
  const site = rawSite ? siteWords(rawSite) : undefined
  if (locked) return reason
  if (row.suggested) return tr("pn.rules.RuleRow.aciraSuggestsThisOffUnless", { site: site ? ` on ${site}` : '' })
  if (row.provenance === 'acira_default' && !site && rule.scope === 'general') return undefined
  const where = site ? `on ${site}` : rule.layer === 'task' ? 'this task' : 'all sites'
  return `${WHO[row.provenance]} · ${rule.layer === 'task' && site ? tr("pn.rules.RuleRow.thisTask", { where: where }) : where}`
}

/** `sentence` (the rule in plain words, e.g. in a proposed-rule card) is an extra of this component; the shell slot passes only the registry props. */
export function RuleRow({ row, editable, onChange, sentence, inline }: RuleRowProps & { sentence?: string }) {
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState(false)
  const [why, setWhy] = useState(false)
  const { rule } = row
  // R101 W-RULES C: a site allow-list reads "Only these sites: a.com, b.com", never "Everything: Block"; it has no Allow / Ask / Block to pick
  const only = allowOnlyOf(rule)
  const label = only ? onlyWords(only) : rule.scope === 'element' ? elementLabel(rule.element) : classLabel(rule.actionClass)
  // Floors and "ask every time" rows come from the shipped defaults; task rows are never locked.
  const locked = rule.locked || (rule.layer !== 'task' && row.lockedReason !== undefined)
  const isAiRow = rule.layer === 'task' && rule.source === 'ai_suggested'
  const warning = ruleWarning(rule)
  const site = rule.scope === 'website' && rule.origin ? hostOf(rule.origin) : undefined
  const reason = row.lockedReason ?? lockedReasonFor(rule.actionClass, rule.decision)
  const sub = inline ? cardSubLine(row, rule, locked, reason, site ?? (rule.scope === 'element' && rule.element?.origin ? hostOf(rule.element.origin) : undefined)) : locked ? reason : `${PROVENANCE_LABEL[row.provenance]} · ${scopeLabel(rule)}${row.suggested ? ' · looser than your default' : ''}`
  // a pencil only where there is detail to change: a site, a control or a spending limit
  const hasDetail = !!site || rule.scope === 'element' || !!rule.amountCapMinor
  const verdict = decisionLabel(rule.decision, inline ? false : rule.locked)

  return (
    <li className="ap-rule rl-row" data-testid="rule-row" data-locked={locked || undefined} data-suggested={row.suggested || undefined} data-decision={rule.decision} data-provenance={row.provenance} data-open={open || detail || undefined}>
      {sentence && <p className="rl-sentence" data-testid="rule-sentence">{sentence}</p>}
      <div className="ap-rule__main">
        {isAiRow && editable && (
          <label className="ap-rule__use" title={tr("pn.rules.RuleRow.useAciraSSuggestion")}>
            <input
              type="checkbox"
              checked={!row.suggested}
              aria-label={tr("pn.rules.RuleRow.useThisAiSuggestion", { label: label })}
              onChange={(e) => onChange?.({ enabled: e.target.checked })}
            />
          </label>
        )}
        {only ? (
          <span className="ap-rule__name" data-testid="rule-only">{label}</span>
        ) : editable && !locked ? (
          // the row is the control that opens the decision; its chip shows the caret
          <button type="button" className="ap-rule__hit" aria-expanded={open} aria-label={tr("pn.rules.RuleRow.editRule", { label: label })} onClick={() => setOpen((o) => !o)}>
            <span className="ap-rule__name">{label}</span>
            {!(inline && open) && <span className="ap-pill ap-rule__decision" data-decision={rule.decision}>{verdict}<ChevronDown size={10} className="ap-rule__caret" /></span>}
          </button>
        ) : editable && locked ? (
          // a locked row answers the click: why, and where it can be changed
          <button type="button" className="ap-rule__hit ap-rule__hit--locked" aria-expanded={why} aria-label={tr("pn.rules.RuleRow.whyThisIsLocked", { label: label })} title={tr("pn.rules.RuleRow.youCanChangeThisIn", { reason: reason })} onClick={() => setWhy((w) => !w)}>
            <span className="ap-rule__name">{label}</span>
            <span className="ap-pill ap-rule__decision" data-decision={rule.decision}><LockKeyhole size={12} aria-hidden="true" />{verdict}</span>
          </button>
        ) : (
          <>
            <span className="ap-rule__name">{label}</span>
            <span className="ap-pill ap-rule__decision" data-decision={rule.decision} title={locked ? reason : undefined}>{locked && <LockKeyhole size={12} />}{verdict}</span>
          </>
        )}
        {locked && <span className="ap-sr-only" role="img" aria-label={tr("workspaces.lockedShort")} />}
        {inline && open && editable && !locked && (
          // 90 §4: the segmented control swaps in for the word, on the same line; a choice, Esc or leaving it closes it
          <span className="boundary-seg ap-rule__seg" role="radiogroup" aria-label={tr("pn.rules.RuleRow.decisionFor", { label: label })}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }}
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false) }}>
            {(['allow', 'ask', 'block'] as const).map((d) => (
              <button key={d} type="button" role="radio" aria-checked={rule.decision === d} autoFocus={rule.decision === d} onClick={() => { onChange?.({ decision: d }); setOpen(false) }}>{decisionLabel(d)}</button>
            ))}
          </span>
        )}
        {editable && !locked && hasDetail && (
          <button type="button" className="ap-rule__pencil" aria-label={tr("pn.rules.RuleRow.changeWhereApplies", { label: label })} title={site ? tr("pn.rules.RuleRow.changeTheSiteOrLimit", { label: label }) : tr("pn.rules.RuleRow.changeTheLimit")} aria-expanded={detail} onClick={() => setDetail((d) => !d)}><Pencil size={12} /></button>
        )}
      </div>
      {(sub || (row.previousDecision && row.previousDecision !== rule.decision)) && (
        <p className="ap-rule__sub ap-muted">
          {sub}
          {row.previousDecision && row.previousDecision !== rule.decision && <>{sub ? ' · ' : ''}was {decisionLabel(row.previousDecision)}</>}
        </p>
      )}
      {editable && locked && why && (
        <p className="ap-rule__why" role="note" data-testid="rule-locked-why">{reason} <button type="button" className="ap-link-btn acira-link" onClick={() => openSettings('rules')}>{tr("pn.rules.RuleRow.settingsGtRules")}</button></p>
      )}
      {warning && <p className="rl-warning" role="note">{warning}</p>}
      {inline && detail && !locked && editable && site && (
        <div className="ap-rule__edit">
          <div className="boundary-seg ap-rule__seg" role="radiogroup" aria-label={tr("profilescope.appliesTo")}>
            <button type="button" role="radio" aria-checked={!keptForSite(row)} onClick={() => onChange?.({ scope: 'task' })}>{tr("pn.chat.Dock.thisTask")}</button>
            <button type="button" role="radio" aria-checked={keptForSite(row)} onClick={() => onChange?.({ scope: 'saved' })}>{trRich("pn.rules.RuleRow.alwaysOn", { site: site })}</button>
          </div>
        </div>
      )}
      {open && !locked && editable && !inline && (
        <RuleEditor rule={rule} site={site} label={label} kept={keptForSite(row)} onChange={(patch) => onChange?.(patch)} onClose={() => setOpen(false)} />
      )}
      {detail && !locked && editable && !inline && !open && (
        <RuleEditor rule={rule} site={site} label={label} kept={keptForSite(row)} onChange={(patch) => onChange?.(patch)} onClose={() => setDetail(false)} />
      )}
    </li>
  )
}
