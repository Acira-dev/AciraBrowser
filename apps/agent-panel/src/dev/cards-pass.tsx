// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only (agent ui pass, area cards): the decision cards under stress (long names / addresses / numbers, right to left, a queue, the picture with the boxed button, errors) in the panel's own frame.
// `npm run dev` -> /cards-pass.html?s=<state>&theme=dark|light&w=378&h=600. Never part of the production build.
// (cards99 kept below for its own header) // Dev-only (audit 99, B4): every decision card variant in one place, drawn with the panel's real components and CSS, so the design can be judged at any
// width and in both themes. `npm run dev` -> /cards99.html?card=typing|purchase|click|quarantine|vault|download|upload|select|consent|lease|addaccount|plan
//   &theme=dark|light&w=320&more=1 (opens the More menu) &queue=1 (two waiting questions). Never part of the production build (vite input is index.html).
import type { ApprovalRequest, CardRow, GrantRequest, PermissionCard as PermissionCardData, ProfileRef, Rule } from '@contracts'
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
import './premium-sheets'
import { ApprovalCard, AnsweredRecord } from '../approvals/ApprovalCard'
import { PermissionCard } from '../permissions/PermissionCard'
import { RuleChangeCard } from '../features/rules/RuleChangeCard'
import { AddAccountCard } from '../features/accounts/AddAccountCard'
import { ConsentCard } from '../features/accounts/ConsentCard'
import { LeaseCard } from '../features/agents/LeaseCard'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { feature as quarantine } from '../features/quarantine'
import { feature as rules } from '../features/rules'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { setFrameResolver } from '../ipc/frames'
import { runsStore } from '../state/runs'
import '@browser/features/settings/settings.css'
import '../settings/settings.css'
import { SettingsPageWordsContext } from '../settings/pageWords'
import { ActivitySection } from '../features/activity/ActivitySection'
import { AuditSection } from '../features/audit/AuditSection'
import { ReplayView } from '../features/replay/ReplayView'
import { RulesSettings } from '../features/rules'
import { samplePlan } from '../features/replay/fixture'
import { applyAppearance } from '../ui/tokens'
import { applyPanelLanguage } from '../ui/tr'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
if (q.get('lang')) { applyPanelLanguage(q.get('lang')); document.documentElement.lang = q.get('lang')!; document.documentElement.dir = q.get('lang') === 'ar' ? 'rtl' : 'ltr' }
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


// a page picture drawn on a canvas: a shop with a button where `box` says
const shot = (() => {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 800
  const g = c.getContext('2d')!
  g.fillStyle = '#f4f1ec'; g.fillRect(0, 0, 1280, 800)
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 1280, 70); g.fillStyle = '#222'; g.font = '700 28px Inter, sans-serif'; g.fillText('Harbour Shop', 40, 46)
  for (let i = 0; i < 3; i++) { g.fillStyle = '#fff'; g.fillRect(60 + i * 400, 120, 360, 260); g.fillStyle = '#ddd'; g.fillRect(60 + i * 400, 120, 360, 170); g.fillStyle = '#333'; g.font = '20px Inter, sans-serif'; g.fillText('Item ' + (i + 1) + '  $' + (12 + i * 7) + '.99', 76 + i * 400, 330) }
  g.fillStyle = '#e8e8e8'; g.fillRect(820, 430, 380, 300)
  g.fillStyle = '#2b6cb0'; g.fillRect(860, 640, 300, 56); g.fillStyle = '#fff'; g.font = '700 22px Inter, sans-serif'; g.fillText('Place order', 940, 676)
  g.fillStyle = '#333'; g.font = '16px Inter, sans-serif'; g.fillText('Subtotal $12.99', 860, 480); g.fillText('Shipping $0.00', 860, 510)
  return c.toDataURL('image/png')
})()
setFrameResolver(() => shot)
const BOX = { x: 860, y: 640, width: 300, height: 56 }
const LONG = 'Ship my order to the second billing address on file for the quarterly subscription renewal'
const NOSPACE = 'Authorisation-referenz-DE89370400440532013000-00000000000000-ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const LONGURL = 'https://very-long-subdomain-name.example-organisation.co.uk/path/to/a/really/deep/resource/with/many/segments/and-a-query?session=abcdef0123456789abcdef0123456789&redirect=https%3A%2F%2Fother.example.com%2Fcallback&token=0123456789'

