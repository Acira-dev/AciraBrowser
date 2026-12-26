// SPDX-License-Identifier: AGPL-3.0-only
// "Effect on past actions" (R101 UI-5, spec 105 §2.22, board 16): before a rule is saved, what it WOULD have changed among the person's recent actions. One component, three
// places: the Rules page editor, "Always allow ... on this site" on an approval, and quarantine's "Make a rule from this case". It recounts as the rule is edited (debounced
// 300 ms, cancelled by the next edit), never blocks Save, and reads only what the ledger recorded (rules.backtest): nothing is run again. The warning style is for a rule that
// LOOSENS something (a change toward Allow, or Block to Ask); tightening and no change stay neutral.
import { useEffect, useId, useRef, useState } from 'react'
import { Spinner } from '@browser/components/Spinner'
import { AlertTriangle, ArrowRight, ChevronDown, Globe, History } from '../../ui/icons'
import { ipc } from '../../ipc/client'
import { openBacktest } from '../audit/handoff'
import { currentLocale, tr, trRich } from '../../ui/tr'
import './ruleEffect.css'

type Decision = 'allow' | 'ask' | 'block'
export interface EffectItem { id: string; at?: number; site: string; sentence: string; was: Decision; would: Decision; runId?: string; step?: number }
export interface EffectResult { sample: number; changed: number; to: Record<Decision, number>; loosens?: boolean; items?: EffectItem[] }

/** The rule as the person is making it: the same shape rules.upsert takes (rules.backtest reads it, it saves nothing). */
export interface EffectRule {
  id?: string
  scope: 'general' | 'website' | 'element'
  origin?: string
  actionClass: string
  decision: Decision
  originScope?: 'exact' | 'subdomains'
  pathPrefix?: string
  amountCapMinor?: number
  readOnly?: boolean
  element?: { origin: string; role?: string; namePattern?: string; urlPattern?: string }
}
export interface EffectState { status: 'idle' | 'checking' | 'ready' | 'error'; loosens: boolean; changed: number }

export const DEBOUNCE_MS = 300
/** The list shows 3, "Show N more" up to this many in all (no inner scroll box: the card grows). */
const FIRST = 3
const MOST = 15

/** A past case as one phrase, from its class only (the safety check keeps typed facts, never the page's words). */
const CASE_PHRASE: Record<string, string> = {
  purchase: tr("pn.rules.RuleEffect.paidOrBoughtSomething"), subscribe: tr("say.act.subscribe.did"), transfer: tr("say.act.transfer.did"), send_message: tr("say.act.send_message.did"), post_public: tr("say.act.post_public.did"), submit_form: tr("say.act.submit_form.did"), delete: tr("say.act.delete.did"),
  account_change: tr("say.act.account_change.did"), oauth_consent: tr("say.act.oauth_consent.did"), legal_assent: tr("say.act.legal_assent.did"), file_upload: tr("say.act.file_upload.did"), file_download: tr("say.step.download"), click: tr("pn.rules.RuleEffect.clickedAButton"), input_text: tr("pn.rules.RuleEffect.typedText"), select: tr("pn.rules.RuleEffect.choseAnOption"),
  nav_with_data: tr("say.act.nav_with_data.did"), nav_new_origin: tr("say.act.nav_new_origin.did"), dialog_accept: tr("say.act.dialog_accept.did"), unknown: tr("say.act.unknown.did"),
}
export const casePhrase = (actionClass: string): string => CASE_PHRASE[actionClass] ?? tr("pn.rules.RuleEffect.tookAnAction")

const WAS: Record<Decision, string> = { allow: tr("al.d.allowed"), ask: tr("al.d.asked"), block: tr("al.d.blocked") }
const WOULD: Record<Decision, string> = { allow: tr("rs.d.allow"), ask: tr("rs.d.ask"), block: tr("rs.d.block") }
const RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }

