// SPDX-License-Identifier: AGPL-3.0-only
// The proposed-rule card for plain-language rules ("never let it buy anything over $50 on amazon"): the person's sentence became
// one or more rows, shown in plain words with Apply / Edit / Cancel. NOTHING is in force until Apply (copy never says "added" or
// "saved" before it happened). Edit opens a text box ("Say what to change") that goes back to the policy engine (card.discuss), so
// the card always shows what main will really save: locked rows stay locked, a paying Allow only exists as a spending limit.
// R101 W-RULES C: a card made from the person's own words about sites and rows ("only use wikipedia.org", "stop using amazon", "never buy over $50 on amazon.com") carries `change`: it is drawn
// as a Before -> After table (ChangeTable) with the scope chips "This chat" / "Always" (pre-selected from the change, sent with Apply), the caution tone and the effect on past actions when it
// loosens, and one line per kind of action that can never change. Apply is one click and needs a real one (ui/trusted.ts). A card without `change` keeps its rows.
import type { PermissionCard, Rule } from '@contracts'
import { useEffect, useState, type MouseEvent } from 'react'
import { AskCard } from '../../approvals/AskCard'
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { Icon } from '../../../../../src/features/agent-ui/icons'
import { realInput } from '../../ui/trusted'
import { tr, useTr } from '../../ui/tr'
import { applyProposedCard, discardProposedCard, discussRule, editProposedCard, toastUndoMany } from './api'
import { ChangeTable, changeLines } from './ChangeTable'
import { RuleEffect, type EffectRule } from './RuleEffect'
import { RuleRow } from './RuleRow'
import { allowOnlyOf, classLabel, describeRuleSentence, elementLabel, toRuleInput, type DiscussNote } from './model'
import { lockedSentence } from './planModel'
import './rules.css'
import './changeCard.css'
import { plainError } from '../../approvals/plainError'

export interface RuleChangeCardProps {
  card: PermissionCard
  /** Notes the engine attached to this proposal (plain-language copy from main). */
  notes?: DiscussNote[]
  /** The card is the latest revision and still a draft (chat); Settings always passes true. */
  interactive?: boolean
  /** Names for "from account B" in the sentences. */
  profiles?: ReadonlyArray<{ profileId: string; name: string; label: string }>
  /** Applied: rules were written (Settings refreshes its lists here). */
  onApplied?: (r: { applied: number; saved: number }) => void
  onCancel?: () => void
  /** A new revision came back from main (edit / discuss). */
  onRevised?: (card: PermissionCard, notes: DiscussNote[]) => void
}

const errText = (e: unknown, fallback: string): string => plainError(e, fallback)

const NO_NOTES: DiscussNote[] = []
/** How many chosen rows are checked against past actions (the card stays one card; a longer proposal is checked for its first rows). */
const MAX_CHECKED = 3

/** The proposed row as rules.backtest takes it (the shape rules.upsert takes). A proposed rule has no stored id yet, so none is sent: the check is "if this rule were added". */
function effectRuleOf(rule: Rule): EffectRule {
  const { id: _id, ...input } = toRuleInput(rule)
  const extra = rule as { pathPrefix?: string; originScope?: 'exact' | 'subdomains'; readOnly?: boolean }
  return { ...(input as EffectRule), ...(extra.pathPrefix ? { pathPrefix: extra.pathPrefix } : {}), ...(extra.originScope ? { originScope: extra.originScope } : {}), ...(extra.readOnly ? { readOnly: true } : {}) }
}

