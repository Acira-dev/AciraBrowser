// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2 (spec 105 section 2.3): the views of the Connect component: entry, the ways (boxes), and each way's own full view (ready to use, plans, API key,
// coding agents, local models, other server) with the provider key form and the sign-in progress. Every word goes through `ct` (strings.ts: English by default, the host's language when it passes a translator).
import { ct } from './strings'
import { Key } from '../agent-ui/Parts'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Select } from '../../components/ChoiceSelect'
import { DotMatrix } from '../../components/DotMatrix'
import { ShimmerText } from '../../ui/ShimmerText'
import { ScrollRegion } from '../../components/ScrollRegion'
import { useFadeSnap } from './fadeSnap'
import { byName, helpLine, initialValues, keyEntries, keyField, localEntries, matches, missing, otherEntry, visibleFields } from './entries'
import { foundKey, foundName, useConnect } from './ctx'
import { BrandMark, markIdFor, markOfId } from './marks'
import { Check, Chevron, Cross, Expand, Glyph, Head, Loader, MarkPlate, Plate, useReducedMotion } from './parts'
import { AgentSheet, LimitedBadge, type LimitedAgent } from './agentSheet'
import { KEY_FOR_PLAN, PLAN_TILE, endedQuietly, keyInstead, planName, planSub, visiblePlans } from './plans'
import type { AgentRow, ConnectOutcome, ConnectView, FieldSpec, FoundItem, PlanView, ProviderEntry, WayId } from './types'

type Ok = Extract<ConnectOutcome, { ok: true }>

// ----------------------------------------------------------------------------------------------------------------------------------------
// Entry (board 05, no AI): one centred unit, nothing else
// ----------------------------------------------------------------------------------------------------------------------------------------
export function EntryView() {
  const c = useConnect()
  const reduced = useReducedMotion()
  return (
    <div className="cai-entry" data-cai-view="entry">
      <span className="cai-glyph"><DotMatrix preset="idle" size={32} reducedMotion={reduced} label="" /></span>
      <div className="cai-entry-title">{ct('entry.title')}</div>
      <div className="cai-entry-line">{ct('entry.line')}</div>
      {/* the flat main key (agent-ui Key), not the old shared primary with its sheen, rim and drop shadow */}
      <Key kind="main" onClick={() => c.push({ kind: 'ways' })}>{ct('connect')}</Key>
    </div>
  )
}

// ----------------------------------------------------------------------------------------------------------------------------------------
// Ways (board 03): six boxes, equal widths. 1 column: rows with a logo strip and a chevron; 2 columns: the short sub.
// ----------------------------------------------------------------------------------------------------------------------------------------
const join = (names: string[], max = 3) => names.slice(0, max).join(', ')

export function WaysView({ showHead }: { showHead: boolean }) {
  const c = useConnect()
  const two = c.cols === 2
  const keys = c.providers ? keyEntries(c.providers).length : undefined
  const more = keys !== undefined ? Math.max(0, keys - 3) : undefined
  const foundNames = c.found.map(foundName)
  const foundMarks = c.found.map(i => i.type === 'agent' ? markIdFor({ agent: i.agent.name }) : i.type === 'server' ? markOfId(i.server.preset ?? i.server.id) : markOfId(i.key.preset ?? i.key.id))
  const tiles: Array<{ way: WayId; icon: Parameters<typeof Glyph>[0]['name']; title: string; sub: string; short: string; logos: string[] }> = []
  if (c.found.length > 0) tiles.push({ way: 'found', icon: 'Search', title: ct('way.found'), sub: join(foundNames), short: ct('way.foundCount', { count: c.found.length }), logos: foundMarks.slice(0, 3) })
  tiles.push({ way: 'plan', icon: 'UserRound', title: ct('way.plan'), sub: PLAN_TILE.full, short: PLAN_TILE.short, logos: ['openai', 'claude', 'gemini'] })
  tiles.push({ way: 'key', icon: 'KeyRound', title: ct('way.key'), sub: more !== undefined ? ct('way.keySub', { more }) : ct('way.keySubMany'), short: keys !== undefined ? ct('way.keyShort', { count: keys }) : ct('way.keyShortMany'), logos: ['anthropic', 'openai', 'gemini'] })
  if (c.api.agents) tiles.push({ way: 'agents', icon: 'Terminal', title: ct('way.agents'), sub: 'Claude Code, Codex', short: 'Claude Code, Codex', logos: [] })
  tiles.push({ way: 'local', icon: 'Monitor', title: ct('way.local'), sub: 'Ollama, LM Studio, llama.cpp', short: 'Ollama, LM Studio', logos: ['ollama', 'lmstudio'] })
  tiles.push({ way: 'other', icon: 'Layers3', title: ct('way.other'), sub: ct('way.otherSub'), short: 'OpenAI-compatible', logos: [] })
  return (
    <div data-cai-view="ways">
      {showHead && <Head title={ct('ways.title')} onBack={c.pop} />}
      <div className="cai-tiles" data-cols={c.cols}>
        {tiles.map(t => (
          <button key={t.way} type="button" className="cai-tile" data-way={t.way} onClick={() => c.push({ kind: 'way', way: t.way })}>
            <Plate><Glyph name={t.icon} /></Plate>
            <span className="cai-tile-text"><b className="cai-name">{t.title}</b><small className="cai-sub">{two ? t.short : t.sub}</small></span>
            <span className="cai-logos">{!two && t.logos.map((m, i) => <BrandMark key={`${m}${i}`} id={m} size={14} />)}</span>
            <Chevron />
          </button>
        ))}
      </div>
    </div>
  )
}

