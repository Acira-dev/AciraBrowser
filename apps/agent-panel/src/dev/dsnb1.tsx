// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only harness (`npm run dev` -> /dsnb1.html?scene=running&theme=dark&w=380&h=640): the panel's REAL thread (Messages, RunBlock, WorkLog, SubagentsBlock, SubagentSheet) in a real browser engine with one scripted
// scene per page load, to judge the DSNB1 design pass (checklist nodes, live line, Subagents block, helper view, Paused versus Stopped) with real layout. Synthetic events only; never part of the production build.
import type { UIMessage } from 'ai'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { ProfileRef, RunEvent } from '@contracts'
import './allCss'
import { Messages } from '../chat/Messages'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { feature as quarantine } from '../features/quarantine'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents } from '../state/runs'
import { applyAppearance } from '../ui/tokens'
import { SubagentSheet } from '../run/SubagentView'
import { initialSnapshot } from '../features/account/model'
import { setGateSnapshot } from '../features/account/gate'

const q = new URLSearchParams(location.search)
const scene = q.get('scene') ?? 'running'
applyAppearance(q.get('theme') === 'dark')
if (q.get('reduced') === '1') document.documentElement.setAttribute('data-reduced-motion', 'true')
setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
setRegistryForTests(buildRegistry({ quarantine: { feature: quarantine } }))
appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', providersLoaded: true, settingsLoaded: true, chats: [{ id: 'c1', title: 'Steak shopping' } as never] }))

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const T = Date.now()
let seq = 0
const base = (at = T - 30_000 + seq * 1000) => ({ runId: 'r1', chatId: 'c1', seq: ++seq, at })
const ev = (e: Record<string, unknown>): RunEvent => ({ ...base(), ...e }) as RunEvent
const state = (s: string, reason?: string): RunEvent => ev({ type: 'run.state', state: s, ...(reason ? { reason } : {}) })
const step = (summary: string, over: Record<string, unknown> = {}): RunEvent => ev({ type: 'step', step: { workerId: 'root', tool: 'act', kind: 'click', profile: HOME, summary, delivery: 'done', origin: 'https://shop.example', ...over } })
const progress = (items: Array<[string, string]>): RunEvent => ev({ type: 'progress', items: items.map(([text, status]) => ({ text, status })) })
const worker = (no: number, st: string, extra: Record<string, unknown> = {}): RunEvent => ev({ type: 'worker.state', workerId: `w${no}`, label: `Helper ${no}`, profile: HOME, state: st, goal: `Task of helper ${no}`, site: `shop${no}.example`, startedAt: T - 20_000, ...extra })
const wstep = (no: number, summary: string, kind = 'navigate'): RunEvent => ev({ type: 'step', step: { workerId: `w${no}`, tool: kind, kind, profile: HOME, summary, delivery: 'done', origin: `https://shop${no}.example` } })
const receipt = (steps: number): RunEvent => ev({ type: 'receipt', receipt: { durationMs: 164_000, steps, approvals: 1, blocked: 0, autoCleared: 0, asked: 1, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 } })
const LIST: Array<[string, string]> = [['Open the shop', 'done'], ['Find the steak and the sides', 'in_progress'], ['Add them to the cart', 'pending']]
const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'go to a shop and get me everything I need for a good steak, add it all to the cart' }] } as UIMessage

