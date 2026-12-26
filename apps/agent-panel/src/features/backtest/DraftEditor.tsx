// SPDX-License-Identifier: AGPL-3.0-only
// The draft of "A change" (Backtest step 3): rules added, edited or removed, and a different posture, kept ONLY in this page's memory. Nothing here is saved; the live rules are never touched
// until "Apply this change to my rules" on the result. Rules are made with the Rules page's own list form (website, kind of action, decision, limit, path), and edited from the person's own
// saved rules with the same Allow / Ask / Block control. A change a real save would refuse (a floor, a locked row) is refused by the core when the backtest runs.
import { useEffect, useRef, useState } from 'react'
import { Segmented } from '@browser/components/Segmented'
import { Spinner } from '@browser/components/Spinner'
import type { Decision, Posture, Say } from '@contracts'
import { Check, Plus, Trash2, X } from '../../ui/icons'
import { sayText, useTr, type MessageId } from '../../ui/tr'
import { ListForm } from '../rules/AddRule'
import { decisionsForRule, describeRuleSentence, type RuleDefaultInfo, type StoredRule } from '../rules/model'
import { draftFromWords, wordsAvailable } from './api'
import { effectiveDecision, loosensRow, opSentence, postureOptions, withAdded, withDecision, withoutOp, withPosture, withRemoval, withRowDecision, withTick, withWords, type Draft } from './model'

type Panel = 'add' | 'change' | 'posture' | undefined
const DECISION_LABEL: Record<Decision, MessageId> = { allow: 'permission.allow', ask: 'site.ask', block: 'permission.block' }