// ----------------------------------------------------------------------------------------------------------------------------------------
// A way's own view
// ----------------------------------------------------------------------------------------------------------------------------------------
export function WayView({ view }: { view: Exclude<ConnectView, { kind: 'entry' } | { kind: 'ways' }> }) {
  if (view.kind === 'provider') return <ProviderView entry={view.entry} />
  if (view.kind === 'signin') return <SignInView id={view.id} {...(view.resume ? { resume: true } : {})} />
  switch (view.way) {
    case 'found': return <FoundView />
    case 'plan': return <PlansView />
    case 'key': return <KeyListView />
    case 'agents': return <AgentsView />
    case 'local': return <LocalView />
    case 'other': return <OtherView />
  }
}

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^[a-z_]+:\s*/i, '').slice(0, 240) || ct('err.generic')
/** A refusal as a sentence: the provider's own words stay, the status, the code and the path go (they are in "Sign-in details"). "… (HTTP 400, invalid_grant: the code was used). Try again." */
const plainRefusal = (text: string): string => text.replace(/\s*\(HTTP \d{3}(?:,[^():]*)?(?::\s*([^()]*))?\)/g, (_all, words?: string) => { const w = words?.trim().replace(/\.$/, ''); return w && !/(^|\s)\//.test(w) ? `: ${w}` : '' })
const usingLine = (o: Ok, fallback: string) => ct('using', { model: o.model ?? o.using ?? fallback })

type RowState = { phase: 'idle' | 'busy' | 'ok' | 'bad'; text?: string; /** a caution that came with the success (memory too small, quota used up) */ note?: string }

/** One row of a list that connects at once ("Use"): plate + mark, name + status, ONE button of one width (64). */
/** Which copy of a program runs, and any other copies that do not (the newest one is used: acp/detect.ts): plain information under the row, never an option. */
function CopyNote({ agent }: { agent: AgentRow }) {
  return (
    <p className="cai-note" data-testid="agent-copy" title={agent.path}>
      {agent.version ? ct('agent.copyUsed', { path: agent.path ?? '', version: agent.version }) : ct('agent.copyUsedPath', { path: agent.path ?? '' })}
      {(agent.otherCopies ?? []).map(o => <span key={o.path}><br />{o.version ? ct('agent.copyOlder', { path: o.path, version: o.version }) : ct('agent.copyOther', { path: o.path })}</span>)}
    </p>
  )
}

function UseRow({ mark, name, status, state, button, onUse, disabled, extra, badge, wrap }: { mark: string; name: string; status: string; state: RowState; button: string; onUse: () => void; disabled?: boolean; extra?: ReactNode; /** a quiet caution badge beside the name (a coding agent's limited isolation) */ badge?: ReactNode; /** the second line wraps instead of being cut (an agent row: its words may be long in another language) */ wrap?: boolean }) {
  return (
    <>
      <div className="cai-grow" data-state={state.phase}>
        <MarkPlate mark={mark} />
        <span className="cai-grow-text">
          {badge ? <span className="cai-nameline"><b className="cai-name">{name}</b>{badge}</span> : <b className="cai-name">{name}</b>}
          <small className={`cai-sub${state.phase === 'bad' ? ' is-bad' : state.phase === 'ok' ? ' is-ok' : ''}${wrap ? ' is-wrap' : ''}`} role={state.phase === 'bad' ? 'alert' : undefined}>{state.phase === 'bad' || state.phase === 'ok' || (state.phase === 'busy' && state.text) ? state.text : status}</small>
        </span>
        {state.phase === 'ok' ? <span className="cai-grow-state"><Check /></span>
          : button ? <button type="button" className="acira-button acira-button-secondary" disabled={disabled || state.phase === 'busy'} onClick={onUse}>{state.phase === 'busy' ? <Loader /> : button}</button> : <span />}
      </div>
      {state.phase === 'ok' && state.note && <p className="cai-note" role="status">{state.note}</p>}
      {extra}
    </>
  )
}

/** A row of a list connected ("Connected · Using Codex"): the same primary Done as the key and sign-in forms ends the connect (the side panel then shows the composer; without it the panel would hold this view for good). */
function DoneRow({ show }: { show: boolean }) {
  const c = useConnect()
  return show ? <button type="button" className="acira-button acira-button-primary acira-button-prominent cai-full" onClick={c.done}>{ct('done')}</button> : null
}

function useRows() {
  const [rows, setRows] = useState<Record<string, RowState>>({})
  const set = useCallback((key: string, s: RowState) => setRows(r => ({ ...r, [key]: s })), [])
  return { rows, set }
}

// ---- Ready to use ----
function foundStatus(i: FoundItem): string {
  if (i.type === 'agent') return i.agent.login === 'signed_in' ? `${ct('found.signedIn')}${i.agent.plan ? ` · ${i.agent.plan}` : ''}` : ct('found.onComputer')
  if (i.type === 'server') return ct('found.running', { models: i.server.models.slice(0, 2).map(m => m.id).join(', ') })
  return ct('found.keyIn', { where: i.key.envVars[0] ?? ct('fb.environment') })
}

export function FoundView() {
  const c = useConnect()
  const { rows, set } = useRows()
  // R101 UI-13: the coding agents found here are the SAME rows as in "Coding agent" (same anatomy, words, badge and sheet): "Use" on a limited one opens the confirm right here, "Set up" says what it adds.
  // Their facts and state come from the agents list; the rows of anything else (a server, a key) are the plain "Use" rows.
  const [agentRows, setAgentRows] = useState<AgentRow[] | undefined>()
  // R101 conn: the agents' facts decide what each row offers, so a read that fails (the scan is slow while other programs start) is tried again before the rows give up; and a row without facts still works: its Use asks the core, and what the core answers is a sheet (OK / set up) or one short line, never its paragraph
  // 14.10 (architecture review): the retries stop once the view is gone, and an older load never overwrites a newer one
  const agentsLive = useRef(true), agentsTicket = useRef(0)
  useEffect(() => { agentsLive.current = true; return () => { agentsLive.current = false } }, [])
  const loadAgents = useCallback(async (refresh = false) => {
    if (!c.api.agents) return
    const ticket = ++agentsTicket.current, mine = () => agentsLive.current && ticket === agentsTicket.current
    for (let i = 0; i < 3 && mine(); i++) {
      try { const list = await c.api.agents(refresh); if (mine()) setAgentRows(list); return } catch { await new Promise(r => setTimeout(r, 1500)) }
    }
    if (mine()) setAgentRows(a => a ?? [])
  }, [c.api])
  const hasAgents = c.found.some(i => i.type === 'agent')
  useEffect(() => { if (hasAgents) void loadAgents(); return c.api.onChange?.(() => { if (hasAgents) void loadAgents() }) }, [hasAgents, loadAgents, c.api])
  const rowOf = (item: FoundItem): AgentRow | undefined => (item.type === 'agent' && c.api.useAgent ? agentRows?.find(r => r.id === (item.agent.acpId ?? item.agent.id)) : undefined)
  const flow = useAgentRows(id => agentRows?.find(r => r.id === id), loadAgents)
  // (a host with no agents list answers a limited agent with needs-OK: the same confirm opens, with the generic note)
  const [plain, setPlain] = useState<FoundItem | undefined>()
  const use = async (item: FoundItem, acknowledged = false) => {
    const key = foundKey(item)
    set(key, { phase: 'busy' })
    try {
      const o = await c.api.useFound(item, acknowledged ? { acknowledged: true } : undefined)
      if (o.ok) { set(key, { phase: 'ok', text: usingLine(o, foundName(item)), ...(o.note ? { note: o.note } : {}) }); c.connected(o) }
      else if (o.needsAck) { set(key, { phase: 'idle' }); setPlain(item) }
      else if (o.needsSetup) { set(key, { phase: 'idle' }); void loadAgents(true) } // its row turns into "Set up" with the facts
      else set(key, { phase: 'bad', text: [o.reason, o.next].filter(Boolean).join(' ') })
    } catch (e) { set(key, { phase: 'bad', text: reasonOf(e) }) }
  }
  // what was connected here stays listed (as "Connected") until the person leaves the view
  const [seen, setSeen] = useState<FoundItem[]>(c.found)
  useEffect(() => { setSeen(prev => { const keys = new Set(prev.map(foundKey)); return [...prev, ...c.found.filter(i => !keys.has(foundKey(i)))] }) }, [c.found])
  return (
    <div data-cai-view="found">
      <Head title={ct('way.found')} onBack={c.pop} />
      {seen.length === 0 ? <Empty glyph="Search" title={ct('found.empty.title')} line={ct('found.empty.line')} /> : (
        <div className="cai-group">
          {seen.map((item, i) => {
            const r = rowOf(item)
            // an agent row waits for its facts (a moment) with no button, rather than offering a "Use" that would not know what it needs
            const waiting = item.type === 'agent' && !!c.api.useAgent && !!c.api.agents && agentRows === undefined
            return (
              <div key={foundKey(item)}>
                {i > 0 && <div className="cai-divider" />}
                {r
                  ? flow.row(r, markIdFor({ agent: item.type === 'agent' ? item.agent.name : r.name }), foundName(item))
                  : <UseRow mark={item.type === 'agent' ? markIdFor({ agent: item.agent.name }) : item.type === 'server' ? markOfId(item.server.preset ?? item.server.id) : markOfId(item.key.preset ?? item.key.id)} name={foundName(item)} status={foundStatus(item)} state={rows[foundKey(item)] ?? { phase: 'idle' }} button={waiting ? '' : ct('use')} onUse={() => void use(item)} wrap={item.type === 'agent'} />}
              </div>
            )
          })}
        </div>
      )}
      <DoneRow show={flow.anyOk || Object.values(rows).some(r => r.phase === 'ok')} />
      <div className="cai-help">{ct('found.help')}</div>
      {flow.sheetView}
      {plain && <AgentSheet agent={{ name: foundName(plain), note: ct('agent.note') }} mode="confirm" onClose={() => setPlain(undefined)} onUse={() => { const item = plain; setPlain(undefined); void use(item, true) }} />}
    </div>
  )
}

function Empty({ glyph, title, line }: { glyph: Parameters<typeof Glyph>[0]['name']; title: string; line: string }) {
  return <div className="cai-empty" role="status"><Glyph name={glyph} /><b className="cai-empty-title">{title}</b><span className="cai-empty-line">{line}</span></div>
}

// ---- Sign in with a plan ----
export function PlansView() {
  const c = useConnect()
  const [plans, setPlans] = useState<PlanView[] | undefined>()
  const load = useCallback(() => { void c.api.plans().then(setPlans).catch(() => setPlans(p => p ?? [])) }, [c.api])
  useEffect(() => { load(); return c.api.onChange?.(load) }, [c.api, load])
  // a sign-in that waits ends in its own page (done, closed, its time over): its row follows, also in a host that is not told of changes
  const waits = plans?.some(p => p.status === 'pending') === true
  useEffect(() => { if (!waits) return; const t = setInterval(load, 1500); return () => clearInterval(t) }, [waits, load])
  const list = plans ? visiblePlans(plans) : undefined
  const open = (p: PlanView) => {
    if (keyInstead(p)) { const e = c.providers?.find(x => x.id === KEY_FOR_PLAN[p.id]); if (e) c.push({ kind: 'provider', entry: e }); return }
    if (p.status === 'connected') return
    c.push({ kind: 'signin', id: p.id })
  }
  return (
    <div data-cai-view="plan">
      <Head title={ct('way.plan')} onBack={c.pop} />
      {!list ? <div className="cai-empty" role="status"><Loader /></div> : list.length === 0 ? <Empty glyph="UserRound" title={ct('plans.none.title')} line={ct('plans.none.line')} /> : (
        <div>
          {list.map(p => p.status === 'pending' ? (
            // a sign-in that still waits: one quiet line in its own row, with the way back to it and the way out
            <div key={p.id} className="cai-prow is-waiting" data-plan={p.id} data-status="pending">
              <MarkPlate mark={markIdFor({ subscription: p.id === 'chatgpt-codex' ? 'chatgpt' : p.name })} />
              <span className="cai-tile-text"><b className="cai-name">{planName(p)}</b><small className="cai-sub is-wrap" role="status">{planSub(p)}</small></span>
              <span className="cai-prow-keys">
                <button type="button" className="acira-button acira-button-secondary" onClick={() => c.push({ kind: 'signin', id: p.id, resume: true })}>{ct('continue')}</button>
                <button type="button" className="acira-button acira-button-quiet" onClick={() => { void c.api.cancelSignIn(p.id).catch(() => undefined).finally(load) }}>{ct('cancel')}</button>
              </span>
            </div>
          ) : (
            <button key={p.id} type="button" className="cai-prow" data-plan={p.id} data-status={p.status} onClick={() => open(p)} disabled={p.status === 'connected'} style={p.status === 'connected' ? { opacity: 1 } : undefined}>
              <MarkPlate mark={markIdFor({ subscription: p.id === 'chatgpt-codex' ? 'chatgpt' : p.name })} />
              <span className="cai-tile-text"><b className="cai-name">{planName(p)}</b><small className="cai-sub">{planSub(p)}</small></span>
              {p.status === 'connected' ? <Check /> : <Chevron />}
            </button>
          ))}
        </div>
      )}
      <div className="cai-help">{ct('plans.help')}</div>
    </div>
  )
}

// ---- Sign-in progress / outcome ----
type Phase = { kind: 'starting' } | { kind: 'waiting'; plan: PlanView } | { kind: 'connected'; plan: PlanView; outcome: Ok } | { kind: 'failed'; plan: PlanView | undefined; reason: string }

export function SignInView({ id, resume }: { id: string; resume?: boolean }) {
  const c = useConnect()
  const resuming = useRef(resume === true)
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' })
  const [plan, setPlan] = useState<PlanView | undefined>()
  const [code, setCode] = useState('')
  const [pasting, setPasting] = useState(false)
  const [copied, setCopied] = useState(false)
  const [run, setRun] = useState(0)
  const waited = useRef(false)
  const system = useRef(false)
  const live = useRef(true)
  const finished = useRef(false)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])

  const settle = useCallback(async (p: PlanView) => {
    if (finished.current) return
    if (p.status === 'connected') {
      finished.current = true
      try {
        const o = await c.api.finishPlan(p)
        if (!live.current) return
        if (o.ok) { setPhase({ kind: 'connected', plan: p, outcome: o }); c.connected(o) } else setPhase({ kind: 'failed', plan: p, reason: [o.reason, o.next].filter(Boolean).join(' ') })
      } catch (e) { if (live.current) setPhase({ kind: 'failed', plan: p, reason: reasonOf(e) }) }
    } else if (p.status === 'pending') {
      waited.current = true
      setPhase({ kind: 'waiting', plan: p })
    } else if (endedQuietly(p)) {
      // closed by the person, or its time is over: no failure. The view goes back to where it was started. (`none` before anything waited is only the list as it was before the start.)
      if (p.status === 'none' && !waited.current) return
      finished.current = true
      c.pop()
    } else {
      finished.current = true
      c.keep(false)
      setPhase({ kind: 'failed', plan: p, reason: plainRefusal(p.error ?? '') || ct('signin.didNot', { name: planName(p) }) })
    }
  }, [c])

  // start the real sign-in; then watch it until it is connected or says why not
  useEffect(() => {
    finished.current = false
    waited.current = false
    setPhase({ kind: 'starting' })
    let cancelled = false
    if (resuming.current) {
      // W-SIGNIN: this view was left while the page waited in its tab (the host swapped its surface: the person is on the sign-in page); it comes back to the SAME sign-in, it never starts another
      resuming.current = false
      void c.api.plans().then(list => {
        if (cancelled || !live.current) return
        const p = list.find(x => x.id === id)
        if (p) { waited.current = true; setPlan(p); void settle(p) } else c.pop()
      }).catch(() => { if (!cancelled && live.current) c.pop() })
      return () => { cancelled = true }
    }
    c.keep(true)
    void c.api.signIn(id, system.current ? { system: true } : undefined).then(p => { if (!cancelled && live.current) { waited.current = true; setPlan(p); void settle(p) } }).catch(e => { if (!cancelled && live.current) { finished.current = true; setPhase({ kind: 'failed', plan: undefined, reason: reasonOf(e) }) } })
    return () => { cancelled = true }
  }, [c.api, id, run]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (phase.kind !== 'waiting' && phase.kind !== 'starting') return
    const t = setInterval(() => { void c.api.plans().then(list => { const p = list.find(x => x.id === id); if (p && live.current) { setPlan(p); void settle(p) } }).catch(() => undefined) }, 1500)
    return () => clearInterval(t)
  }, [c.api, id, phase.kind, settle])
  // W-SIGNIN: leaving this VIEW does not cancel the sign-in. Opening the provider's page takes the person to another tab, and the host swaps this surface away while they are there (Settings and the
  // side panel show only on their own tab): that used to run a cancel from here, which closed the page the person had just been sent to. The sign-in ends by itself (done, refused, timed out), by
  // the Cancel button, by "Use another browser", or by the person closing its page; coming back to this surface re-attaches to it (ConnectAI, `resume`), and any other place says it in the plan's row.

  const p = plan ?? (phase.kind === 'waiting' || phase.kind === 'connected' ? phase.plan : undefined)
  const name = p ? planName(p) : id === 'chatgpt-codex' ? 'ChatGPT' : id
  const mark = markIdFor({ subscription: id === 'chatgpt-codex' ? 'chatgpt' : p?.name ?? id })
  const pending = p?.pending
  const page = pending?.verificationUri ?? pending?.authUrl
  const keyEntry = c.providers?.find(x => x.id === KEY_FOR_PLAN[id])
  const joined = phase.kind === 'connected' ? <span className="cai-joined"><Check /></span> : phase.kind === 'failed' ? <span className="cai-joined is-bad"><Cross /></span> : <span className="cai-dots" aria-hidden="true"><i className="cai-dot" /><i className="cai-dot" /><i className="cai-dot" /></span>
  const title = phase.kind === 'connected' ? ct('signin.connected', { name }) : phase.kind === 'failed' ? ct('signin.failed', { name }) : ct('signin.waiting', { name })
  return (
    <div data-cai-view="signin" className="cai-signin">
      {/* laid out like every other way: the head row with the way back, then everything on one left line. The arrow leaves the sign-in running (the plan's own row says that it waits); Cancel ends it. */}
      <Head title={ct('signin.title', { name })} onBack={phase.kind === 'connected' ? c.done : c.pop} />
      <div role="status" aria-live="polite">
        <div className="cai-link-row">
          <Plate>{c.brand(20)}</Plate>
          {joined}
          <Plate><BrandMark id={mark} size={20} /></Plate>
        </div>
        {phase.kind === 'connected' || phase.kind === 'failed' ? <div className="cai-entry-title">{title}</div> : <ShimmerText as="div" className="cai-entry-title" text={title} />}
        {phase.kind === 'connected' ? <div className="cai-entry-line">{ct('signin.willUse', { using: phase.outcome.using ?? ct('fb.yourPlan', { name }) })}{phase.plan.notice ? <><br />{phase.plan.notice}</> : null}</div>
          : phase.kind === 'failed' ? <div className="cai-entry-line">{phase.reason}</div>
          : <div className="cai-entry-line">{pending?.userCode ? ct('signin.enterCode') : ct('signin.openedPage', { name })}{pending?.userCode ? null : <><br />{ct('signin.byItself')}</>}</div>}
        {phase.kind === 'waiting' && pending?.userCode && (
          <div className="cai-coderow">
            <div className="cai-code" data-testid="sub-user-code">{pending.userCode}</div>
            <button type="button" className="acira-button acira-button-quiet" onClick={() => { void navigator.clipboard?.writeText(pending.userCode!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) }, () => undefined) }}>{copied ? ct('copied') : ct('copy')}</button>
          </div>
        )}
      </div>
      {phase.kind === 'waiting' && pending?.acceptsPaste && (
        <form className="cai-paste" onSubmit={e => { e.preventDefault(); if (!code.trim() || pasting) return; setPasting(true); void c.api.pasteCode(id, code.trim()).then(v => { setPlan(v); void settle(v) }).catch(() => undefined).finally(() => { setPasting(false); setCode('') }) }}>
          <div className="cai-field-label"><span>{ct('signin.pasteLabel')}</span></div>
          <div className="cai-paste-row">
            <div className="cai-field"><input className="cai-input" value={code} onChange={e => setCode(e.target.value)} spellCheck={false} autoComplete="off" aria-label={ct('signin.codeLabel', { name })} /></div>
            <button type="submit" className="acira-button acira-button-secondary" disabled={pasting || !code.trim()}>{pasting ? ct('checking') : ct('signin.useCode')}</button>
          </div>
        </form>
      )}
      {(phase.kind === 'waiting' || phase.kind === 'starting') && (
        <div className="cai-actions">
          <button type="button" className="acira-button acira-button-secondary" disabled={!page} onClick={() => page && c.api.openPage(page)}>{ct('signin.openAgain')}</button>
          <button type="button" className="acira-button acira-button-quiet" onClick={() => { void c.api.cancelSignIn(id); finished.current = true; c.pop() }}>{ct('cancel')}</button>
        </div>
      )}
      {(phase.kind === 'waiting' || phase.kind === 'starting') && c.api.canSignInElsewhere && (
        <div className="cai-links"><button type="button" className="cai-link cai-elsewhere" onClick={() => { system.current = true; finished.current = true; void c.api.cancelSignIn(id).finally(() => setRun(n => n + 1)) }}>{ct('signin.elsewhere')}</button></div>
      )}
      {phase.kind === 'failed' && (
        <div className="cai-actions">
          <button type="button" className="acira-button acira-button-primary" onClick={() => setRun(n => n + 1)}>{ct('tryAgain')}</button>
          {keyEntry && <button type="button" className="acira-button acira-button-secondary" onClick={() => c.push({ kind: 'provider', entry: keyEntry })}>{ct('signin.useKey')}</button>}
        </div>
      )}
      {phase.kind === 'failed' && c.api.failedExtra && <div className="cai-links">{c.api.failedExtra(id)}</div>}
      {phase.kind === 'connected' && <button type="button" className="acira-button acira-button-primary acira-button-prominent cai-full" onClick={c.done}>{ct('done')}</button>}
    </div>
  )
}

