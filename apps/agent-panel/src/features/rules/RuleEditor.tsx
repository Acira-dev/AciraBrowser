// SPDX-License-Identifier: AGPL-3.0-only
// Inline editor for one rule: a segmented Allow | Ask | Block and, for website rows in a task card, the scope toggle
// "This task | Always on <site>". Locked rows are read-only with the reason. Edits are proposals: main (the policy engine)
// clamps them, so a locked floor or a saved Block can never be loosened from here.
import type { Decision } from '@contracts'
import { Lock } from '@/ui/icons'
import type { RuleEditorProps } from '../../app/registry'
import { DECISION_WORD, DECISIONS, decisionLabel, hostOf, lockedReasonFor } from './model'
import { tr, trRich } from '../../ui/tr'
import './rules.css'

export interface RuleEditorExtraProps {
  /** Decisions the person may pick (defaults to all; locked rows have none unless given). */
  allowed?: readonly Decision[]
  /** Compact label/aria prefix, e.g. the rule's plain name. */
  label?: string
  /** RULED 25 Dec 2026 (review round, N2): a card's row that the core will store as a lasting rule (`CardRow.keep`); without it the rule's own layer says it. */
  kept?: boolean
}

export function RuleEditor({ rule, site, locked, lockedReason, onChange, onClose, allowed, label, kept }: RuleEditorProps & RuleEditorExtraProps) {
  const isLocked = locked ?? rule.locked
  const options: readonly Decision[] = allowed ?? (isLocked ? [] : DECISIONS)
  const siteLabel = site ?? (rule.scope === 'website' ? hostOf(rule.origin) : undefined)
  const showScope = Boolean(site) && rule.scope === 'website'
  const scope: 'task' | 'saved' = kept ?? rule.layer !== 'task' ? 'saved' : 'task'

  if (isLocked && options.length === 0) {
    return (
      <div className="rl-editor" data-locked>
        <p className="rl-locked ap-muted">
          <Lock size={12} aria-hidden /> {lockedReason ?? lockedReasonFor(rule.actionClass, rule.decision)}
        </p>
        {onClose && (
          <button type="button" className="ap-link-btn" onClick={onClose}>
            {tr("taskmanager.close")}
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="rl-editor">
      <div className="ap-seg" role="radiogroup" aria-label={label ? tr("pn.rules.RuleRow.decisionFor", { label: label }) : tr("al.f.decision")}>
        {options.map((d) => (
          <button key={d} type="button" role="radio" aria-checked={rule.decision === d} data-active={rule.decision === d || undefined} onClick={() => rule.decision !== d && onChange({ decision: d })}>
            {isLocked ? decisionLabel(d, true) : DECISION_WORD[d]}
          </button>
        ))}
      </div>
      {showScope && (
        <div className="ap-seg" role="radiogroup" aria-label={tr("pn.rules.RuleEditor.whereThisRuleApplies")}>
          <button type="button" role="radio" aria-checked={scope === 'task'} data-active={scope === 'task' || undefined} onClick={() => scope !== 'task' && onChange({ scope: 'task' })}>
            {tr("pn.chat.Dock.thisTask")}
          </button>
          <button type="button" role="radio" aria-checked={scope === 'saved'} data-active={scope === 'saved' || undefined} onClick={() => scope !== 'saved' && onChange({ scope: 'saved' })}>
            {trRich("pn.rules.RuleEditor.alwaysOn", { siteLabel: siteLabel })}</button>
        </div>
      )}
      {isLocked && (lockedReason || options.length > 0) && (
        <p className="rl-locked ap-muted">
          <Lock size={12} aria-hidden /> {lockedReason ?? lockedReasonFor(rule.actionClass, rule.decision)}
        </p>
      )}
      {onClose && (
        <button type="button" className="ap-link-btn" onClick={onClose}>
          {tr("setup.done")}
        </button>
      )}
    </div>
  )
}
