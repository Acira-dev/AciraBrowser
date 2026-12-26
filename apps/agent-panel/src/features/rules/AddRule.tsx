// SPDX-License-Identifier: AGPL-3.0-only
// "Add a rule": two ways in, one outcome. (1) In your own words: type a sentence, main turns it into a proposed-rule card with
// Apply / Edit / Cancel (nothing applies before Apply). (2) Pick from a list: website, kind of action, decision, and for paying a
// spending limit, with a live sentence under the form so the person reads what they are about to save.
import { RuleEffect, type EffectRule, type EffectState } from './RuleEffect'
import type { ActionClass, Decision, PermissionCard } from '@contracts'
import { useMemo, useRef, useState } from 'react'
import { useApp } from '../../state/app'
import { MenuField } from '../../ui/MenuSelect'
import { tr, trRich, useTr } from '../../ui/tr'
import { discussRule } from './api'
import { RuleChangeCard } from './RuleChangeCard'
import {
  allowedDecisions,
  classLabel,
  DECISIONS,
  describeRuleSentence,
  type DiscussNote,
  GENERAL_TAB_CLASSES,
  hostOf,
  RULE_CURRENCIES,
  type RuleDefaultInfo,
  type RuleInput,
  type StoredRule,
} from './model'
import './rules.css'
import { plainError } from '../../approvals/plainError'

type Mode = 'words' | 'list'

export interface AddRuleProps {
  defaults: readonly RuleDefaultInfo[]
  /** Saved rules, for site suggestions. */
  rules?: readonly StoredRule[]
  profiles?: ReadonlyArray<{ profileId: string; name: string; label: string }>
  /** A rule was written (the list refreshes). */
  onSaved: () => void
  onCancel: () => void
  /** The list form saves directly (it is already explicit); the words form goes through a proposed-rule card. */
  onSaveList: (input: RuleInput) => void
}

const EXAMPLES = [tr("pn.rules.AddRule.neverLetItBuyAnything"), 'always ask before sending email from my work account', tr("pn.rules.AddRule.blockLinkedinCom")]

function Segmented({ value, options, label, onPick }: { value: Decision; options: readonly Decision[]; label: string; onPick: (d: Decision) => void }) {
  const tr = useTr()
  return (
    <div className="ap-seg" role="radiogroup" aria-label={label}>
      {options.map((d) => (
        <button key={d} type="button" role="radio" aria-checked={value === d} data-active={value === d || undefined} onClick={() => onPick(d)}>
          {tr(d === 'allow' ? 'permission.allow' : d === 'ask' ? 'site.ask' : 'permission.block')}
        </button>
      ))}
    </div>
  )
}

export function AddRule({ defaults, rules = [], profiles, onSaved, onCancel, onSaveList }: AddRuleProps) {
  const [mode, setMode] = useState<Mode>('words')
  return (
    <section className="rl-add" aria-label={tr("bt.addRule")} data-testid="add-rule">
      <div className="rl-tabs rl-tabs--small" role="tablist" aria-label={tr("pn.rules.AddRule.howToAddARule")}>
        <button type="button" role="tab" aria-selected={mode === 'words'} data-active={mode === 'words' || undefined} onClick={() => setMode('words')}>{tr("pn.rules.AddRule.inYourOwnWords")}</button>
        <button type="button" role="tab" aria-selected={mode === 'list'} data-active={mode === 'list' || undefined} onClick={() => setMode('list')}>{tr("pn.rules.AddRule.chooseFromAList")}</button>
      </div>
      {mode === 'words' ? <WordsForm profiles={profiles} onSaved={onSaved} onCancel={onCancel} /> : <ListForm defaults={defaults} rules={rules} profiles={profiles} onSave={onSaveList} onCancel={onCancel} />}
    </section>
  )
}