// ---- API key: the provider list ----
function ProviderRow({ e, onOpen }: { e: ProviderEntry; onOpen: (e: ProviderEntry) => void }) {
  return (
    <button type="button" className="cai-prow" data-provider={e.id} onClick={() => onOpen(e)}>
      <MarkPlate mark={e.mark} />
      <span className="cai-tile-text"><b className="cai-name">{e.name}</b><small className="cai-sub">{e.sub}</small></span>
      <Chevron />
    </button>
  )
}

export function KeyListView() {
  const c = useConnect()
  const [query, setQuery] = useState('')
  const content = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const all = useMemo(() => (c.providers ? keyEntries(c.providers) : undefined), [c.providers])
  const open = (e: ProviderEntry) => c.push({ kind: 'provider', entry: e })
  const typed = query.trim().length > 0
  const hits = useMemo(() => (all && typed ? [...all, ...(c.providers ? otherEntry(c.providers) ? [otherEntry(c.providers)!] : [] : [])].filter(e => matches(query, e)).sort(byName) : []), [all, c.providers, query, typed])
  const popular = all?.filter(e => e.popular) ?? []
  const rest = (all ?? []).filter(e => !e.popular).sort(byName)
  // no fully visible row or label sits in the 24 px bottom fade at scrollTop 0: the visible height is snapped to the rows (a row peeks under the fade instead)
  const snap = useFadeSnap(box, [all, query, typed, c.cols])
  return (
    <div data-cai-view="key" className="cai-listview" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Head title={ct('way.key')} onBack={c.pop} />
      <label className="cai-search">
        <Glyph name="Search" />
        <input className="cai-input" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={all ? ct('keys.search', { count: all.length }) : ct('keys.searchMany')} spellCheck={false} autoComplete="off" aria-label={ct('keys.searchMany')} />
      </label>
      <div className="cai-listbox" ref={box} data-snap={snap !== undefined ? '' : undefined} style={snap !== undefined ? ({ '--cai-snap': `${snap}px` } as CSSProperties) : undefined}>
        <ScrollRegion contentRef={content}>
          {!all ? <div className="cai-empty" role="status"><Loader /></div>
            : typed ? (hits.length === 0 ? <Empty glyph="Search" title={ct('keys.none', { query: query.trim() })} line={ct('keys.noneLine')} /> : hits.map(e => <ProviderRow key={e.id} e={e} onOpen={open} />))
            : (
              <>
                <div className="cai-label">{ct('keys.popular')}</div>
                {popular.map(e => <ProviderRow key={e.id} e={e} onOpen={open} />)}
                <div className="cai-label">{ct('keys.all')}</div>
                {rest.map(e => <ProviderRow key={e.id} e={e} onOpen={open} />)}
              </>
            )}
        </ScrollRegion>
      </div>
    </div>
  )
}