const decided = (caseId: string, source?: string): RunEvent => ev({ type: 'quarantine.decided', summary: { caseId, workerId: 'w0', profile: HOME, triggers: ['new_origin_egress'], decision: { outcome: 'block', ruleIds: ['A3'], tpl: 'x', caseId }, decidedBy: 'engine', latencyMs: 900, ...(source ? { source } : {}) } })
const events: Record<string, RunEvent[]> = {
  followup: [state('running'), progress([['Open the shop', 'done'], ['Find the steak', 'done']]), step('Browsed shop.example', { kind: 'navigate' }), state('done'), receipt(12)],
  quar: [state('running'), progress(LIST), step('Browsed shop.example', { kind: 'navigate' }), decided('k1', 'page'), decided('k2', 'effect'), step('Searched for ribeye', { kind: 'type' }), state('awaiting_approval')],
  running: [state('running'), progress(LIST), step('Browsed shop.example', { kind: 'navigate' }), step('Searched for ribeye', { kind: 'type' })],
  runningLong: [state('running'), progress([['Open the shop', 'done'], ['Pick the steak', 'done'], ['Pick the herbs and butter', 'done'], ['Pick the oil and salt', 'in_progress'], ['Pick the sides, a long item that has to be cut with an ellipsis because it is very long', 'pending'], ['Add them to the cart', 'pending'], ['Check the total', 'pending']]), step('Browsed shop.example', { kind: 'navigate' })],
  waiting: [state('running'), progress(LIST), step('Browsed shop.example', { kind: 'navigate' }), state('awaiting_approval')],
  subs: [state('running'), progress(LIST), worker(1, 'running', { startedAt: T - 20_000 }), worker(2, 'done', { startedAt: T - 20_000, endedAt: T - 5_000, resultLine: 'Found the ribeye at 12.40' }), worker(3, 'idle'), wstep(1, 'Opened walmart.com'), wstep(1, 'Read the page', 'read'), wstep(2, 'Opened shop2.example'), wstep(2, 'Clicked ‘Ribeye’', 'click'), wstep(2, 'Read the page', 'read'), step('Opened three tabs', { kind: 'navigate' })],
  subsEnded: [state('running'), progress([['Open the shop', 'done'], ['Find the steak', 'done']]), worker(1, 'done', { endedAt: T - 8_000, resultLine: 'Ribeye, two thick cuts' }), worker(2, 'stopped', { endedAt: T - 9_000 }), worker(3, 'error', { endedAt: T - 7_000 }), state('done')],
  helper: [state('running'), progress(LIST), worker(1, 'running', { startedAt: T - 20_000 }), wstep(1, 'Opened shop1.example'), ev({ type: 'worker.say', workerId: 'w1', text: 'I will look for a thick ribeye first.' }), wstep(1, 'Read the page', 'read'), wstep(1, 'Clicked ‘Ribeye’', 'click')],
  paused: [state('running'), progress([['Open the shop', 'done'], ['Find the steak and the sides', 'in_progress'], ['Add them to the cart', 'pending']]), step('Browsed shop.example', { kind: 'navigate' }), step('Searched for ribeye', { kind: 'type' }), state('stopping', 'guard_ceiling'), state('stopped'), receipt(44)],
  pausedCredits: [state('running'), progress(LIST), step('Browsed shop.example', { kind: 'navigate' }), state('stopping', 'guard_credits_out'), state('stopped'), receipt(44)],
  pausedAcira: [state('running'), progress(LIST), step('Browsed shop.example', { kind: 'navigate' }), state('stopping', 'network_restart'), state('stopped'), receipt(12)],
  stopped: [state('running'), progress(LIST), step('Browsed shop.example', { kind: 'navigate' }), step('Searched for ribeye', { kind: 'type' }), state('stopping', 'user'), state('stopped'), receipt(44)],
}
const credits = q.get('credits')
if (credits === 'out') {
  const b = initialSnapshot()
  setGateSnapshot({ ...b, account: { ...b.account, signedIn: true, userId: 'u1', plan: 'free', status: 'active' }, guardCredits: { limit: 400, used: 400, held: 0, left: 0, factor: 20, periodStart: Date.UTC(2026, 11, 1), periodEnd: Date.UTC(2027, 0, 1) }, fetchedAt: 1, reachable: true }, true)
}
ingestEvents(events[scene] ?? events.running!)

const LONG = 'I found three ribeye cuts and picked the thickest one. It is in your cart with the herb butter and a bag of salt. '
const OLD: UIMessage[] = [user, { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: LONG.repeat(4) + 'The total is 42.10.' }], metadata: { runId: 'r1' } } as UIMessage]
const NEXT: UIMessage = { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'also check walmart prices for the same stuff' }] } as UIMessage

function Harness() {
  // DSNB2: a follow-up in a chat with history: the second message is sent 300 ms after the first paint (the thread anchors it, with the end of the previous answer peeking above it)
  const [sent, setSent] = useState(scene !== 'followup')
  useEffect(() => { if (scene === 'followup') { const t = setTimeout(() => setSent(true), 300); return () => clearTimeout(t) } }, [])
  const messages = scene === 'followup' ? (sent ? [...OLD, NEXT] : OLD) : [user]
  return (
    <div className="ap-app" data-surface="side" style={{ width: Number(q.get('w') ?? 380), height: Number(q.get('h') ?? 640), display: 'flex', flexDirection: 'column', position: 'relative', overflow: 'hidden' }}>
      <main className="ap-main" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div className="ap-chat" data-chat-id="c1"><div className="ap-chat__body"><Messages chatId="c1" messages={messages} streaming={false} pending={scene === 'followup' && sent} starting={scene === 'followup' && sent} onRunAgain={() => undefined} /></div></div>
      </main>
      {scene === 'helper' && q.get('open') === '1' ? <SubagentSheet /> : null}
    </div>
  )
}
if (scene === 'helper' && q.get('open') === '1') appStore.set(s => ({ ...s, viewHelper: { runId: 'r1', workerId: 'w1', chatId: 'c1' } }))
createRoot(document.getElementById('root')!).render(<Harness />)
if (q.get('fold') === '1') setTimeout(() => { for (const t of document.querySelectorAll<HTMLElement>(q.get('which') === 'protect' ? '.ap-protect__toggle' : '.ap-log__toggle:not(.ap-protect__toggle)')) t.click() }, 400)
document.body.style.margin = '0'