export function RuleChangeCard({ card: initial, notes: initialNotes = NO_NOTES, interactive = true, profiles, onApplied, onCancel, onRevised }: RuleChangeCardProps) {
  const t = useTr()
  const [card, setCard] = useState(initial)
  // the scope chip: this chat / always, pre-selected from what the person's words meant; a card without a Before -> After has no chip
  const [scope, setScope] = useState<'task' | 'saved'>(initial.change?.scope ?? 'task')
  const [cancelled, setCancelled] = useState(false)
  const [notes, setNotes] = useState<DiscussNote[]>(initialNotes)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [done, setDone] = useState<{ applied: number; saved: number } | undefined>()
  // R101 final: "Effect on past actions" for the rows that would be applied; a row that loosens something renames Apply to "Apply anyway" (the same words as the other places this block shows)
  const [loosening, setLoosening] = useState<Record<string, boolean>>({})
  useEffect(() => {
    setCard(initial)
    setNotes(initialNotes)
  }, [initial, initialNotes])

  if (card.state === 'superseded') return null
  const draft = card.state === 'draft' && interactive && !done
  const chosen = card.rows.filter((r) => !r.suggested)
  const count = card.rows.length

  const revise = (next: PermissionCard, n: DiscussNote[]) => {
    setCard(next)
    setNotes(n)
    onRevised?.(next, n)
  }

  const edit = async (ruleId: string, patch: { decision?: 'allow' | 'ask' | 'block'; enabled?: boolean; scope?: 'task' | 'saved' }) => {
    setError(undefined)
    try {
      revise(await editProposedCard(card.cardId, [{ ruleId, ...patch }]), notes)
    } catch (e) {
      setError(errText(e, tr("pn.rules.RuleChangeCard.couldNotChangeThatRule")))
    }
  }

  const discuss = async () => {
    if (!text.trim()) return
    setBusy(true)
    setError(undefined)
    try {
      const r = await discussRule({ cardId: card.cardId, text: text.trim() })
      if (r.card && r.understood) {
        revise(r.card, r.notes)
        setText('')
        setEditing(false)
      } else {
        setNotes(r.notes)
      }
    } catch (e) {
      setError(errText(e, tr("pn.rules.RuleChangeCard.couldNotChangeThatRule")))
    } finally {
      setBusy(false)
    }
  }

  const apply = async (event: MouseEvent) => {
    // Apply changes what Acira may do: it acts on a real click or key press only (a synthetic event does nothing)
    if (!realInput(event)) return
    setBusy(true)
    setError(undefined)
    try {
      const r = await applyProposedCard(card.cardId, card.change ? scope : undefined)
      setDone({ applied: r.applied, saved: r.saved })
      toastUndoMany(card.change ? t(scope === 'saved' ? 'rc.done.saved' : 'rc.done.task') : r.saved > 0 ? tr("pn.rules.RuleChangeCard.savedToYourRules") : tr("pn.rules.RuleChangeCard.ruleAppliedForThisTask"), r.undo)
      onApplied?.({ applied: r.applied, saved: r.saved })
    } catch (e) {
      setError(errText(e, tr("pn.rules.RuleChangeCard.couldNotApplyTheRule")))
    } finally {
      setBusy(false)
    }
  }

  if (done && card.change) {
    // what was applied, in the card's own words; what reached a running task is the line the thread shows next (the core's notice: "You removed amazon.com. Acira closed its tab there.")
    const lines = changeLines({ ...card.change, scope }, t)
    return (
      <div className="ap-cardline rc-done" data-testid="rule-change-applied" data-scope={scope}>
        <p>{t(scope === 'saved' ? 'rc.done.saved' : 'rc.done.task')}</p>
        {lines.length > 0 && <p className="ap-muted rc-done__what">{lines.map((l) => t('rs.then', { name: l.what, decision: l.after })).join(' · ')}</p>}
      </div>
    )
  }
  if (done) {
    return (
      <p className="ap-cardline" data-testid="rule-change-applied">
        {done.saved > 0 ? tr("pn.rules.RuleChangeCard.savedToYourRules") : tr("pn.rules.RuleChangeCard.appliedForThisTask")} · {done.applied + done.saved}
      </p>
    )
  }

  const change = card.change
  // a change card the person cancelled stays as one quiet line (nothing was applied; the engine keeps no state for it)
  if (cancelled) return <p className="ap-cardline" data-testid="rule-change-cancelled">{t('rc.cancelled')}</p>
  // RULECARD8: a card that comes back already answered (its run is over; the panel was reopened): the same quiet line, never the actionable card again
  if (change && card.state === 'applied') return <p className="ap-cardline rc-done" data-testid="rule-change-applied" data-scope={scope}>{t(scope === 'saved' ? 'rc.done.saved' : 'rc.done.task')}</p>
  if (change && card.state === 'draft' && !interactive) return <p className="ap-cardline" data-testid="rule-change-cancelled">{t('rc.cancelled')}</p>
  // the effect on past actions is shown for every card that was always checked, and for a Before -> After card that LOOSENS (a tightening is one click: Apply)
  // (a Before -> After card checks only the rows it changes: a locked row the engine kept as it was is not a change)
  const changes = (row: { rule: Rule }): boolean => !change || change.rows.some((cr) => (cr.ruleId !== undefined && cr.ruleId === row.rule.id) || (cr.ruleId === undefined && cr.actionClass === row.rule.actionClass && (cr.site ?? '') === (row.rule.origin ?? '')))
  const checked = (change && !change.loosens ? [] : chosen.filter((row) => !allowOnlyOf(row.rule) && changes(row))).slice(0, MAX_CHECKED)
  const loose = !!change?.loosens || checked.some((row) => loosening[row.rule.id])

  const title = change ? t('rc.title') : count === 1 ? tr("pn.rules.RuleChangeCard.proposedRule") : tr("pn.rules.RuleChangeCard.proposedRules", { count: count })
  return (
    <AskCard role="region" aria-label={change ? t('rc.title') : tr("pn.rules.RuleChangeCard.proposedRule")} data-testid="rule-change-card" data-card-id={card.cardId} data-revision={card.revision} data-tone={change && loose ? 'caution' : undefined} title={title} line={change ? t('rc.nothing') : chosen.length === 0 ? tr("pn.rules.RuleChangeCard.nothingIsSelected") : tr("rc.nothing")}
      keys={editing && draft ? undefined : <>
        <Key disabled={!draft} onClick={() => { if (change) setCancelled(true); void discardProposedCard(card.cardId); onCancel?.() }}>{change ? t('rc.cancel') : tr("dialog.cancel")}</Key>
        <Key kind="main" data-tone={loose ? 'caution' : undefined} disabled={!draft || busy || (change ? false : chosen.length === 0)} onClick={(e) => void apply(e)}>{busy ? (change ? t('rc.applying') : 'Applying...') : loose ? (change ? t('rc.applyAnyway') : tr("bt.applyAnyway")) : change ? t('rc.apply') : tr("privacy.apply2")}</Key>
      </>}
      foot={<>
        <span className="ac-tools" role={change ? 'radiogroup' : undefined} aria-label={change ? t('rc.scope.aria') : undefined}>
          {change && (['task', 'saved'] as const).map((s) => (
            <TextButton key={s} role="radio" aria-checked={scope === s} aria-pressed={scope === s} disabled={!draft} onClick={() => setScope(s)}>{t(s === 'task' ? 'rc.scope.task' : 'rc.scope.saved')}</TextButton>
          ))}
        </span>
        <TextButton disabled={!draft || busy} aria-expanded={editing} onClick={() => setEditing((v) => !v)}>{change ? t('rc.edit') : tr("main.edit")}</TextButton>
      </>}>
      {count === 0 && !change && <p className="ap-muted">{tr("pn.rules.RuleChangeCard.nothingToChangeYet")}</p>}
      {change ? (
        <>
          <ChangeTable change={change} />
          {(change.locked ?? []).map((c) => <p key={c} className="rc-locked ap-muted" data-testid="change-locked"><Icon name="lock" size={16} />{lockedSentence(c)}</p>)}
          {change.loosens && <p className="rl-warning rc-loosens" role="note">{t('rs.loosenLead')}</p>}
        </>
      ) : (
        <ul className="ap-rules">
          {card.rows.map((row) => (
            <RuleRow key={row.rule.id} row={row} editable={draft} sentence={describeRuleSentence(row.rule, { profiles })} onChange={(patch) => void edit(row.rule.id, patch)} />
          ))}
        </ul>
      )}
      {notes.length > 0 && (
        <ul className="rl-notes" aria-label={tr("pn.rules.AddRule.notes")}>
          {notes.map((n, i) => (
            <li key={`${n.code}-${i}`} className="ap-muted" data-note={n.code}>{n.text}</li>
          ))}
        </ul>
      )}
      {draft && checked.length > 0 && checked.map((row) => (
        <div key={row.rule.id} className="rl-change__effect" data-testid="rule-change-effect">
          {chosen.length > 1 && <p className="ap-muted rl-change__effect-for">{row.rule.scope === 'element' ? elementLabel(row.rule.element) : classLabel(row.rule.actionClass)}</p>}
          <RuleEffect rule={effectRuleOf(row.rule)} variant="inline" checkedAs="rule-change" onState={(s) => setLoosening((prev) => (prev[row.rule.id] === s.loosens ? prev : { ...prev, [row.rule.id]: s.loosens }))} />
        </div>
      ))}
      {editing && draft && (
        <form
          className="rl-change__edit"
          onSubmit={(e) => {
            e.preventDefault()
            void discuss()
          }}
        >
          <label className="ap-field">
            <span>{tr("pn.rules.RuleChangeCard.sayWhatToChange")}</span>
            <input className="ac-quote" value={text} placeholder={tr("pn.rules.RuleChangeCard.forExampleAlsoBlockDownloads")} onChange={(e) => setText(e.target.value)} autoFocus />
          </label>
          <div className="au-keys">
            <Key type="submit" kind="main" disabled={busy || !text.trim()}>{tr("pw.frame.update")}</Key>
            <Key onClick={() => setEditing(false)}>{tr("taskmanager.close")}</Key>
          </div>
        </form>
      )}
      {error && <p className="rl-error" role="alert">{error}</p>}
      
    </AskCard>
  )
}