const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
export function whenWords(at: number | undefined, now = new Date()): string {
  if (!at) return ''
  const days = Math.round((startOfDay(now) - startOfDay(new Date(at))) / 86_400_000)
  if (days <= 1) return new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'auto' }).format(-Math.max(0, days), 'day') // "today", "yesterday"
  return new Intl.DateTimeFormat(currentLocale(), { day: 'numeric', month: 'short' }).format(new Date(at))
}

/** The sentence under the icon. Plain words, never a number without what it counts. */
export function effectLine(r: EffectResult, rule: EffectRule): { loosens: boolean; lead?: string; text: string } {
  const n = r.sample
  if (!n) return { loosens: false, text: tr("pn.rules.RuleEffect.noPastActionsToCheck") }
  if (!r.changed) return { loosens: false, text: tr("pn.rules.RuleEffect.inYourLastActionsThis2", { n: n }) }
  const loosens = r.loosens === true
  if (!loosens) return { loosens: false, text: tr("pn.rules.RuleEffect.inYourLastActionsThis", { n: n, changed: r.changed }) }
  const toAllow = r.to.allow > 0
  const clause = toAllow ? tr("pn.rules.RuleEffect.aciraWouldHaveWithoutAsking") : tr("pn.rules.RuleEffect.aciraWouldHaveAskedYou")
  return { loosens: true, lead: tr("pn.rules.RuleEffect.thisRuleLetsAciraDo"), text: tr("pn.rules.RuleEffect.inYourLastActionsIt", { n: n, changed: r.changed, clause: clause }) }
}

