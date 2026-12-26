// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only harness (`npm run dev` -> /dsnb1.html?scene=running&theme=dark&w=380&h=640): the panel's REAL thread (Messages, RunBlock, WorkLog, SubagentsBlock, SubagentSheet) in a real browser engine with one scripted
// scene per page load, to judge the DSNB1 design pass (checklist nodes, live line, Subagents block, helper view, Paused versus Stopped) with real layout. Synthetic events only; never part of the production build.
import type { UIMessage } from 'ai'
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

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as IpcClient)
setRegistryForTests(buildRegistry({ quarantine: { feature: quarantine } }))
appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', providersLoaded: true, settingsLoaded: true, chats: [{ id: 'c1', title: 'Three shops' } as never] }))

// DSNB13 flicker harness (dev only): the rhythm of a REAL task on live61 (three helpers, 732 px chat, the flick-probe log): a helper step every ~0.5-1 s, and a page check (quarantine.opened, decided
// 10 ms later) before about every other step. Open /dsnb13.html?w=320&h=760, paste the flick probe, then call window.__start(); the run lasts 20 s. Synthetic events only; never part of the product.
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
let seq = 0
const T = Date.now()
const ev = (e: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq: ++seq, at: Date.now(), ...e }) as RunEvent
const state = (s: string): RunEvent => ev({ type: 'run.state', state: s })
const progress = (items: Array<[string, string]>): RunEvent => ev({ type: 'progress', items: items.map(([text, status]) => ({ text, status })) })
const worker = (no: number, st: string): RunEvent => ev({ type: 'worker.state', workerId: `w${no}`, label: `Helper ${no}`, profile: HOME, state: st, goal: `Price at shop ${no}`, site: `shop${no}.example`, startedAt: T })
const wstep = (no: number, summary: string, kind = 'navigate'): RunEvent => ev({ type: 'step', step: { workerId: `w${no}`, tool: kind, kind, profile: HOME, summary, delivery: 'done', origin: `https://shop${no}.example` } })
const lead = (summary: string, kind = 'navigate'): RunEvent => ev({ type: 'step', step: { workerId: 'root', tool: kind, kind, profile: HOME, summary, delivery: 'done', origin: 'https://shop.example' } })
const opened = (caseId: string): RunEvent => ev({ type: 'quarantine.opened', caseId, workerId: 'root', profile: HOME, triggers: ['unknown_action'], stage: 'evidence' })
const decided = (caseId: string): RunEvent => ev({ type: 'quarantine.decided', summary: { caseId, workerId: 'root', profile: HOME, triggers: ['unknown_action'], decision: { outcome: 'allow', ruleIds: ['A3'], tpl: 'x', caseId }, decidedBy: 'engine', latencyMs: 9, routine: true } })
const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'compare the price of the same bag at three shops with three helpers' }] } as UIMessage

