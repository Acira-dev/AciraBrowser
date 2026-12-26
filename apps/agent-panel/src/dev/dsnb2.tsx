// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only harness (`/dsnb2.html?scene=site&theme=dark&w=380&h=640`): the approval cards (site question, "change this rule", a helper's ask, a plain approval, the plan card) in the panel's real dock, with the real
// styles, to judge their surface, spacing, hairlines, frost and button order in a real engine. Synthetic events only; never part of the production build.
import { createRoot } from 'react-dom/client'
import type { ApprovalRequest, CardRow, PermissionCard as Card, ProfileRef, Rule, RunEvent } from '@contracts'
import './allCss'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents } from '../state/runs'
import { applyAppearance } from '../ui/tokens'
import { installStackRows } from '../ui/stackRows'
import { PendingApproval } from '../approvals/PendingApproval'
import { PermissionCard } from '../permissions/PermissionCard'

const q = new URLSearchParams(location.search)
const scene = q.get('scene') ?? 'site'
applyAppearance(q.get('theme') === 'dark')
if (q.get('reduced') === '1') document.documentElement.setAttribute('data-reduced-motion', 'true')
setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
setRegistryForTests(buildRegistry({}))
appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', providersLoaded: true, settingsLoaded: true }))

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const T = Date.now()
let seq = 0
const base = () => ({ runId: 'r1', chatId: 'c1', seq: ++seq, at: T - 20_000 + seq * 1000 })
const ev = (e: Record<string, unknown>): RunEvent => ({ ...base(), ...e }) as RunEvent
const ask = (over: Partial<ApprovalRequest> & Record<string, unknown>): ApprovalRequest => ({ id: 'a1', runId: 'r1', workerId: 'root', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'unknown', tpl: 'approval.plan_sites', origin: '', values: { count: 1, sites: 'amazon.com' }, whyTpl: 'approval.why.plan_sites', digest: 'd', choices: ['allow_once', 'allow_task', 'deny'], notInRequest: false, ...over }) as unknown as ApprovalRequest

const scenes: Record<string, ApprovalRequest> = {
  site: ask({}),
  siteHelper: ask({ workerId: 'w2' }),
  rule: ask({ tpl: 'approval.rule_change', whyTpl: 'approval.why.rule_change', values: { count: 2, sites: 'other-shop.test,irs.gov|government', rule: 'block' } }),
  held: ask({ actionClass: 'purchase', tpl: 'approval.click', values: { name: 'Place order', label: 'Place order' }, whyTpl: 'approval.why.default', origin: 'https://shop.example', choices: ['allow_once', 'deny'] }),
  plain: ask({ actionClass: 'purchase', tpl: 'approval.click', values: { name: 'Place order', label: 'Place order' }, whyTpl: 'approval.why.default', origin: 'https://shop.example', choices: ['allow_once', 'deny'] }),
}
const rule = (over: Partial<Rule>): Rule => ({ id: 'r', revision: 1, layer: 'task', scope: 'general', actionClass: 'read', decision: 'allow', locked: false, source: 'acira_default', createdAt: 0, ...over })
const row = (over: Partial<Rule>, extra: Partial<CardRow> = {}): CardRow => ({ rule: rule(over), provenance: 'acira_default', suggested: false, ...extra })
const plan: Card = {
  cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://walmart.com', 'https://amazon.com'], profiles: [], hiddenDefaults: 2, state: 'draft',
  rows: [row({ id: 'r1', actionClass: 'input_text', decision: 'allow' }, { provenance: 'your_default' }), row({ id: 'r2', actionClass: 'purchase', decision: 'ask', locked: true }, { lockedReason: 'Asked every time.' }), row({ id: 'r3', actionClass: 'credential_entry', decision: 'block', locked: true, layer: 'floor' }, { lockedReason: 'Always on.' })],
}

const events: RunEvent[] = [ev({ type: 'run.state', state: 'running' })]
if (scene === 'siteHelper') events.push(ev({ type: 'worker.state', workerId: 'w2', label: 'Helper 2', profile: HOME, state: 'running', goal: 'Check the walmart prices', site: 'walmart.com', startedAt: T - 15_000 }))
const approval = scenes[scene]
if (approval) events.push(ev({ type: 'approval.requested', approval }))
if (scene === 'held') events.push(ev({ type: 'run.state', state: 'user_control' }))
installStackRows() // main.tsx installs this in the real panel: a row whose buttons would wrap stacks full width
ingestEvents(events)

function Harness() {
  const user = <div className="ap-bubble ap-bubble--user" style={{ marginInlineStart: 'auto', maxWidth: '80%', padding: '8px 12px' }}>also check walmart prices for the same stuff</div>
  return (
    <div className="ap-app" data-surface="side" style={{ width: Number(q.get('w') ?? 380), height: Number(q.get('h') ?? 640), display: 'flex', flexDirection: 'column', position: 'relative', overflow: 'hidden' }}>
      <div className="ap-chat" data-chat-id="c1" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div className="ap-chat__body" style={{ flex: 1, minHeight: 0, padding: '56px 16px 0' }}>{user}</div>
        <footer className="ap-dock">
          {scene === 'plan'
            ? <div className="ap-slot"><PermissionCard card={plan} chatId="c1" task="also check walmart prices for the same stuff" interactive /></div>
            : <div className="ap-slot ap-ask" data-waiting="" data-testid="approval-slot"><PendingApproval chatId="c1" /></div>}
        </footer>
      </div>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Harness />)
document.body.style.margin = '0'