// ---- A provider's key / address form ----
function FieldInput({ f, value, onChange, refFor, masked, invalid, disabled }: { f: FieldSpec; value: string; onChange: (v: string) => void; refFor: (el: HTMLInputElement | null) => void; masked: boolean; invalid: boolean; disabled: boolean }) {
  if (f.kind === 'select') {
    return <Select className="cai-field cai-choice" wide label={f.label} disabled={disabled} value={value || f.defaultValue || ''} onChange={onChange} options={f.options ?? []} />
  }
  if (f.kind === 'secret-text') {
    return <div className="cai-field" data-area=""><textarea className="cai-input is-area" rows={3} autoComplete="off" spellCheck={false} value={value} placeholder={f.placeholder} onChange={e => onChange(e.target.value)} aria-label={f.label} disabled={disabled} /></div>
  }
  const secret = f.kind === 'secret'
  return (
    <div className="cai-field" data-masked={masked ? '' : undefined} aria-invalid={invalid || undefined}>
      <input className="cai-input" ref={refFor} type={secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} value={masked ? '••••••••••••••••' : value} placeholder={f.placeholder} onChange={e => onChange(e.target.value)} aria-label={f.label} aria-invalid={invalid || undefined} disabled={disabled} />
    </div>
  )
}

export function ProviderView({ entry, title }: { entry: ProviderEntry; title?: string }) {
  const c = useConnect()
  const [values, setValues] = useState<Record<string, string>>(() => initialValues(entry))
  const [phase, setPhase] = useState<'idle' | 'checking' | 'ok' | 'bad'>('idle')
  const [outcome, setOutcome] = useState<ConnectOutcome | undefined>()
  const [headers, setHeaders] = useState(false)
  const inputs = useRef<Record<string, HTMLInputElement | null>>({})
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const fields = visibleFields(entry, values)
  const key = keyField(entry)
  const miss = missing(entry, values)
  const busy = phase === 'checking'
  const set = (k: string, v: string) => { setValues(x => ({ ...x, [k]: v })); if (phase === 'bad') setPhase('idle') }
  const submit = async () => {
    if (busy || miss.length > 0 || phase === 'ok') return
    setPhase('checking')
    try {
      const o = await c.api.connectProvider(entry, values)
      if (!live.current) return
      setOutcome(o)
      if (o.ok) {
        // the secret leaves the form as soon as it was sent
        setValues(v => { const next = { ...v }; for (const f of entry.fields) if (f.kind === 'secret' || f.kind === 'secret-text') delete next[f.key]; return next })
        setPhase('ok'); c.connected(o)
      } else {
        setPhase('bad')
        if (o.keyBad && key) setTimeout(() => { inputs.current[key.key]?.focus(); inputs.current[key.key]?.select() }, 0)
      }
    } catch (e) { if (live.current) { setOutcome({ ok: false, reason: reasonOf(e) }); setPhase('bad') } }
  }
  const secretsShown = fields.filter(f => f.kind !== 'secret-text')
  const headerField = fields.find(f => f.kind === 'secret-text')
  const status = outcome
  const showStatus = phase === 'ok' || phase === 'bad'
  return (
    <form data-cai-view="provider" className="cai-form" onSubmit={e => { e.preventDefault(); void submit() }}>
      <Head title={title ?? entry.name} lead={title ? undefined : <MarkPlate mark={entry.mark} />} onBack={c.pop} />
      {secretsShown.map(f => (
        <div key={f.key}>
          <div className="cai-field-label"><span>{f.label}</span>{f.key === key?.key && entry.keyUrl && <button type="button" className="cai-link" onClick={() => c.api.openPage(entry.keyUrl!)}>{ct('form.getKey')}</button>}</div>
          <FieldInput f={f} value={values[f.key] ?? ''} onChange={v => set(f.key, v)} refFor={el => { inputs.current[f.key] = el }} masked={phase === 'ok' && f.kind === 'secret'} invalid={phase === 'bad' && status?.ok === false && !!status.keyBad && f.key === key?.key} disabled={busy || phase === 'ok'} />
          {f.help && <div className="cai-fhelp">{f.help}</div>}
        </div>
      ))}
      {headerField && (
        <div className="cai-more">
          <button type="button" className="cai-more-btn" aria-expanded={headers} onClick={() => setHeaders(o => !o)}><Chevron /><span>{headerField.label}</span></button>
          <Expand open={headers}>
            <div style={{ paddingTop: 6 }}>
              <FieldInput f={headerField} value={values[headerField.key] ?? ''} onChange={v => set(headerField.key, v)} refFor={() => undefined} masked={false} invalid={false} disabled={busy || phase === 'ok'} />
              {headerField.help && <div className="cai-fhelp">{headerField.help}</div>}
            </div>
          </Expand>
        </div>
      )}
      <div className="cai-help" style={{ marginTop: 8 }}>{helpLine(entry)}</div>
      {entry.note && <div className="cai-help" style={{ marginTop: 4 }}>{entry.note}</div>}
      <Expand open={showStatus}>
        {status && (status.ok
          ? <div className="cai-status ok" role="status"><Check /><span>{ct('form.connected', { using: status.model ?? status.using ?? entry.name })}<small className="cai-status-sub">{status.note ?? ct('form.changeModel')}</small></span></div>
          : <div className="cai-status bad" role="alert"><Glyph name="AlertTriangle" /><span>{status.reason}{status.next && <small className="cai-status-sub">{status.next}</small>}</span></div>)}
      </Expand>
      {phase === 'ok'
        ? <button type="button" className="acira-button acira-button-primary acira-button-prominent cai-full" onClick={c.done}>{ct('done')}</button>
        : <button type="submit" className="acira-button acira-button-primary acira-button-prominent cai-full" disabled={busy || miss.length > 0}>{busy ? <><Loader />{key ? ct('form.checkingKey') : ct('checking')}</> : ct('connect')}</button>}
    </form>
  )
}