const S: Record<string, ApprovalRequest> = {
  pic: base({ actionClass: 'click', frameSeq: 1, box: BOX, values: { kind: 'click', role: 'button', name: 'Place order', label: 'Place order', site: 'https://s2-fx.test' } } as never),
  picfar: base({ actionClass: 'click', frameSeq: 1, box: { x: 10, y: 10, width: 120, height: 40 }, values: { kind: 'click', role: 'button', name: 'Home', label: 'Home', site: 'https://s2-fx.test' } } as never),
  picbad: base({ actionClass: 'click', frameSeq: 1, box: { x: 5000, y: 5000, width: 100, height: 40 }, values: { kind: 'click', role: 'button', name: 'Off the page', label: 'Off the page', site: 'https://s2-fx.test' } } as never),
  longname: base({ actionClass: 'click', frameSeq: 1, box: BOX, values: { kind: 'click', role: 'button', name: LONG, label: LONG, site: 'https://s2-fx.test' } } as never),
  nospace: base({ actionClass: 'click', values: { kind: 'click', role: 'button', name: NOSPACE, label: NOSPACE, site: 'https://' + 'a-very-long-host-name-without-any-break'.repeat(2) + '.example.test' } } as never),
  longurl: base({ actionClass: 'navigate', values: { kind: 'navigate', destination: LONGURL, site: 'https://s2-fx.test' }, choices: ['allow_once', 'deny', 'deny_note', 'allow_task', 'always_site'] }),
  longdl: base({ actionClass: 'file_download', values: { kind: 'download', url: LONGURL, site: 'https://download-fx.test' } }),
  longup: base({ actionClass: 'file_upload', values: { kind: 'upload', files: 'C:\\Users\\you\\Documents\\Quarterly reports\\Harbour Group Q3 2026 consolidated financial report FINAL v7 (reviewed).pdf; ' + NOSPACE + '.csv', site: 'https://s2-fx.test' } }),
  longnum: base({ actionClass: 'purchase', whyTpl: 'why.default.purchase', notInRequest: true, choices: ['allow_once', 'deny', 'deny_note', 'never_element'], values: { kind: 'click', role: 'button', name: 'Place order', label: 'Place order', amount: 'US$ 1,234,567,890,123.45', merchant: 'harbour-shop-international-wholesale-distribution.example.co.uk', site: 'https://s2-fx.test' } }),
  longtype: base({ actionClass: 'input_text', choices: ['allow_once', 'deny', 'deny_note', 'edit', 'allow_task', 'always_site', 'never_element', 'ask_element'], values: { kind: 'type', role: 'textbox', name: LONG, label: LONG, field: LONG, text: (LONG + '. ').repeat(8) + NOSPACE, form: 'Full name: Riley Test, Ship to: 1 Main St, ' + NOSPACE, site: 'https://s2-fx.test' } }),
  rtl: base({ actionClass: 'click', frameSeq: 1, box: BOX, values: { kind: 'click', role: 'button', name: 'إتمام الطلب والدفع الآن عبر البطاقة المحفوظة', label: 'إتمام الطلب والدفع الآن عبر البطاقة المحفوظة', site: 'https://متجر-الميناء.test' }, origin: 'https://متجر-الميناء.test' } as never),
  hidden: base({ actionClass: 'click', values: { kind: 'click', role: 'button', name: 'Go', label: 'Go', site: 'https://s2-fx.test', hiddenWarning: 'This text carries characters you cannot see (U+202E, U+200B): they are shown as codes.' } } as never),
  changed: base({ actionClass: 'click', changedSinceApproval: 'The button now says "Delete everything" instead of "Save".', values: { kind: 'click', role: 'button', name: 'Save', label: 'Save', site: 'https://s2-fx.test' } } as never),
  repeat: base({ actionClass: 'submit_form', repeatOf: { at: Date.now() - 3 * 60_000, state: 'unknown' }, choices: ['deny', 'repeat_once', 'deny_note'], values: { kind: 'click', role: 'button', name: 'Submit', label: 'Submit', site: 'https://form-fx.test' } } as never),
  mismatch: base({ actionClass: 'click', whyTpl: 'approval.why.account_mismatch', values: { kind: 'click', role: 'button', name: 'Send', label: 'Send', site: 'https://mail-fx.test', signedInAs: 'riley.quinn.with.a.long.address@some-company-mail.example.com', askedFor: 'work-account-of-a-very-long-name@another-company-mail.example.com' } } as never),
  group: base({ actionClass: 'click', group: { items: Array.from({ length: 12 }, (_, i) => ({ digest: 'd' + i, label: 'Remove "' + (i % 3 ? 'Blue cotton shirt, size M' : LONG) + '" from the basket' })) } as never, values: { kind: 'click', role: 'button', name: 'Remove', label: 'Remove', site: 'https://s2-fx.test' } } as never),
  mcp: base({ actionClass: 'click', principal: { kind: 'mcp', client: 'A coding assistant with a very long product name v2.4.1 (beta channel)' } as never, values: { kind: 'click', role: 'button', name: 'Run', label: 'Run', site: 'https://s2-fx.test' } } as never),
  worker: base({ actionClass: 'click', values: { kind: 'click', role: 'button', name: 'Next', label: 'Next', site: 'https://s2-fx.test' } } as never),
  vaultlong: base({ actionClass: 'credential_fill', tpl: 'approval.credential_fill', whyTpl: 'why.default.credential_fill', choices: ['allow_once', 'deny'], values: { kind: 'vault_fill', label: 'riley.quinn.with.a.very.long.address.for.testing@some-company-mail.example.com (1Password)', site: 'https://login-fx.test' }, origin: 'https://login-fx.test' }),
  expired: base({ expiresAt: Date.now() - 1000, values: { kind: 'click', role: 'button', name: 'Next', label: 'Next', site: 'https://s2-fx.test' } } as never),
  oneminute: base({ expiresAt: Date.now() + 40_000, values: { kind: 'click', role: 'button', name: 'Next', label: 'Next', site: 'https://s2-fx.test' } } as never),
}