function WordsForm({ profiles, onSaved, onCancel }: { profiles: AddRuleProps['profiles']; onSaved: () => void; onCancel: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [card, setCard] = useState<PermissionCard | undefined>()
  const [notes, setNotes] = useState<DiscussNote[]>([])
  const [error, setError] = useState<string | undefined>()
  const input = useRef<HTMLInputElement>(null)

  const propose = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const r = await discussRule({ text: text.trim() })
      setNotes(r.notes)
      setCard(r.understood ? r.card : undefined)
    } catch (e) {
      setError(plainError(e, tr("pn.rules.AddRule.couldNotReadThat")))
    } finally {
      setBusy(false)
    }
  }

  if (card) {
    return (
      <div>
        <RuleChangeCard
          card={card}
          notes={notes}
          profiles={profiles}
          onRevised={(c, n) => {
            setCard(c)
            setNotes(n)
          }}
          onApplied={() => {
            setCard(undefined)
            setText('')
            onSaved()
          }}
          onCancel={() => {
            setCard(undefined)
            input.current?.focus()
          }}
        />
      </div>
    )
  }

  return (
    <form
      className="rl-add__words"
      aria-label={tr("pn.rules.AddRule.addARuleInYour")}
      onSubmit={(e) => {
        e.preventDefault()
        void propose()
      }}
    >
      <label className="ap-field">
        <span>{tr("pn.rules.AddRule.sayItLikeYouWould")}</span>
        <input ref={input} className="ap-input" value={text} placeholder={EXAMPLES[0]} onChange={(e) => setText(e.target.value)} autoFocus />
      </label>
      <p className="ap-muted rl-add__examples">{trRich("pn.rules.AddRule.forExample", { join: EXAMPLES.map((x) => `"${x}"`).join('; ') })}</p>
      {notes.length > 0 && (
        <ul className="rl-notes" aria-label={tr("pn.rules.AddRule.notes")}>
          {notes.map((n, i) => (
            <li key={`${n.code}-${i}`} className="ap-muted" data-note={n.code}>{n.text}</li>
          ))}
        </ul>
      )}
      {error && <p className="rl-error" role="alert">{error}</p>}
      <div className="ap-row">
        <button type="submit" className="ap-btn acira-button acira-button-primary ap-btn--primary ap-btn--sm" disabled={busy || !text.trim()}>{busy ? tr("rs.reading") : tr("pn.rules.AddRule.showMeTheRule")}</button>
        <button type="button" className="ap-link-btn" onClick={onCancel}>{tr("dialog.cancel")}</button>
      </div>
    </form>
  )
}