// ---- Other server ----
export function OtherView() {
  const c = useConnect()
  const entry = c.providers ? otherEntry(c.providers) : undefined
  if (!c.providers) return <div data-cai-view="other"><Head title={ct('way.other')} onBack={c.pop} /><div className="cai-empty" role="status"><Loader /></div></div>
  if (!entry) return <div data-cai-view="other"><Head title={ct('way.other')} onBack={c.pop} /><Empty glyph="Layers3" title={ct('other.none.title')} line={ct('other.none.line')} /></div>
  return <ProviderView entry={entry} title={ct('way.other')} />
}

// ---- Coding agents ----
const agentWords = (s: Exclude<AgentRow['status'], 'ready' | 'needs_setup'>): string => ({ not_installed: ct('agent.notInstalled'), needs_login: ct('agent.needsLogin'), needs_node: ct('agent.needsNode'), needs_update: ct('agent.needsUpdate') })[s]
const NODE_URL = 'https://nodejs.org/en/download'
/** Its isolation is limited and it is installed: the quiet badge shows at rest, and stays after the person confirmed. */
const cautionOf = (a: AgentRow): boolean => (a.caution ?? a.limited) && a.status !== 'not_installed'
const limitedAgentOf = (a: AgentRow): LimitedAgent => ({ name: a.name, ...(a.lines ? { lines: a.lines } : {}), ...(a.setupLines ? { setupLines: a.setupLines } : {}), ...(a.note ? { note: a.note } : {}) })

