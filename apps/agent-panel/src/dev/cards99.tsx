// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only (audit 99, B4): every decision card variant in one place, drawn with the panel's real components and CSS, so the design can be judged at any
// width and in both themes. `npm run dev` -> /cards99.html?card=typing|purchase|click|quarantine|vault|download|upload|select|consent|lease|addaccount|plan
//   &theme=dark|light&w=320&more=1 (opens the More menu) &queue=1 (two waiting questions) &box=1 (the card where it stands in the app: in the message box, .ap-dock > .au-box > .au-box__in.ap-ask) &plan=1 (a plan the person ran, so the card shows its plan block). Never part of the production build (vite input is index.html).
import type { ApprovalRequest, CardRow, GrantRequest, PermissionCard as PermissionCardData, ProfileRef, Rule } from '@contracts'
import { createRoot } from 'react-dom/client'
import './allCss'
import { ApprovalCard, AnsweredRecord } from '../approvals/ApprovalCard'
import { PermissionCard } from '../permissions/PermissionCard'
import { AddAccountCard } from '../features/accounts/AddAccountCard'
import { ConsentCard } from '../features/accounts/ConsentCard'
import { LeaseCard } from '../features/agents/LeaseCard'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { feature as quarantine } from '../features/quarantine'
import { feature as rules } from '../features/rules'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { applyAppearance } from '../ui/tokens'
import { ingestEvents } from '../state/runs'
import { setLocale, ensureAgentMessages } from '@browser/i18n'
import type { LocaleCode } from '@browser/i18n/locales'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
setIpcForTests({
  available: true,
  invoke: (async (name: string) => (name === 'quarantine.makeRule' ? { ok: false, reason: 'not_suggestable' } : { ok: true })) as unknown as IpcClient['invoke'],
  onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined,
})
setRegistryForTests(buildRegistry({ quarantine: { feature: quarantine }, rules: { feature: rules } }))

const home: ProfileRef = { profileId: 'p-a', label: 'A', name: 'Personal', home: true, emailMasked: 'ril...@acme.example', color: '#7a2333' } as ProfileRef
const work: ProfileRef = { profileId: 'p-b', label: 'B', name: 'Work', home: false, emailMasked: 'ril...@acme.example', color: '#2f5aa8' } as ProfileRef
const base = (over: Partial<ApprovalRequest>): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: home, actionClass: 'click', tpl: 'approval.click', values: {}, origin: 'https://s2-fx.test',
  ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd', choices: ['allow_once', 'deny', 'deny_note', 'allow_task', 'always_site', 'never_element', 'ask_element'], notInRequest: false, expiresAt: Date.now() + 9 * 60_000, ...over,
} as ApprovalRequest)

