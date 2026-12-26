// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only harness (`npm run dev` -> /log1.html?theme=dark&w=380&h=640): the panel's REAL thread (Messages, RunBlock, WorkLog, the quarantine rows) in a real browser engine with a scripted run,
// to judge the calm running view and the scroll after a send with real layout (jsdom has none). Buttons drive it: send a message, let the run grow, end it. Never part of the production build.
import type { UIMessage } from 'ai'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { ProfileRef, QuarantineCaseSummary, RunEvent, Trigger } from '@contracts'
import './allCss'
import { Messages } from '../chat/Messages'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { feature as quarantine } from '../features/quarantine'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents } from '../state/runs'
import { applyAppearance } from '../ui/tokens'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
setRegistryForTests(buildRegistry({ quarantine: { feature: quarantine } }))
appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', providersLoaded: true, settingsLoaded: true }))

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
let seq = 0
const base = (runId: string) => ({ runId, chatId: 'c1', seq: ++seq, at: Date.now() })
const state = (runId: string, s: string): RunEvent => ({ ...base(runId), type: 'run.state', state: s } as RunEvent)
const step = (runId: string, summary: string, over: Record<string, unknown> = {}): RunEvent => ({ ...base(runId), type: 'step', step: { workerId: 'w0', tool: 'act', kind: 'click', profile: HOME, summary, delivery: 'done', origin: 'https://shop.example', ...over } } as RunEvent)
const progress = (runId: string, items: Array<[string, string]>): RunEvent => ({ ...base(runId), type: 'progress', items: items.map(([text, status]) => ({ text, status })) } as RunEvent)
const decided = (runId: string, caseId: string, outcome: 'allow' | 'block', extra: Record<string, unknown> = {}): RunEvent => ({
  ...base(runId), type: 'quarantine.decided',
  summary: { caseId, workerId: 'w0', profile: HOME, triggers: ['new_origin_egress'] as Trigger[], decision: { outcome, ruleIds: ['A3'], tpl: 'x', caseId }, decidedBy: 'engine', latencyMs: 900, ...extra } as unknown as QuarantineCaseSummary,
} as RunEvent)

const msg = (id: string, role: 'user' | 'assistant', text: string, runId?: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }], ...(runId ? { metadata: { runId } } : {}) }) as UIMessage

// an earlier, finished run with a long answer: the thread is taller than the pane
ingestEvents([state('r0', 'running'), step('r0', 'Browsed shop.example', { kind: 'navigate', tool: 'navigate' }), state('r0', 'done')])
const earlier: UIMessage[] = [msg('u0', 'user', 'Find the cheapest coffee grinder.'), msg('a0', 'assistant', Array.from({ length: 14 }, (_, i) => `Option ${i + 1}: a grinder with a price, a rating and a note on how it feels to use.`).join('\n\n'), 'r0')]

function Harness() {
  const [messages, setMessages] = useState<UIMessage[]>(earlier)
  const [pending, setPending] = useState(false)
  const run = (...events: RunEvent[]) => { ingestEvents(events); setMessages(m => [...m]) }
  return (
    <div className="ap-app" style={{ width: Number(q.get('w') ?? 380), height: Number(q.get('h') ?? 640), display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', gap: 4, padding: 4, flexWrap: 'wrap', fontSize: 11 }}>
        <button onClick={() => { setMessages(m => [...m, msg('u' + Date.now(), 'user', 'go to a shop and get me everything I need for a good steak, add it all to the cart')]); setPending(true) }}>send</button>
        <button onClick={() => { setPending(false); run(state('r1', 'planning')) }}>start</button>
        <button onClick={() => run(state('r1', 'running'), progress('r1', [['Open the shop', 'done'], ['Find the steak and sides', 'in_progress'], ['Add them to the cart', 'pending']]), step('r1', 'Browsed shop.example', { kind: 'navigate', tool: 'navigate' }), step('r1', 'Updated the progress list', { kind: 'meta', tool: 'set_progress' }), step('r1', 'Proposed rules for this task', { kind: 'meta', tool: 'propose_task_rules' }), decided('r1', 'k1', 'allow'), decided('r1', 'k2', 'block', { routine: true }), decided('r1', 'k3', 'block', { source: 'effect' }))}>work</button>
        <button onClick={() => run(...Array.from({ length: 12 }, (_, i) => step('r1', `Clicked the item number ${i + 1}`)))}>grow</button>
        <button onClick={() => run(state('r1', 'stopped'))}>stop</button>
        <button onClick={() => run(state('r1', 'done'))}>done</button>
      </div>
      <main className="ap-main" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div className="ap-chat" data-chat-id="c1"><div className="ap-chat__body"><Messages chatId="c1" messages={messages} streaming={false} pending={pending} onRunAgain={() => undefined} /></div></div>
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Harness />)
document.body.style.margin = '0'