/**
 * The behaviour of every coding-agent row, in the "Coding agent" list and for the agents of "Ready to use" (R101 UI-13): the same anatomy (mark, name + quiet badge, ONE calm line, ONE button),
 * the same words, and the same small sheet for everything that needs the person's word: "Use" on a limited agent is the confirm right there, "Set up" says what it adds first. States and steps are
 * neutral; only a refused action (the row's own `bad` state, with the reason) is in the error tone. `agentOf` finds a row by id; `reload` reads the agents again.
 */
function useAgentRows(agentOf: (id: string) => AgentRow | undefined, reload: (refresh?: boolean) => Promise<unknown> | void) {
  const c = useConnect()
  const { rows, set } = useRows()
  const [sheet, setSheet] = useState<{ id: string; mode: 'confirm' | 'info' | 'setup' } | undefined>()
  const run = async (a: AgentRow, ack: boolean) => {
    set(a.id, { phase: 'busy' })
    try {
      const o = await c.api.useAgent!(a.id, ack)
      if (o.ok) { set(a.id, { phase: 'ok', text: usingLine(o, a.name), ...(o.note ? { note: o.note } : {}) }); c.connected(o); void reload() }
      else if (o.needsAck) { set(a.id, { phase: 'idle' }); setSheet({ id: a.id, mode: 'confirm' }) } // the core wants the person's OK first: ask for it right here, never show a failure
      else if (o.needsSetup) { set(a.id, { phase: 'idle' }); setSheet({ id: a.id, mode: 'setup' }); void reload(true) } // it still needs its one-time setup: say what that adds
      else set(a.id, { phase: 'bad', text: [o.reason, o.next].filter(Boolean).join(' ') })
    } catch (e) { set(a.id, { phase: 'bad', text: reasonOf(e) }) }
  }
  const setup = async (a: AgentRow) => {
    set(a.id, { phase: 'busy', text: ct('agent.settingUp') }) // progress is in the row, in plain ink
    // (the row stays "Setting up…" until the new facts are in: it used to fall back to "needs a one-time setup" for a moment before it said "Use")
    try { const o = await c.api.setupAgent!(a.id); if (o.ok) { await reload(true); set(a.id, { phase: 'idle' }) } else set(a.id, { phase: 'bad', text: [o.reason, o.next].filter(Boolean).join(' ') }) } catch (e) { set(a.id, { phase: 'bad', text: reasonOf(e) }) }
  }
  const button = (a: AgentRow): { label: string; run: () => void } | undefined => {
    switch (a.status) {
      // "Use" on a limited agent opens the confirm sheet (nothing starts before its "Use it"); a verified one goes straight through. A chosen agent that must be confirmed again (a new version) can be used again.
      case 'ready': return a.selected && !a.limited ? undefined : { label: ct('use'), run: () => { if (a.limited) setSheet({ id: a.id, mode: 'confirm' }); else void run(a, false) } }
      case 'needs_setup': return c.api.setupAgent ? { label: ct('setUp'), run: () => setSheet({ id: a.id, mode: 'setup' }) } : undefined
      case 'not_installed': return a.installUrl ? { label: ct('get'), run: () => c.api.openPage(a.installUrl!) } : undefined
      case 'needs_node': return { label: ct('get'), run: () => c.api.openPage(NODE_URL) }
      case 'needs_update': return a.installUrl ? { label: ct('update'), run: () => c.api.openPage(a.installUrl!) } : undefined
      default: return undefined
    }
  }
  // one calm line: what it is and its state in plain words
  const words = (a: AgentRow): string => a.status === 'ready' ? (a.selected && !a.limited ? ct('agent.inUse') : a.version ? ct('agent.foundVersion', { version: a.version }) : ct('found.onComputer')) : a.status === 'needs_setup' ? ct('agent.setupNeeded') : a.status === 'needs_login' && a.loginCommand ? ct('agent.needsLoginCmd', { command: a.loginCommand }) : agentWords(a.status)
  const row = (a: AgentRow, mark: string, name = a.name) => {
    const b = button(a)
    return <UseRow mark={mark} name={name} status={words(a)} state={rows[a.id] ?? { phase: 'idle' as const }} button={b?.label ?? ''} onUse={() => b?.run()} wrap
      {...(cautionOf(a) ? { badge: <LimitedBadge agent={{ ...limitedAgentOf(a), name }} onOpen={() => setSheet({ id: a.id, mode: 'info' })} /> } : {})}
      {...(a.path && (a.status === 'ready' || a.status === 'needs_login') ? { extra: <CopyNote agent={a} /> } : {})} />
  }
  const sheetView = sheet && (() => {
    const a = agentOf(sheet.id)
    return a ? <AgentSheet agent={limitedAgentOf(a)} mode={sheet.mode} onClose={() => setSheet(undefined)} onUse={() => { setSheet(undefined); if (sheet.mode === 'setup') void setup(a); else void run(a, true) }} /> : null
  })()
  return { rows, set, row, run, sheetView, owns: (id: string) => id in rows, anyOk: Object.values(rows).some(r => r.phase === 'ok') }
}