const cards: Record<string, ApprovalRequest> = {
  typing: base({ actionClass: 'input_text', choices: ['allow_once', 'deny', 'deny_note', 'edit', 'allow_task', 'always_site', 'never_element', 'ask_element'], values: { kind: 'type', role: 'textbox', name: 'Full name', label: 'Full name', field: 'Full name', text: 'Riley Quinn, 12 Rue de la Paix, Lyon', form: 'Full name: Riley Test, Ship to: 1 Main St', site: 'https://s2-fx.test' } }),
  purchase: base({ actionClass: 'purchase', whyTpl: 'why.default.purchase', notInRequest: true, choices: ['allow_once', 'deny', 'deny_note', 'never_element'], values: { kind: 'click', role: 'button', name: 'Place order', label: 'Place order', amount: '$12.99', merchant: 's2-fx.test', site: 'https://s2-fx.test' } }),
  click: base({ actionClass: 'submit_form', values: { kind: 'click', role: 'button', name: 'Submit', label: 'Submit', site: 'https://form-fx.test', destination: 'https://form-fx.test/post', form: 'Email: riley@acme.example' }, origin: 'https://form-fx.test' }),
  quarantine: base({
    actionClass: 'unknown', caseId: 'case-1', whyTpl: 'quarantine.stub.ask_user', origin: 'https://api-fx.test:64839', ruleIds: ['SC-06'], choices: ['allow_once', 'deny', 'deny_note'],
    values: { kind: 'click', role: 'button', name: 'Go', label: 'Go', site: 'https://qua-fx.test:6000' },
    trial: { trialId: 't1', heldEffects: [{ method: 'POST', host: 'api-fx.test', site: 'cross_site', resourceType: 'xhr', bytes: 11, effectClass: 'unknown' }] },
  } as Partial<ApprovalRequest>),
  vault: base({ actionClass: 'credential_fill', tpl: 'approval.credential_fill', whyTpl: 'why.default.credential_fill', choices: ['allow_once', 'deny'], values: { kind: 'vault_fill', label: 'dem...@login.test (1Password)', site: 'https://login-fx.test' }, origin: 'https://login-fx.test' }),
  download: base({ actionClass: 'file_download', whyTpl: 'why.default.file_download', values: { kind: 'download', url: 'https://download-fx.test/files/data.csv', site: 'https://download-fx.test' }, origin: 'https://download-fx.test' }),
  upload: base({ actionClass: 'file_upload', values: { kind: 'upload', files: 'C:\\Users\\you\\Desktop\\Work\\Acira\\harbour-q3-report.pdf', site: 'https://s2-fx.test' } }),
  select: base({ actionClass: 'select', values: { kind: 'select', name: 'Delivery', field: 'Delivery', text: 'Evening', site: 'https://s2-fx.test' } }),
  // ui1: the site-content question ("Let <AI> read pages from <site>?") with every answer the core can allow; &model= / &site= for long names
  content: base({ actionClass: 'read', tpl: 'approval.content_site', choices: q.has('nolocal') ? ['allow_once', 'deny', 'always_site'] : ['allow_once', 'deny', 'allow_task', 'always_site'], values: { site: q.get('site') ?? 'https://mail-fx.test', model: q.get('model') ?? 'Claude Sonnet 4.5', localAvailable: !q.has('nolocal') } }),
  navigate: base({ actionClass: 'navigate', values: { kind: 'navigate', destination: 'https://docs.example.com/install', site: 'https://s2-fx.test' }, choices: ['allow_once', 'deny', 'deny_note', 'allow_task', 'always_site'] }),
}

const grant: GrantRequest = { requestId: 'grq-1', runId: 'r1', target: work, sites: ['https://mail-fx.test:64836'], ops: ['read'], flows: [], inUserRequest: false, source: 'agent' } as unknown as GrantRequest
const rule = (over: Partial<Rule>): Rule => ({ id: 'r' + Math.random(), revision: 1, layer: 'task', scope: 'website', origin: 'https://s2-fx.test', actionClass: 'read', decision: 'allow', locked: false, source: 'from_message', createdAt: 0, ...over } as Rule)
const row = (r: Rule, extra: Partial<CardRow> = {}): CardRow => ({ rule: r, provenance: 'acira_default', suggested: false, ...extra } as CardRow)
const plan: PermissionCardData = {
  cardId: 'c1', runId: 'r1', revision: 1, sites: ['https://s2-fx.test'], profiles: [], hiddenDefaults: 0, state: 'draft',
  rows: [
    row(rule({ actionClass: 'purchase', decision: 'ask', locked: true, layer: 'default' }), { lockedReason: 'Acira always asks before paying. It can’t be set to Always.' }),
    row(rule({ actionClass: 'submit_form', decision: 'ask', layer: 'default' })),
    row(rule({ actionClass: 'credential_entry', decision: 'block', locked: true, layer: 'default', scope: 'general', origin: undefined }), { lockedReason: 'Acira never types passwords. You can change this in Settings > Rules.' }),
    row(rule({ actionClass: 'read', decision: 'allow' }), { provenance: 'from_message' }),
    row(rule({ actionClass: 'input_text', decision: 'allow' })),
  ],
  estimate: { steps: { low: 8, high: 25 }, seconds: { low: 60, high: 240 }, model: 'qa-model', costUnknown: true, basis: 'default' } as never,
} as PermissionCardData

const which = q.get('card') ?? 'typing'
const w = Number(q.get('w') ?? 378)
document.body.style.margin = '0'

