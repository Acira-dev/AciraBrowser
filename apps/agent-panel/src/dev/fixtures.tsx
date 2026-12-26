// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only design fixtures (`npm run dev` -> /fixtures.html?card=vault|consent|lease&theme=dark&w=330): the decision cards that
// need a world the mock browser cannot build quickly (a second profile, a vault fill that asks), drawn with the panel's real
// components and CSS so the design review can see them. Never part of the production build (vite input is index.html).
import type { ApprovalRequest, GrantRequest, ProfileRef } from '@contracts'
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
import '../ui/styles.css'
import '../features/accounts/accounts.css'
import '../features/agents/agents.css'
import { ApprovalCard } from '../approvals/ApprovalCard'
import { ConsentCard } from '../features/accounts/ConsentCard'
import { LeaseCard } from '../features/agents/LeaseCard'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { applyAppearance } from '../ui/tokens'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })

const home: ProfileRef = { profileId: 'p-a', label: 'A', name: 'Personal', home: true, emailMasked: 'tes...@gmail.com', color: '#7a2333' } as ProfileRef
const work: ProfileRef = { profileId: 'p-b', label: 'B', name: 'Work', home: false, emailMasked: 'ran...@gmail.com', color: '#2f5aa8' } as ProfileRef
const vault: ApprovalRequest = {
  id: 'a-v', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: home, actionClass: 'credential_fill', tpl: 'approval.credential_fill',
  values: { label: 'f•••@example.com' }, origin: 'https://login-fx.test', ruleIds: ['floor.credential_fill'], whyTpl: 'why.default.credential_fill', digest: 'd', choices: ['allow_once', 'deny'],
  notInRequest: false, expiresAt: Date.now() + 9 * 60_000,
} as unknown as ApprovalRequest
const grant: GrantRequest = { requestId: 'grq-1', runId: 'r1', target: work, sites: ['https://mail.example.com'], ops: ['read'], flows: [], inUserRequest: true, source: 'agent' } as unknown as GrantRequest
const lease = { client: 'Claude Desktop', pairingId: 'pair-1', origins: ['https://shop.example'], wantsActions: true, pending: true }

const which = q.get('card') ?? 'vault'
const w = Number(q.get('w') ?? 480)
document.body.style.margin = '0'
createRoot(document.getElementById('root')!).render(
  <div className="ap-app" style={{ width: w, height: '100vh' }}>
    <main className="ap-main"><div className="ap-messages">
      {which === 'vault' && <ApprovalCard approval={vault} autoFocus={false} />}
      {which === 'consent' && <ConsentCard request={grant} home={home} homeEmail="test123@gmail.com" targetEmail="randomdude@gmail.com" provider={{ kind: 'anthropic', model: 'Claude Sonnet' }} />}
      {which === 'lease' && <LeaseCard {...lease} />}
    </div></main>
  </div>,
)