export function AgentsView() {
  const c = useConnect()
  const [agents, setAgents] = useState<AgentRow[] | undefined>()
  const [checking, setChecking] = useState(false)
  const load = useCallback(async (refresh = false) => { try { setAgents(await c.api.agents?.(refresh)) } catch { setAgents(a => a ?? []) } }, [c.api])
  useEffect(() => { void load(); return c.api.onChange?.(() => { void load() }) }, [c.api, load])
  const flow = useAgentRows(id => agents?.find(x => x.id === id), load)
  return (
    <div data-cai-view="agents">
      <Head title={ct('way.agents')} onBack={c.pop} />
      {!agents ? <div className="cai-empty" role="status"><Loader /></div> : agents.length === 0 ? <Empty glyph="Terminal" title={ct('agent.none.title')} line={ct('agent.none.line')} /> : (
        <div className="cai-group">
          {agents.map((a, i) => (
            <div key={a.id}>
              {i > 0 && <div className="cai-divider" />}
              {flow.row(a, markIdFor({ agent: a.name }))}
            </div>
          ))}
        </div>
      )}
      <DoneRow show={flow.anyOk} />
      <div className="cai-foot">
        <span className="cai-help">{ct('agent.help')}</span>
        <button type="button" className="acira-button acira-button-quiet" disabled={checking} onClick={() => { setChecking(true); void load(true).finally(() => setChecking(false)) }}>{checking ? ct('checking') : ct('checkAgain')}</button>
      </div>
      {flow.sheetView}
    </div>
  )
}