export function DraftEditor({ draft, onChange, saved, defaults, runIds = [], locked = false }: { draft: Draft; onChange: (d: Draft) => void; saved: readonly StoredRule[]; defaults: readonly RuleDefaultInfo[]; runIds?: readonly string[]; /** A backtest is running: the draft is what is being tested and does not change. */ locked?: boolean }) {
  const tr = useTr()
  const [panel, setPanel] = useState<Panel>()
  // "Describe the change in your own words": shown only when a connected AI can answer a side question. The AI drafts rows; nothing is saved by asking.
  const [canWords, setCanWords] = useState(false)
  const [words, setWords] = useState('')
  const [thinking, setThinking] = useState(false)
  const [said, setSaid] = useState<Say[]>([])
  const draftRef = useRef(draft)
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  draftRef.current = draft
  useEffect(() => {
    let alive = true
    void wordsAvailable().then((a) => { if (alive) setCanWords(a) })
    return () => { alive = false }
  }, [])
  const ask = async () => {
    const text = words.trim()
    if (!text || thinking) return
    setThinking(true)
    setSaid([])
    try {
      const out = await draftFromWords(text, runIds)
      // an answer that lands after this page was left (Run was pressed) never joins the draft
      if (!mounted.current) return
      if (out.ops.length) {
        onChange(withWords(draftRef.current, out.ops))
        setWords('')
      }
      setSaid([...(out.refused ? [out.refused] : []), ...out.notes])
    } catch {
      setSaid([{ id: 'say.draft.failed' }])
    } finally {
      if (mounted.current) setThinking(false)
    }
  }
  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? undefined : p))
  const mine = saved.filter((r) => r.layer === 'user')
  const postures = postureOptions()
  return (
    <div className="ap-bt__draft" data-testid="backtest-draft">
      {canWords && (
        <form className="ap-bt__words" role="search" onSubmit={(e) => { e.preventDefault(); void ask() }}>
          <label className="lib-search"><input className="ab-input" aria-label={tr('bt.words.label')} placeholder={tr('bt.words.label')} value={words} maxLength={400} spellCheck={false} disabled={thinking || locked} data-testid="backtest-words" onChange={(e) => setWords(e.target.value)} /></label>
          <button type="submit" className="ap-btn acira-button acira-button-secondary" disabled={thinking || locked || !words.trim()}>{thinking ? <><Spinner size={14} />{tr('bt.words.working')}</> : tr('bt.words.go')}</button>
        </form>
      )}
      {said.length > 0 && <div className="ap-bt__words-note" role="status" data-testid="backtest-words-note">{said.map((s, i) => <p key={`${s.id}-${i}`}>{sayText(s, '')}</p>)}</div>}
      {(draft.rules.length > 0 || draft.posture) && (
        <ul className="ap-bt__edits" aria-label={tr('bt.draft')}>
          {draft.rules.map((op, i) => op.op === 'add' && op.words ? (
            <li key={`${op.op}-${i}`} className="ap-bt__edit ap-bt__edit--words" data-off={op.off || undefined} data-testid="backtest-words-row">
              <button type="button" role="checkbox" aria-checked={!op.off} aria-label={tr('bt.words.include', { rule: opSentence(op, saved) })} className="ap-audit__box" disabled={locked} onClick={() => onChange(withTick(draft, i, !!op.off))}>
                <span className="ap-audit__tick" aria-hidden="true">{!op.off && <Check size={12} />}</span>
              </button>
              <span className="ap-bt__edit-text">
                <span>{opSentence(op, saved)}</span>
                {loosensRow(op) && <small>{tr('bt.words.more')}</small>}
                {op.note && <small className="ap-bt__edit-note">{sayText(op.note, '')}</small>}
              </span>
              <Segmented<Decision> label={tr('bt.decisionFor', { rule: opSentence(op, saved) })} value={op.rule.decision} options={(['allow', 'ask', 'block'] as const).map((d) => [d, tr(DECISION_LABEL[d])] as [Decision, string])} onChange={(d) => onChange(withRowDecision(draft, i, d))} />
              <button type="button" className="lib-icon" aria-label={tr('bt.takeOut', { what: opSentence(op, saved) })} onClick={() => onChange(withoutOp(draft, i))}><X size={14} /></button>
            </li>
          ) : (
            <li key={`${op.op}-${i}`} className="ap-bt__edit">
              <span>{opSentence(op, saved)}</span>
              <button type="button" className="lib-icon" aria-label={tr('bt.takeOut', { what: opSentence(op, saved) })} onClick={() => onChange(withoutOp(draft, i))}><X size={14} /></button>
            </li>
          ))}
          {draft.posture && (
            <li className="ap-bt__edit">
              <span>{tr('bt.postureRow', { posture: postures.find((p) => p.id === draft.posture)?.label ?? '' })}</span>
              <button type="button" className="lib-icon" aria-label={tr('bt.takeOutPosture')} onClick={() => onChange(withPosture(draft, undefined))}><X size={14} /></button>
            </li>
          )}
        </ul>
      )}
      <div className="ap-bt__draft-acts" role="group" aria-label={tr('bt.change.group')}>
        <button type="button" className="ap-btn acira-button acira-button-secondary" aria-expanded={panel === 'add'} onClick={() => toggle('add')}><Plus size={14} />{tr('bt.addRule')}</button>
        <button type="button" className="ap-btn acira-button acira-button-secondary" aria-expanded={panel === 'change'} disabled={mine.length === 0} title={mine.length === 0 ? tr('bt.noSaved') : undefined} onClick={() => toggle('change')}>{tr('bt.changeRule')}</button>
        <button type="button" className="ap-btn acira-button acira-button-secondary" aria-expanded={panel === 'posture'} onClick={() => toggle('posture')}>{tr('bt.switchPosture')}</button>
      </div>

      {panel === 'add' && (
        <div className="ap-bt__panel" data-testid="backtest-add">
          <ListForm defaults={defaults} rules={saved} profiles={undefined} onSave={(input) => { onChange(withAdded(draft, input)); setPanel(undefined) }} onCancel={() => setPanel(undefined)} effect={false} submitLabel={tr('bt.addToTest')} />
        </div>
      )}

      {panel === 'change' && (
        <div className="ap-bt__panel" data-testid="backtest-change">
          <ul className="ap-bt__rules">
            {mine.map((rule) => {
              const now = effectiveDecision(rule, draft)
              const options = decisionsForRule(rule, defaults)
              return (
                <li key={rule.id} className="ap-bt__rule" data-removed={now === 'removed' || undefined}>
                  <span className="ap-bt__rule-text">{describeRuleSentence(rule)}</span>
                  {now === 'removed' ? (
                    <button type="button" className="ap-link-btn" onClick={() => onChange({ ...draft, rules: draft.rules.filter((op) => !('id' in op && op.id === rule.id)) })}>{tr('bt.keep')}</button>
                  ) : (
                    <Segmented<Decision> label={tr('bt.decisionFor', { rule: describeRuleSentence(rule) })} value={now} options={options.map((d) => [d, tr(DECISION_LABEL[d])] as [Decision, string])} onChange={(d) => onChange(withDecision(draft, rule, d))} />
                  )}
                  <button type="button" className="lib-icon" aria-label={tr('bt.removeInTest', { rule: describeRuleSentence(rule) })} title={tr('bt.removeTitle')} disabled={now === 'removed'} onClick={() => onChange(withRemoval(draft, rule))}><Trash2 size={14} /></button>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {panel === 'posture' && (
        <div className="ap-bt__panel ap-bt__panel--row" data-testid="backtest-posture">
          <span className="ap-bt__panel-label">{tr('bt.postureAsk')}</span>
          <Segmented<Posture | 'same'> label={tr('bt.posture')} value={draft.posture ?? 'same'} options={[['same', tr('bt.asWas')], ...postures.map((p) => [p.id, p.label] as [Posture, string])]} onChange={(p) => onChange(withPosture(draft, p === 'same' ? undefined : p))} />
        </div>
      )}
    </div>
  )
}