function Ask({ children }: { children: React.ReactNode }) {
  if (q.has('box')) {
    // the message box as the dock builds it (chat/Box.tsx in chat/Dock.tsx): the card has no plate of its own there, the box is its surface
    return (
      <div className="ap-dock" style={{ padding: '0 5px 5px' }}>
        <div className="au-box"><div className="au-box__in ap-ask" data-testid="approval-slot" data-waiting="">
          {children}
          <div className="ap-composer"><div className="ap-composer__box"><span /><textarea className="ap-composer__input" placeholder="Reply to Acira" rows={1} /></div></div>
        </div></div>
      </div>
    )
  }
  // the composer's slot while a card waits (Dock.tsx): the card, the reply field under it, ONE surface
  return (
    <div className="ap-slot ap-ask" data-testid="approval-slot" style={{ margin: '0 12px 12px' }}>
      {children}
      <div className="ap-composer"><div className="ap-composer__box"><span /><textarea className="ap-composer__input" placeholder="Reply to Acira" rows={1} /></div></div>
    </div>
  )
}

function Page() {
  const a = cards[which]
  if (a) {
    return (
      <Ask>
        <ApprovalCard approval={a} autoFocus={q.has('focus')} queue={q.has('queue') ? { index: 0, total: 2 } : undefined} onQueueStep={q.has('queue') ? () => undefined : undefined} workerLabel={q.has('queue') ? 'Helper 2' : undefined} />
      </Ask>
    )
  }
  if (which === 'record') {
    const view = { request: cards.click!, seq: 1, requestedAt: 0 }
    const at = Date.now()
    return (
      <div style={{ padding: 16, display: 'grid', gap: 8 }}>
        <AnsweredRecord approval={{ ...view, resolved: { choice: 'ask_element', via: 'panel', at } }} />
        <AnsweredRecord approval={{ ...view, resolved: { choice: 'never_element', via: 'panel', at } }} />
        <AnsweredRecord approval={{ ...view, resolved: { choice: 'always_site', via: 'panel', at } }} />
        <AnsweredRecord approval={{ ...view, resolved: { choice: 'deny', via: 'panel', at } }} />
        <AnsweredRecord approval={{ ...view, resolved: { choice: 'allow_once', via: 'panel', at } }} />
      </div>
    )
  }
  return (
    <div style={{ padding: '0 12px 12px' }}>
      {which === 'consent' && <ConsentCard request={grant} home={home} homeEmail="riley@acme.example" targetEmail="riley@acme.example" provider={{ kind: 'anthropic', model: 'Claude Sonnet' }} createdAt={Date.now() - 4 * 60_000} />}
      {which === 'lease' && <LeaseCard client="Claude Code" pairingId="p1" origins={['https://shop.example']} wantsActions pending delegatesTask />}
      {which === 'addaccount' && <AddAccountCard request={{ ...grant, target: { ...work, profileId: 'new-account:x', name: 'ril...@acme.example' } }} offer={{ email: 'riley@acme.example', suggestedName: 'Riley', signInHost: 'accounts.google.com', candidates: [{ profileId: 'p-w', name: 'Work', emailMasked: 'ril...@acme.example' }] }} home={home} />}
      {which === 'plan' && <PermissionCard card={plan} chatId="c1" interactive />}
    </div>
  )
}

const lang = q.get('lang')
if (lang) { await setLocale(lang as LocaleCode); await ensureAgentMessages() }
if (q.has('box')) { const r = document.getElementById('root')!; r.classList.add('app', 'au'); r.dataset.glass = ''; r.dataset.theme = q.get('theme') === 'dark' ? 'dark' : 'light' }
if (q.has('plan')) {
  const ev = (seq: number, o: Record<string, unknown>) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 10, ...o }) as never
  ingestEvents([ev(1, { type: 'run.state', state: 'running' }), ev(2, { type: 'card', card: { ...plan, state: 'applied', rows: [row(rule({ actionClass: 'read', decision: 'allow' }), { provenance: 'from_message' })] } })])
}
createRoot(document.getElementById('root')!).render(
  <div className="ap-app" data-surface={q.get('surface') ?? 'side'} style={{ width: w, minHeight: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
    <Page />
  </div>,
)

if (q.has('more')) setTimeout(() => document.querySelector<HTMLButtonElement>('.ap-approval__more button')?.click(), 600)
