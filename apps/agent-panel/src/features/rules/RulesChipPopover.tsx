// SPDX-License-Identifier: AGPL-3.0-only
// The Rules chip popover under every composer: the rules in force for this chat. Rules applied by a task card are tagged
// "This task only" with a "Save to my rules" link; saved rules for the task's sites can be changed inline (live, with
// an Undo toast). A person decides what becomes a saved rule: Save is an explicit click, never automatic.
import type { CardRow, PermissionCard } from '@contracts'
import { useMemo, useState } from 'react'
import type { RulesChipPopoverProps } from '../../app/registry'
import { useActiveRun, useRun } from '../../state/runs'
import { toastUndo, upsertRule } from './api'
import { RuleEditor } from './RuleEditor'
import { classLabel, decisionLabel, decisionsForRule, elementLabel, hostOf, PROVENANCE_LABEL, scopeLabel, toRuleInput, type StoredRule } from './model'
import { rulesChipCount } from './model'
import { useRulesData } from './useRules'

import { tr, trRich } from '../../ui/tr'
import './rules.css'
import { plainError } from '../../approvals/plainError'

function latestCard(cards: Record<string, PermissionCard> | undefined): PermissionCard | undefined {
  const all = Object.values(cards ?? {}).filter((c) => c.state === 'applied' || c.state === 'draft')
  return all.sort((a, b) => a.revision - b.revision).at(-1)
}

export function RulesChipPopover({ chatId, runId, onOpenSettings, onClose }: RulesChipPopoverProps) {
  const explicit = useRun(runId)
  const active = useActiveRun(chatId)
  const run = explicit ?? active
  const card = latestCard(run?.cards)
  const { rules, defaults, error, refresh } = useRulesData()
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set())
  const [msg, setMsg] = useState<string | undefined>()

  const savedForSites = rules.filter((r) => r.scope !== 'general' && (!card?.sites.length || card.sites.map(hostOf).includes(scopeLabel(r)))).length
  const chipCount = rulesChipCount(card, savedForSites)
  const taskRows = useMemo(() => (card && card.state === 'applied' ? card.rows.filter((r) => r.rule.layer === 'task' && !r.suggested) : []), [card])
  const sites = card?.sites ?? []
  const siteKey = sites.map(hostOf).join('|')
  const relevant: StoredRule[] = useMemo(() => {
    const hosts = siteKey ? siteKey.split('|') : []
    return rules.filter((r) => r.scope !== 'general' && (hosts.length === 0 || hosts.includes(scopeLabel(r)))).slice(0, 6)
  }, [rules, siteKey])

  const save = async (row: CardRow) => {
    const r = row.rule
    setMsg(undefined)
    try {
      const { id: _id, ...input } = toRuleInput(r)
      void _id
      const out = await upsertRule(input)
      setSavedIds((s) => new Set(s).add(r.id))
      toastUndo(tr("pn.rules.RuleChangeCard.savedToYourRules"), out.undo, () => void refresh())
      void refresh()
    } catch (e) {
      setMsg(plainError(e, tr("pn.rules.RulesChipPopover.couldNotSaveThatRule")))
    }
  }

  const change = async (rule: StoredRule, patch: { decision?: StoredRule['decision'] }) => {
    if (!patch.decision) return
    setMsg(undefined)
    try {
      const out = await upsertRule(toRuleInput(rule, { decision: patch.decision }))
      toastUndo(tr("al.d.ruleChanged"), out.undo, () => void refresh())
      await refresh()
    } catch (e) {
      setMsg(plainError(e, tr("pn.rules.RuleChangeCard.couldNotChangeThatRule")))
    }
  }

  return (
    <div className="rl-pop" data-testid="rules-chip-popover">
      <h4 className="rl-pop__title">{trRich("pn.rules.RulesChipPopover.rulesForThisChat", { chipCount: chipCount > 0 ? ` · ${chipCount}` : '' })}</h4>
      {taskRows.length > 0 && (
        <section aria-label={tr("pn.rules.RulesChipPopover.rulesForThisTask")}>
          <p className="rl-pop__sub ap-muted">{tr("pn.rules.RulesChipPopover.thisTaskOnly")}</p>
          <ul className="ap-rules">
            {taskRows.map((row) => {
              const label = row.rule.scope === 'element' ? elementLabel(row.rule.element) : classLabel(row.rule.actionClass)
              const canSave = row.rule.scope !== 'general' && !savedIds.has(row.rule.id)
              return (
                <li key={row.rule.id} className="ap-rule rl-row" data-testid="task-rule">
                  <div className="ap-rule__main">
                    <span className="ap-rule__name">{label}</span>
                    <span className="ap-pill" data-decision={row.rule.decision}>{decisionLabel(row.rule.decision)}</span>
                  </div>
                  <p className="ap-rule__sub ap-muted">
                    {PROVENANCE_LABEL[row.provenance]} · {scopeLabel(row.rule)}
                    {canSave && (
                      <>
                        {' · '}
                        <button type="button" className="ap-link-btn" onClick={() => void save(row)}>{tr("pn.rules.RulesChipPopover.saveToMyRules")}</button>
                      </>
                    )}
                    {savedIds.has(row.rule.id) && ' · saved'}
                  </p>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {relevant.length > 0 && (
        <section aria-label={tr("pn.rules.RulesChipPopover.yourSavedRules")}>
          <p className="rl-pop__sub ap-muted">{tr("pn.rules.RulesChipPopover.yourSavedRules")}</p>
          <ul className="ap-rules">
            {relevant.map((r) => {
              const label = r.scope === 'element' ? elementLabel(r.element) : classLabel(r.actionClass, defaults)
              return (
                <li key={r.id} className="ap-rule rl-row" data-testid="saved-rule">
                  <div className="ap-rule__main">
                    <span className="ap-rule__name">{label}</span>
                    <span className="ap-muted">{scopeLabel(r)}</span>
                  </div>
                  <RuleEditor rule={r} label={label} locked={false} allowed={decisionsForRule(r, defaults)} onChange={(patch) => void change(r, patch)} />
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {taskRows.length === 0 && relevant.length === 0 && (
        <p className="rl-pop__empty">
          {tr("pn.rules.RulesChipPopover.usingAciraSDefaultsIt")}
        </p>
      )}
      {(msg || error) && <p className="rl-error" role="alert">{msg ?? error}</p>}
      <p className="rl-pop__help ap-muted">{tr("pn.rules.RulesChipPopover.blockBeatsAskAndAsk")}</p>
      <div className="ap-row">
        <button type="button" className="ap-link-btn" onClick={() => { onClose(); onOpenSettings() }}>{tr("pn.chats.ScheduledList.editInSettings")}</button>
        {run && <span className="ap-muted">{trRich("pn.rules.RulesChipPopover.forThisTask", { count: taskRows.length })}</span>}
      </div>
    </div>
  )
}