// scene=start: the plan card is open (awaiting_rules); __start() answers it (Run) the way the core does: the card event as applied, then the run state, 16 ms apart (gap=0: in one call)
const scene = q.get('scene') ?? 'rhythm'
const gap = Number(q.get('gap') ?? 16)
const ROW = (id: string, actionClass: string, decision: string, extra: Record<string, unknown> = {}) => ({ rule: { id, revision: 1, layer: 'default', scope: 'general', actionClass, decision, locked: false, source: 'acira_default', createdAt: 0 }, provenance: 'acira_default', suggested: false, ...extra })
const PLAN = { cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://amazon.com', 'https://bestbuy.com', 'https://target.com'], profiles: [], hiddenDefaults: 4, state: 'draft', raisedBy: 'engine', rows: [
  ROW('w', 'nav_new_origin', 'ask', { role: 'where', what: 'other_sites', source: 'default', label: 'Open a new website' }),
  ROW('nav', 'nav_new_origin', 'allow', { source: 'default', label: 'Open a new website' }),
  ROW('buy', 'purchase', 'block', { role: 'risk', source: 'not_asked', label: 'Pay or buy' }),
  ROW('dl', 'file_download', 'ask', { source: 'default', label: 'Download a file' }),
  ROW('fill', 'form_submit', 'ask', { source: 'default', label: 'Send a form' }),
] } as never
const PLAN2 = { ...(PLAN as object), cardId: 'k2', sites: ['https://amazon.com', 'https://bestbuy.com', 'https://target.com', 'https://walmart.com'], rows: [...(PLAN as { rows: unknown[] }).rows, ROW('x', 'account_change', 'block', { source: 'not_asked', label: 'Change an account' })] } as never
if (scene === 'start' || scene === 'swap') ingestEvents([state('awaiting_rules'), ev({ type: 'card', card: PLAN })])
let started = false
let n = 0
function stepAt(i: number): void {
  const no = (i % 3) + 1
  const kinds = ['navigate', 'read', 'click', 'read', 'snapshot']
  const kind = kinds[i % kinds.length]!
  ingestEvents([wstep(no, `${kind} on shop${no}.example page ${i}`, kind)])
  // slow=1: every third check takes 1.2 s (a genuinely long check: its pill is drawn, then it is decided); every other check is over in 10 ms as in the log
  if (i % 2 === 0) { const id = `case-${++n}`; ingestEvents([opened(id)]); setTimeout(() => ingestEvents([decided(id)]), q.get('slow') === '1' && n % 3 === 0 ? 1200 : 10) }
}
;(window as unknown as { __start: () => void }).__start = () => {
  if (started) return
  started = true
  if (scene === 'swap') {
    // the real log (live61, 24.1 s): the model's own check of the sites raised a second draft card (new id, taller); 0.58 s later the person pressed Run (the card applied, the run works)
    const go = [state('running'), progress([['Check the three shops', 'in_progress'], ['Compare the prices', 'pending'], ['Report', 'pending']]), worker(1, 'running'), worker(2, 'running'), worker(3, 'running'), lead('Opened shop.example')]
    ingestEvents([ev({ type: 'card', card: PLAN2 })])
    setTimeout(() => { ingestEvents([ev({ type: 'card', card: { ...(PLAN2 as object), state: 'applied', revision: 2 } })]); setTimeout(() => ingestEvents(go), gap) }, 580)
    return
  }
  if (scene === 'start') {
    const go = [state('running'), progress([['Check the three shops', 'in_progress'], ['Compare the prices', 'pending'], ['Report', 'pending']]), worker(1, 'running'), worker(2, 'running'), worker(3, 'running'), lead('Opened shop.example')]
    ingestEvents([ev({ type: 'card', card: { ...(PLAN as object), state: 'applied', revision: 2 } })])
    if (gap > 0) setTimeout(() => ingestEvents(go), gap); else ingestEvents(go)
    return
  }
  ingestEvents([state('running'), progress([['Check the three shops', 'in_progress'], ['Compare the prices', 'pending'], ['Report', 'pending']]), worker(1, 'running'), worker(2, 'running'), worker(3, 'running'), lead('Opened shop.example')])
  let i = 0
  const tick = (): void => { stepAt(i++); if (i < 36) setTimeout(tick, 380 + ((i * 137) % 520)) }
  setTimeout(tick, 600)
}

function Harness() {
  return (
    <div className="ap-app" data-surface="side" style={{ width: Number(q.get('w') ?? 380), height: Number(q.get('h') ?? 640), display: 'flex', flexDirection: 'column', position: 'relative', overflow: 'hidden' }}>
      <main className="ap-main" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div className="ap-chat" data-chat-id="c1"><div className="ap-chat__body"><Messages chatId="c1" messages={[user]} streaming={false} pending={false} starting={false} onRunAgain={() => undefined} /></div></div>
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Harness />)
document.body.style.margin = '0'