/** `effect` false and `submitLabel`: the Backtest page's draft uses this same form to make a rule it does not save (R101 UI-9): no "Effect on past actions" block (the backtest is the page), its own button word. */
export function ListForm({ defaults, rules, profiles, onSave, onCancel, effect = true, submitLabel }: { defaults: readonly RuleDefaultInfo[]; rules: readonly StoredRule[]; profiles: AddRuleProps['profiles']; onSave: (input: RuleInput) => void; onCancel: () => void; effect?: boolean; submitLabel?: string }) {
  const tr = useTr()
  const [site, setSite] = useState('')
  const [cls, setCls] = useState<ActionClass | '*'>('*')
  const [decision, setDecision] = useState<Decision>('block')
  const [limit, setLimit] = useState('')
  const [currency, setCurrency] = useState<string>('USD') // GUARD RULES2 (A2): a spending limit has a currency; the person sees and can change it
  const [touched, setTouched] = useState(false)
  // S2 (RU-3): which addresses the rule covers. Unset = the default for the decision (Block / Ask: whole site incl. subdomains; Allow: exact)
  const [scopePick, setScopePick] = useState<'subdomains' | 'exact' | undefined>()
  const [path, setPath] = useState('')
  // S2: read-only site (its own state next to Allow / Ask / Block)
  const [readOnly, setReadOnly] = useState(false)
  const tabs = useApp((s) => s.tabs)
  const suggestions = useMemo(() => {
    const hosts = new Set<string>()
    for (const t of tabs) {
      try {
        const u = new URL(t.url)
        if (u.protocol === 'https:' || u.protocol === 'http:') hosts.add(hostOf(u.origin))
      } catch {
        /* not a web tab */
      }
    }
    for (const r of rules) if (r.scope === 'website' && r.origin) hosts.add(hostOf(r.origin))
    return [...hosts].filter(Boolean)
  }, [tabs, rules])

  const info = cls === '*' ? undefined : defaults.find((d) => d.actionClass === cls)
  const options: readonly Decision[] = cls === '*' || cls === 'purchase' ? DECISIONS : allowedDecisions(info)
  const effective: Decision = options.includes(decision) ? decision : (options[0] ?? 'ask')
  const isPay = cls === 'purchase'
  // paying: Allow needs a limit; Ask and Block may have one ("over $50"); no limit means every payment
  const wantsLimit = isPay && (effective === 'allow' || limit.trim() !== '')
  const cap = Math.round(parseFloat(limit.replace(/[^0-9.]/g, '')) * 100)
  const capOk = Number.isFinite(cap) && cap > 0
  const siteOk = site.trim().length > 2 && /[a-z0-9]/i.test(site)
  const problems: string[] = []
  if (touched && !siteOk) problems.push(tr('rl.f.errSite'))
  if (touched && effective === 'allow' && isPay && !capOk) problems.push(tr('rl.f.errPay'))
  if (touched && limit.trim() !== '' && !capOk) problems.push(tr('rl.f.errLimit'))
  const originScope: 'subdomains' | 'exact' = scopePick ?? (effective === 'allow' ? 'exact' : 'subdomains')
  const pathOk = path.trim() === '' || (/^\/[^*?#\s]*$/.test(path.trim()) && path.trim().length <= 200)
  if (touched && !pathOk) problems.push(tr('rl.f.errPath'))
  const hostShown = site.trim().replace(/^https?:\/\//, '').replace(/^\*\./, '').replace(/[/?#].*$/, '').replace(/^www\./, '')
  const valid = siteOk && pathOk && (!wantsLimit || capOk || (effective !== 'allow' && limit.trim() === ''))
  // SIMPLE1 (11 Dec 2026): Acira asks before EVERY payment, so "Allow" for paying without a usable limit is said as what happens (it asks), never "Allow paying"; with a limit the sentence says it asks and never pays more
  const payAllowNoLimit = isPay && effective === 'allow' && !(wantsLimit && capOk)
  const preview = siteOk
    ? describeRuleSentence({ scope: 'website', origin: `https://${site.trim().replace(/^https?:\/\//, '')}`, actionClass: cls, decision: payAllowNoLimit ? 'ask' : effective, ...(wantsLimit && capOk ? { amountCapMinor: cap, amountCurrency: currency } : {}) }, { profiles })
    : undefined
  // R101 UI-5: "Effect on past actions" as the rule is made (the same rule the form would save); never blocks Add rule, a loosening rule renames it "Add anyway"
  const [fx, setFx] = useState<EffectState>({ status: 'idle', loosens: false, changed: 0 })
  const effectRule: EffectRule | null = siteOk && pathOk && (!wantsLimit || capOk || effective !== 'allow')
    ? { scope: 'website', origin: site.trim(), actionClass: readOnly ? '*' : cls, decision: readOnly ? 'ask' : effective, originScope, ...(readOnly ? { readOnly: true } : {}), ...(path.trim() ? { pathPrefix: path.trim() } : {}), ...(wantsLimit && capOk && !readOnly ? { amountCapMinor: cap, amountCurrency: currency } : {}) }
    : null

  return (
    <form
      className="rl-add__list"
      aria-label={tr('rl.f.aria')}
      onSubmit={(e) => {
        e.preventDefault()
        setTouched(true)
        if (!valid) return
        if (readOnly) onSave({ scope: 'website', origin: site.trim(), actionClass: '*', decision: 'ask', readOnly: true, originScope: scopePick ?? 'subdomains', ...(path.trim() ? { pathPrefix: path.trim() } : {}) })
        else onSave({ scope: 'website', origin: site.trim(), actionClass: cls, decision: effective, originScope, ...(path.trim() ? { pathPrefix: path.trim() } : {}), ...(wantsLimit && capOk ? { amountCapMinor: cap, amountCurrency: currency } : {}) })
      }}
    >
      <label className="ap-check rl-check rl-preset" data-testid="read-only-toggle">
        <input type="checkbox" role="switch" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
        <span>{tr('rl.f.readOnly')}<span className="ap-muted">{tr('rl.f.readOnlyHint')}</span></span>
      </label>
      <label className="ap-field">
        <span>{tr('rl.f.website')}</span>
        <MenuField className="ap-input" label={tr('rl.f.website')} options={suggestions} value={site} placeholder="shop.example" onChange={setSite} aria-invalid={touched && !siteOk ? true : undefined} />
      </label>
      <label className="ap-field">
        <span>{tr('rl.f.kind')}</span>
        <select value={readOnly ? '*' : cls} disabled={readOnly} onChange={(e) => setCls(e.target.value as ActionClass | '*')}>
          <option value="*">{tr('say.rule.everything')}</option>
          {GENERAL_TAB_CLASSES.map((c) => (
            <option key={c} value={c}>{classLabel(c, defaults)}</option>
          ))}
        </select>
      </label>
      {readOnly
        ? <p className="ap-muted rl-readonly-note" data-testid="read-only-note">{tr('rl.f.readOnlyNote')}</p>
        : <Segmented value={effective} options={options} label={tr('rl.f.decision')} onPick={setDecision} />}
      <label className="ap-field" data-testid="rule-scope">
        <span>{tr('rl.f.pages')}</span>
        <select value={originScope} onChange={(e) => setScopePick(e.target.value as 'subdomains' | 'exact')}>
          <option value="subdomains">{tr('rl.f.wholeSite')}</option>
          <option value="exact">{tr('rl.f.thisAddress')}</option>
        </select>
        <small className="ap-muted rl-scope-help">{originScope === 'subdomains' ? tr('rl.f.helpSub', { host: hostShown || tr('rl.f.thisSite'), example: hostShown || 'shop.example' }) : tr('rl.f.helpExact', { host: hostShown || tr('rl.f.thisExact') })}</small>
      </label>
      <label className="ap-field">
        <span>{tr('rl.f.path')}</span>
        <input className="ap-input" value={path} placeholder="/checkout" onChange={(e) => setPath(e.target.value)} aria-invalid={touched && !pathOk ? true : undefined} />
      </label>
      {isPay && (
        <label className="ap-field">
          <span>{tr(effective === 'allow' ? 'rl.f.limitAllow' : 'rl.f.limitOther')}</span>
          <input className="ap-input" inputMode="decimal" value={limit} placeholder="50" onChange={(e) => setLimit(e.target.value)} />
        </label>
      )}
      {isPay && (
        <label className="ap-field" data-testid="rule-currency">
          <span>{tr('rl.f.currency')}</span>
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {RULE_CURRENCIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
      )}
      {preview && <p className="rl-preview" data-testid="rule-preview">{preview}</p>}
      {effect && <RuleEffect rule={effectRule} onState={setFx} variant="inline" checkedAs="add-rule" />}
      {problems.length > 0 && (
        <ul className="rl-notes" role="alert">
          {problems.map((p) => (
            <li key={p} className="rl-error">{p}</li>
          ))}
        </ul>
      )}
      <div className="ap-row">
        <button type="submit" className="ap-btn acira-button acira-button-primary ap-btn--primary ap-btn--sm">{submitLabel ?? tr(fx.loosens ? 'rl.f.addAnyway' : 'rl.f.add')}</button>
        <button type="button" className="ap-link-btn" onClick={onCancel}>{tr('dialog.cancel')}</button>
      </div>
    </form>
  )
}
