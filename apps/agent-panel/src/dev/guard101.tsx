// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only (GUARD panel): the plan and tasks section, the in-chat gate (sign in / no tasks left / 3 left) and the two safety-server status lines, in the panel's own frame, in both themes, from a local fake account
// answer (no network). `npm run dev` -> /guard101.html?state=signedout|free20|free3|free0|plus|pro&theme=dark|light&w=368&part=settings|chat
import { createRoot } from 'react-dom/client'
import '@browser/fonts.css'
import 'virtual:browser/root-tokens.css'
import '@browser/styles/buttons.css'
import '@browser/styles/kbd.css'
import '@browser/styles/panels.css'
import '@browser/styles/transient.css'
import '@browser/components/PanelParts.css'
import '@browser/components/Segmented.css'
import '@browser/components/LineIcon.css'
import 'virtual:browser/agent.css'
import '@browser/styles/box-field.css'
import '@browser/styles/active-border.css'
import '@browser/styles/neutral-primary.css'
import '../ui/styles.css'
import '../ui/page.css'
import '../ui/thread.css'
import '../ui/cards.css'
import '../chat/composer.css'
import '../ui/r101.css'
import '../ui/r101-card.css'
import '../ui/r101-edges.css'
import '../ui/premium/design.css'
import { setIpcForTests } from '../ipc/client'
import { applyAppearance } from '../ui/tokens'
import { PlanSection } from '../features/account/PlanSection'
import { LowTasksLine, TaskGateCards, askSignIn } from '../features/account/TaskGateCards'
import { setGateSnapshot } from '../features/account/gate'
import { initialSnapshot, type AccountSnapshot } from '../features/account/model'
import { TaskStopLine } from '../run/TaskStopLine'
import { ResultFooter, RunBlock } from '../run/RunBlock'
import { ingestEvents, runsStore } from '../state/runs'
import type { RunEvent } from '@contracts'

const q = new URLSearchParams(location.search)
const dark = q.get('theme') === 'dark'
applyAppearance(dark)
const w = Number(q.get('w') ?? 368)
const state = q.get('state') ?? 'free3'
const part = q.get('part') ?? 'both'

const periodEnd = Date.UTC(2027, 0, 1)
const tasks = (limit: number, used: number) => ({ limit, used, running: 0, remaining: Math.max(0, limit - used), periodStart: Date.UTC(2026, 11, 1), periodEnd })
const base = initialSnapshot()
const signed = (plan: AccountSnapshot['account']['plan'], t: ReturnType<typeof tasks>): AccountSnapshot => ({
  ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan, status: plan === 'free' ? 'none' : 'active', periodEnd },
  billing: { subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable: ['plus', 'pro'] }, tasks: t, fetchedAt: 1,
})
// CREDITUI1: the same states counted in credits (cr_plenty, cr_held, cr_low, cr_none); ?explain=1 opens the explainer
const gc = (limit: number, used: number, held = 0) => ({ limit, used, held, left: Math.max(0, limit - used - held), factor: 20, periodStart: Date.UTC(2026, 11, 1), periodEnd, weights: { look: 1, change: 2, commit: 5, start: 3 } })
const credit = (plan: AccountSnapshot['account']['plan'], c: ReturnType<typeof gc>): AccountSnapshot => ({ ...signed(plan, tasks(Math.ceil(c.limit / 20), Math.floor(c.used / 20))), guardCredits: c })
const STATES: Record<string, AccountSnapshot> = {
  cr_plenty: credit('plus', gc(10000, 3200)),
  cr_held: credit('plus', gc(10000, 3000, 200)),
  cr_low: credit('plus', gc(10000, 9300)),
  cr_none: credit('plus', gc(10000, 10000)),
  cr_free: credit('free', gc(400, 120)),
  signedout: base,
  free20: signed('free', tasks(20, 0)),
  free3: signed('free', tasks(20, 17)),
  free0: signed('free', tasks(20, 20)),
  plus: signed('plus', tasks(500, 120)),
  pro: signed('pro', tasks(2000, 40)),
}
const snapshot = STATES[state] ?? STATES.free3!
setIpcForTests({
  available: true,
  invoke: (async (name: string) => (name === 'account.state' || name === 'account.refresh' ? snapshot : name === 'account.info' ? { configured: true, authProviders: ['google'], signInPending: false, captcha: false, legal: {}, offer: null, reporting: {} } : { ok: true })) as never,
})
setGateSnapshot(snapshot, true)
if (state === 'signedout') askSignIn('dev')
if (state === 'cr_none') ingestEvents([{ runId: 'r2', chatId: 'dev', seq: 1, at: Date.now(), type: 'run.state', state: 'running' }, { runId: 'r2', chatId: 'dev', seq: 2, at: Date.now() + 1, type: 'notice', level: 'warn', tpl: 'guard.ceiling' }] as RunEvent[])
if (q.get('explain') === '1') window.setTimeout(() => (document.querySelector('[data-testid="credits-explain-toggle"]') as HTMLElement | null)?.click(), 900)