export function RuleEffect({ rule, onState, variant = 'card', checkedAs, fixed }: {
  /** Null while the rule is not complete (no site yet): nothing is checked and nothing shows. */
  rule: EffectRule | null
  onState?: (s: EffectState) => void
  /** 'card' sits in a card (THE divider above, 12 16 4 padding); 'inline' sits in the page (the same, without the side padding). */
  variant?: 'card' | 'inline'
  /** Tells a test or a host which check this is (data attribute only). */
  checkedAs?: string
  /** A result the host already has (quarantine's learned rule is replayed against stored cases by the safety check itself): shown as it is, nothing is asked. */
  fixed?: EffectResult
}) {
  const [counted, setResult] = useState<EffectResult | undefined>()
  const [counting, setStatus] = useState<EffectState['status']>('idle')
  // a result the host already has is shown from the first render (no effect in between, so nothing shows "checking" for a frame)
  const result = fixed ?? counted
  const status: EffectState['status'] = fixed ? 'ready' : counting
  const [open, setOpen] = useState(false)
  const run = useRef(0)
  const key = rule ? JSON.stringify(rule) + (fixed ? JSON.stringify(fixed) : '') : ''
  const listId = useId()
  const hostState = useRef(onState)
  hostState.current = onState

  useEffect(() => {
    if (!rule) {
      run.current += 1
      setResult(undefined)
      setStatus('idle')
      return
    }
    const mine = ++run.current
    if (fixed) return
    setStatus('checking')
    const timer = window.setTimeout(() => {
      ipc().invoke<EffectResult | undefined>('rules.backtest', rule).then(
        (r) => {
          if (mine !== run.current) return // a newer edit is being checked
          if (r && typeof r.sample === 'number' && typeof r.changed === 'number') { setResult(r); setStatus('ready') } else { setResult(undefined); setStatus('error') }
        },
        () => { if (mine === run.current) { setResult(undefined); setStatus('error') } },
      )
    }, DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
    // the rule's own content is the dependency (an object made fresh on every render must not restart the count)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  const line = result && rule ? effectLine(result, rule) : undefined
  const loosens = !!line?.loosens
  // keyed by whether there is a rule, not by the rule object: a host that builds a new object on every render must not make this run (and the host re-render) forever
  const present = rule !== null
  useEffect(() => {
    hostState.current?.({ status: present ? status : 'idle', loosens: status === 'ready' && loosens, changed: status === 'ready' ? result?.changed ?? 0 : 0 })
  }, [status, loosens, result, present])

  if (!rule) return null
  const items = (result?.items ?? []).slice(0, MOST)
  const more = Math.max(0, items.length - FIRST)
  const showCounts = !!result && result.changed > 0 && result.sample > 0
  const checking = status === 'checking'
  return (
    <section className={`ap-effect ap-effect--${variant}`} role="group" aria-label={tr("pn.rules.RuleEffect.effectOnPastActions")} aria-busy={checking || undefined} data-state={status} data-loosens={loosens || undefined} data-testid="rule-effect" data-checked-as={checkedAs}>
      <p className="ap-effect__line" role="status">
        <span className="ap-effect__ico" aria-hidden="true">
          {checking ? <Spinner size={14} className="ap-effect__spin" /> : loosens ? <AlertTriangle size={16} /> : <History size={16} />}
        </span>
        <span className="ap-effect__text">
          {status === 'error' ? tr("pn.rules.RuleEffect.couldnTCheckPastActions") : line ? <>{line.lead && <b>{line.lead}</b>}{line.text}</> : tr("pn.rules.RuleEffect.checkingYourRecentActions")}
        </span>
      </p>
      {showCounts && (
        <p className="ap-effect__counts" aria-label={tr("pn.rules.RuleEffect.whatWouldChange")}>
          {(['ask', 'block', 'allow'] as const).map((d) => <span key={d} data-zero={result.to[d] === 0 || undefined} data-d={d}>→ {WOULD[d]} {result.to[d]}</span>)}
        </p>
      )}
      {showCounts && items.length > 0 && (
        <>
          <ul className="ap-effect__list" aria-label={tr("pn.rules.RuleEffect.actionsThatWouldChange")}>
            {items.slice(0, FIRST).map((it) => <EffectRow key={it.id} item={it} />)}
          </ul>
          {more > 0 && (
            <>
              <div className="ap-effect__more-wrap" data-open={open || undefined}>
                <ul id={listId} className="ap-effect__list ap-effect__list--more" aria-label={tr("pn.rules.RuleEffect.moreActionsThatWouldChange")} inert={!open || undefined}>
                  {items.slice(FIRST).map((it) => <EffectRow key={it.id} item={it} />)}
                </ul>
              </div>
              <button type="button" className="ap-effect__toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}>
                {open ? tr("pn.rules.RuleEffect.showFewer") : tr("pn.rules.RuleEffect.showMore", { more: more })}<ChevronDown size={12} />
              </button>
              {open && result && result.changed > items.length && <p className="ap-effect__foot ap-effect__foot--tight">{trRich("pn.rules.RuleEffect.showingTheNewestOf", { count: items.length, changed: result.changed })}</p>}
            </>
          )}
        </>
      )}
      {status !== 'error' && <p className="ap-effect__foot">{tr("pn.rules.RuleEffect.checkedAgainstWhatAciraActually")}</p>}
      {/* R101 UI-9: the whole question has a page of its own (Settings > Acira > Backtest): this exact rule loaded as a draft, on the latest sessions. Not for a result the host already has (no rule to draft). */}
      {status === 'ready' && !fixed && (
        <button type="button" className="ap-effect__full" data-testid="rule-effect-full" onClick={() => { const { id, ...fields } = rule; void openBacktest({ draft: { rules: [id ? { op: 'edit', id, rule: fields } : { op: 'add', rule: fields }] } }) }}>{tr("pn.rules.RuleEffect.seeTheFullBacktest")}</button>
      )}
    </section>
  )
}

function EffectRow({ item }: { item: EffectItem }) {
  const loosening = RANK[item.would] < RANK[item.was]
  const when = whenWords(item.at)
  return (
    <li className="ap-effect__row" data-loosening={loosening || undefined}>
      <Globe size={16} className="ap-effect__site" aria-hidden="true" />
      <span className="ap-effect__what" title={item.sentence}>{item.sentence}{when && <span className="ap-effect__when"> · {when}</span>}</span>
      <span className="ap-effect__was">{WAS[item.was]}<ArrowRight size={12} className="ap-effect__arrow" aria-hidden="true" /><span className="ap-sr-only"> becomes </span><b>{WOULD[item.would]}</b></span>
    </li>
  )
}