// ---- Local models ----
export function LocalView() {
  const c = useConnect()
  const { rows, set } = useRows()
  const locals = c.providers ? localEntries(c.providers) : undefined
  const serverOf = (e: ProviderEntry) => c.report?.servers.find(s => s.id === e.id || s.preset === e.preset && !!e.preset)
  const use = async (e: ProviderEntry, s: NonNullable<ReturnType<typeof serverOf>>) => {
    set(e.id, { phase: 'busy' })
    try {
      const o = await c.api.useFound({ type: 'server', server: s })
      if (o.ok) { set(e.id, { phase: 'ok', text: usingLine(o, e.name), ...(o.note ? { note: o.note } : {}) }); c.connected(o) } else set(e.id, { phase: 'bad', text: [o.reason, o.next].filter(Boolean).join(' ') })
    } catch (err) { set(e.id, { phase: 'bad', text: reasonOf(err) }) }
  }
  return (
    <div data-cai-view="local">
      <Head title={ct('way.local')} onBack={c.pop} />
      {!locals ? <div className="cai-empty" role="status"><Loader /></div> : (
        <div className="cai-group">
          {locals.map((e, i) => {
            const s = serverOf(e)
            const running = s?.status === 'running' && s.models.length > 0
            const status = running ? ct('found.running', { models: s!.models.slice(0, 2).map(m => m.id).join(', ') }) : s?.status === 'installed' ? ct('local.installed') : s?.status === 'running' ? ct('local.noModel') : ct('local.notFound')
            const st = rows[e.id] ?? { phase: 'idle' as const }
            return (
              <div key={e.id}>
                {i > 0 && <div className="cai-divider" />}
                <UseRow mark={e.mark} name={e.name} status={status} state={st} button={running ? ct('use') : ct('setUp')} onUse={() => (running ? void use(e, s!) : c.push({ kind: 'provider', entry: e }))} />
              </div>
            )
          })}
        </div>
      )}
      <DoneRow show={Object.values(rows).some(r => r.phase === 'ok')} />
      <div className="cai-foot">
        <span className="cai-help">{ct('form.helpLocal')}</span>
        <button type="button" className="acira-button acira-button-quiet" disabled={c.scanning} onClick={() => void c.rescan()}>{c.scanning ? ct('checking') : ct('checkAgain')}</button>
      </div>
    </div>
  )
}