Object.assign(S, cards)
S.quarlong = { ...cards.quarantine!, origin: 'https://api-collector-with-a-very-long-host-name-for-testing.example-organisation.co.uk:64839', trial: { trialId: 't1', heldEffects: [{ method: 'POST', host: 'api-collector-with-a-very-long-host-name-for-testing.example-organisation.co.uk', site: 'cross_site', resourceType: 'xhr', bytes: 1234567890, effectClass: 'unknown' }, { method: 'PUT', host: 'cdn.example.test', site: 'same_site', resourceType: 'fetch', bytes: 11, effectClass: 'unknown' }] } } as ApprovalRequest
const which = q.get('s') ?? 'pic'
const w = Number(q.get('w') ?? 378)
const h = Number(q.get('h') ?? 0)
document.body.style.margin = '0'
if (q.get('answer')) {
  // the core answers every question with this status (expired / stale / already_answered / refused)
  setIpcForTests({ available: true, invoke: (async (name: string) => (name === 'approval.answer' ? { ok: false, status: q.get('answer'), message: q.get('msg') ?? undefined } : { ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
}
if (q.get('answer') === 'throw') {
  setIpcForTests({ available: true, invoke: (async (name: string) => { if (name === 'approval.answer') throw new Error('ECONNRESET: socket hang up at Object.<anonymous> (/app/core/ipc.js:88:13)'); return { ok: true } }) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
}

function Ask({ children }: { children: React.ReactNode }) {
  return (
    <div className="ap-slot ap-ask" data-testid="approval-slot" style={{ margin: '0 12px 12px' }}>
      {children}
      <div className="ap-composer"><div className="ap-composer__box"><span /><textarea className="ap-composer__input" placeholder="Reply to Acira" rows={1} /></div></div>
    </div>
  )
}

const NOW = new Date()
const at = (daysAgo: number, h: number, m: number, sec = 0) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - daysAgo, h, m, sec).getTime()
const LONGTITLE = 'Find the cheapest return flight from Lisbon to Reykjavik in the first week of March and book the aisle seat with the extra baggage'
const entry = (id: string, over: Record<string, unknown> = {}) => ({ id, at: at(0, 14, 21), runId: 'r1', chatId: 'c1', taskTitle: 'Lisbon hotel for March', site: 'booking.com', kind: 'click', sentence: 'Clicked the “Continue” button', decision: 'allowed', decidedBy: {}, step: 4, ...over })
const ENTRIES = [
  entry('r1:6', { kind: 'purchase', sentence: 'Paid €352 at booking.com', decision: 'asked_allowed', step: 6, evidenceId: 'r1:3', model: 'anthropic/claude-sonnet-5-5', decidedBy: { rules: [{ id: 'default.ask_first.purchase', layer: 'default', decision: 'ask' }], user: { surface: 'phone', waitedMs: 12_000 } } }),
  entry('r1:7', { kind: 'send_message', sentence: 'Clicked button “Send”', decision: 'blocked', at: at(0, 14, 22), step: 7, decidedBy: { rules: [{ id: 'u1', layer: 'user', decision: 'block' }] } }),
  entry('r2:2', { runId: 'r2', chatId: 'c2', taskTitle: LONGTITLE, site: 'newsletter-deals-and-special-offers-international.example.co.uk', kind: 'submit_form', sentence: 'Clicked button “' + LONG + '”', decision: 'quarantined', at: at(0, 9, 2), step: 2, decidedBy: { engine: true }, quarantine: { outcome: 'block', triggers: ['injection_tripwire'], latencyMs: 812 } }),
  entry('r3:1', { runId: 'r3', chatId: 'c3', taskTitle: 'مساعد الحجز: ابحث عن أرخص رحلة', site: 'google.com', kind: 'navigate', sentence: 'Went to ' + NOSPACE, at: at(1, 17, 5), step: 1 }),
]
const SESS = (runId: string, over: Record<string, unknown> = {}) => ({ runId, chatId: `c-${runId}`, chatTitle: 'Lisbon hotel for March', startedAt: at(0, 14, 21), endedAt: at(0, 14, 27, 12), durationMs: 372_000, state: 'done', steps: 41, actions: 30, counts: { allowed: 26, asked: 2, blocked: 1, quarantined: 1 }, hasRecording: true, model: 'anthropic/claude-sonnet-5-5', posture: 'ask_first', by: 'you', sites: ['booking.com'], ...over })
const AROW = (seq: number, over: Record<string, unknown> = {}) => ({ id: `r1:${seq}`, seq, at: at(0, 14, 21, seq), offsetMs: seq * 1000, kind: 'click', group: 'click', action: true, sentence: `Clicked button “Step ${seq}”`, site: 'booking.com', where: 'booking.com/search', decision: 'allowed', ...over })
const AROWS = [
  AROW(0, { id: 'r1:start', kind: 'run.started', group: 'run', action: false, decision: undefined, sentence: 'You started this task', model: 'anthropic/claude-sonnet-5-5', posture: 'ask_first', site: '', where: undefined }),
  AROW(2, { kind: 'type', group: 'type', sentence: 'Typed ••• into textbox “Email”', masked: true, target: { role: 'textbox', name: 'Email' } }),
  AROW(42, { kind: 'approval.asked', group: 'approvals', action: false, decision: undefined, sentence: 'Asked you: Pay or buy €352 (booking.com)' }),
  AROW(43, { kind: 'click', sentence: 'Paid €352', decision: 'asked_allowed', decidedBy: { user: { surface: 'phone', waitedMs: 12_000 } }, ruleNames: ['Acira’s default for “Pay or buy”'], evidenceId: 'r1:3', target: { role: 'button', name: 'Pay now' } }),
  AROW(44, { kind: 'click', sentence: 'Clicked button “' + LONG + '”', decision: 'blocked', ruleNames: ['Your rule: Send a message on booking.com is Block'], where: LONGURL }),
]
const wide = (invoke: (name: string, payload?: any) => unknown) => setIpcForTests({ available: true, invoke: (async (n: string, p?: any) => invoke(n, p)) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
if (which === 'activity' || which === 'audit' || which === 'replay' || which === 'rules') {
  wide((name, payload) => {
    if (name === 'activity.list') return q.has('empty') ? { entries: [], total: 0 } : { entries: ENTRIES, total: ENTRIES.length, facets: { sites: [{ host: 'booking.com', count: 3 }], tasks: [{ chatId: 'c1', title: 'Lisbon hotel for March', count: 3, lastAt: 1 }] } }
    if (name === 'activity.get') return { ok: true, entry: ENTRIES.find(e => e.id === payload.id), detail: { evidence: { runId: 'r1', seq: 3, box: BOX, imageW: 1280, imageH: 800 } } }
    if (name === 'audit.sessions') { const ss = q.has('empty') ? [] : [SESS('r1'), SESS('r2', { chatTitle: LONGTITLE, sites: ['a-very-long-store-name-for-wholesale-distribution.example.co.uk'], counts: { allowed: 1234567, asked: 20000, blocked: 1, quarantined: 0 }, steps: 1234567, actions: 99999 })]; return { ok: true, sessions: ss, total: ss.length, facets: { sites: [{ host: 'booking.com', count: 5 }], chats: ss.map(x => ({ chatId: x.chatId, title: x.chatTitle, count: 1 })) } } }
    if (name === 'audit.steps') return { ok: true, session: SESS('r1'), rows: AROWS, total: AROWS.length, facets: { sites: [{ host: 'booking.com', count: 5 }], groups: [{ id: 'click', count: 3 }], decisions: [{ id: 'allowed' }, { id: 'blocked' }] } }
    if (name === 'replay.get') return { ...samplePlan(), steps: samplePlan().steps.map((st, i) => i === 1 ? { ...st, summary: 'Clicked “' + LONG + '”' } : st) }
    if (name === 'recordings.list') return { ok: true, sessions: [], total: 0 }
    if (name === 'rules.list') return { rules: [] }
    return undefined
  })
}

function Page() {
  if (which === 'closedpage') { const at = Date.now(); const rec = (choice: string, via: string) => <AnsweredRecord approval={{ request: cards.click ?? base({}), seq: 1, requestedAt: 0, resolved: { choice, via, at } } as never} />; return <Ask><div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '0 12px' }}>{rec('withdrawn', 'tab')}{rec('allow_once', 'phone')}{rec('expired', 'timeout')}{rec('withdrawn', 'rules')}{rec('deny', 'phone')}</div></Ask> }
  const a = S[which]
  if (a) {
    const cardProps = which === 'worker' ? { workerLabel: 'Helper 2 with a rather long name' } : {}
    return (
      <Ask>
        <ApprovalCard approval={a} autoFocus={q.has('focus')} queue={q.has('queue') ? { index: 1, total: 12 } : undefined} onQueueStep={q.has('queue') ? () => undefined : undefined} repeatHint={q.has('repeathint')} {...cardProps} />
      </Ask>
    )
  }
  const words = { title: which === 'audit' ? 'Audit log' : 'Activity', lede: 'Everything Acira’s agent did, and why. Passwords and card numbers are never kept.' }
  const page = (node: React.ReactNode) => (
    <div className="ap-settings ap-settings--embedded" data-page={which}><div className="ap-settings__frame browser-settings settings-acira" data-page={which}><div className="bs-main" data-page={which}><div className="bs-page">
      <SettingsPageWordsContext.Provider value={words}>{node}</SettingsPageWordsContext.Provider>
    </div></div></div></div>
  )
  if (which === 'rules') return page(<RulesSettings />)
  if (which === 'activity') return page(<ActivitySection />)
  if (which === 'audit') return page(<AuditSection />)
  if (which === 'replay') return <ReplayView runId="run1" onClose={() => undefined} />
  if (which === 'change') {
    // C28: the rules-change card with every part filled (a site taken away, an allow-list, rows going both ways, a kind that can never change)
    const chg = { scope: 'saved', only: { before: null, after: ['https://wikipedia.org', 'https://a-very-long-store-name-for-wholesale-distribution.example.co.uk'] }, removeSites: ['https://amazon.com'], rows: [{ actionClass: 'purchase', site: 'https://amazon.com', before: 'ask', after: 'block' }, { actionClass: 'subscribe', before: 'none', after: 'block' }, { actionClass: 'account_change', before: 'ask', after: 'block' }], loosens: false, locked: ['purchase'] } as never
    return <div style={{ padding: '0 12px 12px' }}><RuleChangeCard card={{ cardId: 'rc1', runId: 'r1', revision: 1, sites: [], profiles: [], hiddenDefaults: 0, state: 'draft', target: 'saved', raisedBy: 'engine', change: chg, rows: [row(rule({ actionClass: 'purchase', decision: 'block', origin: 'https://amazon.com' }), { provenance: 'from_message' }), row(rule({ actionClass: 'subscribe', decision: 'block', scope: 'general', origin: undefined }), { provenance: 'from_message' })] } as never} interactive /></div>
  }
  if (which === 'plan') return <div style={{ padding: '0 12px 12px' }}><PermissionCard card={planCard()} chatId="c1" interactive task={q.get('task') ?? undefined} /></div>
  return <p style={{ padding: 16 }}>unknown state {which}</p>
}

function planCard(): PermissionCardData {
  const kind = q.get('plan') ?? 'basic'
  const long = kind === 'long'
  const origin = long ? 'https://a-very-long-store-name-for-wholesale-distribution.example.co.uk' : 'https://s2-fx.test'
  const rows: CardRow[] = [
    row(rule({ actionClass: 'purchase', decision: 'ask', locked: true, layer: 'default', origin }), { lockedReason: 'Acira always asks before paying. It can’t be set to Always.' }),
    row(rule({ actionClass: 'submit_form', decision: 'ask', layer: 'default', origin })),
    row(rule({ actionClass: 'credential_entry', decision: 'block', locked: true, layer: 'default', scope: 'general', origin: undefined }), { lockedReason: 'Acira never types passwords. You can change this in Settings > Rules.' }),
    ...(kind === 'worst' ? [
      // C28: the longest words of the card's rows, with every source word (Your rule / Default / You asked / Suggested / Not asked) and a locked row
      row(rule({ actionClass: 'cart_add', decision: 'allow', origin }), { source: 'your_request' }),
      row(rule({ actionClass: 'subscribe', decision: 'ask', layer: 'default', origin: undefined, scope: 'general' }), { what: 'subscription', source: 'default', role: 'risk' }),
      row(rule({ actionClass: 'account_change', decision: 'ask', layer: 'default', origin: undefined, scope: 'general' }), { what: 'address_payment', source: 'not_asked', role: 'risk' }),
      row(rule({ actionClass: 'credential_fill', decision: 'ask', layer: 'default', origin: undefined, scope: 'general' }), { what: 'sign_in', source: 'suggested', suggested: true, role: 'risk' }),
      row(rule({ actionClass: 'mail_code_fill' as never, decision: 'allow', origin }), { source: 'your_rule' }),
    ] : []),
    ...(kind === 'askall' || kind === 'askall2' ? [] : [row(rule({ actionClass: 'read', decision: 'allow', origin }), { provenance: 'from_message' }), row(rule({ actionClass: 'input_text', decision: 'allow', origin }))]),
  ]
  return { cardId: 'c1', runId: 'r1', revision: 1, sites: long ? [origin, 'https://second-long-host-name-for-the-same-task.example.org'] : [origin], profiles: [], hiddenDefaults: 3, state: 'draft', rows, estimate: { steps: { low: 8, high: 25 }, seconds: { low: 60, high: 240 }, model: 'qa-model', costUnknown: true, basis: 'default' } as never,
    ...(kind === 'worst' ? { apps: [{ id: 'app:notion', app: 'notion', name: 'Notion', noun: 'pages and databases', families: ['create', 'update'], floors: ['delete'], verified: true, decision: 'allow' }, { id: 'app:crm', app: 'crm', name: 'Customer Relations Manager', noun: 'contacts', families: ['read'], floors: [], verified: false, decision: 'ask' }] } : {}),
    ...(kind === 'askall' || kind === 'askall2' ? { apps: [{ id: 'app:mail', app: 'mail', name: 'Mail', noun: 'mail', families: ['read'], floors: [], verified: true, decision: kind === 'askall2' ? 'ask' : 'allow' }], flows: [{ id: 'flow:a>b', a: 'web:shop', b: 'mcp:mail', aName: 'Shop', bName: 'Mail', decision: kind === 'askall2' ? 'ask' : 'allow' }] } : {}) } as unknown as PermissionCardData
}

createRoot(document.getElementById('root')!).render(
  <div className="ap-app" data-surface={q.get('surface') ?? 'side'} style={{ width: w, height: h || undefined, minHeight: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', overflow: h ? 'auto' : undefined }}>
    <Page />
  </div>,
)
if (q.has('more')) setTimeout(() => document.querySelector<HTMLButtonElement>('.ap-approval__more button')?.click(), 600)
void runsStore