const T = Date.now()
const ev = (seq: number, at: number, e: Record<string, unknown>) => ({ runId: 'r1', chatId: 'dev', seq, at, ...e }) as RunEvent
ingestEvents([ev(1, T, { type: 'run.state', state: 'running' }), ev(2, T + 1, { type: 'notice', level: 'warn', tpl: 'guard.away' }), ev(3, T + 70_000, { type: 'notice', level: 'info', tpl: 'guard.back' })])

// CREDITUI4: ?part=run shows a finished run's footer with a real-shaped receipt (credits on it)
const me = { profileId: 'profile-personal', label: 'A', name: 'Personal', color: '#7a2235', home: true }
const R0 = T - 4000
const evr = (seq: number, at: number, e: Record<string, unknown>) => ({ runId: 'r3', chatId: 'dev', seq, at, ...e }) as RunEvent
const runEvents = [
  evr(1, R0, { type: 'run.state', state: 'running' }),
  evr(2, R0 + 100, { type: 'tab.claimed', tabId: 'tab-1', profile: me, workerId: 'root', mode: 'owned' }),
  evr(3, R0 + 2000, { type: 'step', step: { workerId: 'root', tool: 'snapshot', kind: 'snapshot', tabId: 'tab-1', profile: me, actionClass: 'read', verdict: 'allow', decidedBy: 'rule', ruleIds: [], summary: 'Looked at the page', origin: 'http://example.test', path: '/', delivery: 'done', durationMs: 24 } }),
  evr(4, R0 + 2100, { type: 'tab.released', tabId: 'tab-1' }),
  evr(5, R0 + 2200, { type: 'run.state', state: 'done' }),
  evr(6, R0 + 2300, { type: 'receipt', receipt: { durationMs: 2300, steps: 1, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [me], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, secretsMasked: 0, guardReceipt: { decisions: 0, credits: { task: 8, left: 392, kinds: { look: 2, change: 0, commit: 0 } } } } }),
]
if (part === 'run') ingestEvents(runEvents)

createRoot(document.getElementById('root')!).render(
  <div className="app ap-app" data-theme={dark ? 'dark' : 'light'} data-surface="side" style={{ width: w, padding: 16, display: 'flex', flexDirection: 'column', gap: 14, background: 'var(--bg, var(--surface))', color: 'var(--text-1)' }}>
    {part === 'run' && <ResultFooter runId={runEvents[0]!.runId} answer="The Learn more link opens the Example Domains page." />}
    {part !== 'chat' && part !== 'run' && <PlanSection />}
    {part !== 'settings' && part !== 'run' && (
      <>
        <h4 className="ap-sub" style={{ margin: 0 }}>In the chat ({state})</h4>
        <div className="ap-thread" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}><TaskStopLine run={runsStore.get().runs.r1!} />{runsStore.get().runs.r2 && <TaskStopLine run={runsStore.get().runs.r2} />}</div>
        <footer className="ap-dock" style={{ padding: 0 }}>
          <TaskGateCards chatId="dev" busy={false} />
          <div className="ap-composer__box" style={{ minHeight: 48, padding: 12, color: 'var(--text-3)' }}>Ask Acira…</div>
          <LowTasksLine />
        </footer>
      </>
    )}
  </div>,
)
