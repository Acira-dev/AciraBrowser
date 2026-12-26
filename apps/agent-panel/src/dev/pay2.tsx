// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only harness (`npm run dev` -> /pay2.html?s=plus&theme=dark&lang=de&view=settings|chat|dock|menu): the plan card, the plans card, the limit cards, the payment line and the account menu in every state, in a
// real browser engine with a pretend server behind the panel's own calls. Synthetic data only: no account, no payment page, no network.
import { createRoot } from 'react-dom/client'
import './allCss'
import '@browser/features/settings/settings.css'
import '../settings/settings.css'
import '../features/model/modelpage.css'
import { Dock } from '../chat/Dock'
import { PlanSection } from '../features/account/PlanSection'
import { AccountChip } from '../features/account/AccountChip'
import { AccountConnect } from '../features/account/AccountConnect'
import { LowTasksLine, TaskGateCards, showNoneLeft } from '../features/account/TaskGateCards'
import { setGateSnapshot } from '../features/account/gate'
import { startWatch } from '../features/account/checkout'
import { normalizeSnapshot } from '../features/account/model'
import { Problem } from '../features/integrations/shared'
import { PlanLimitNotice } from '../run/planNotice'
import { IpcError, setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore, useApp } from '../state/app'
import { applyAppearance } from '../ui/tokens'
import { ensureAgentMessages, setLocale } from '@browser/i18n'
import type { LocaleCode } from '@browser/i18n/locales'

const q = new URLSearchParams(location.search)
const dark = q.get('theme') === 'dark'
const lang = q.get('lang') ?? 'en'
const scene = q.get('s') ?? 'free'
const DAY = 86_400_000
const now = Date.now()
type Raw = Record<string, unknown>

const credits = (limit: number, used: number, more: Raw = {}): Raw => ({ limit, used, held: 0, left: Math.max(0, limit - used), factor: 20, periodStart: now - 12 * DAY, periodEnd: now + 18 * DAY, weights: { look: 1, change: 2, commit: 5, start: 3 }, buffer: { size: Math.max(40, Math.min(500, limit / 10)), owed: 0 }, ...more })
const account = (plan: string, status: string, more: Raw = {}): Raw => ({ signedIn: true, userId: 'u1', name: 'Jordan Rivera', emailMasked: 'jordan@example.com', plan, status, creditsTotalMicro: 0, creditsUsedMicro: 0, ...more })
const billing = (more: Raw = {}): Raw => ({ subscribedPlan: 'free', cancelAtPeriodEnd: false, canManageBilling: false, plansAvailable: ['plus', 'pro'], ...more })
const base = (over: Raw): Raw => ({ account: account('free', 'none'), entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true, maxSchedules: 3 }, guardCredits: credits(400, 120), billing: billing(), legal: { version: '1', consentRequired: true, upToDate: false }, fetchedAt: now, reachable: true, fromCache: false, ...over })
const paid = (plan: 'plus' | 'pro', b: Raw = {}, used = 3200, status = 'active'): Raw => base({ account: account(plan, status, { periodEnd: now + 18 * DAY }), guardCredits: credits(plan === 'plus' ? 10_000 : 40_000, used), billing: billing({ subscribedPlan: plan, canManageBilling: true, amount: plan === 'plus' ? 500 : 1500, currency: 'usd', renewsAt: new Date(now + 18 * DAY).toISOString(), ...b }), legal: { version: '1', consentRequired: true, upToDate: true } })

const SCENES: Record<string, () => Raw> = {
  free: () => base({}),
  freelow: () => base({ guardCredits: credits(400, 370) }),
  freeout: () => base({ guardCredits: credits(400, 400) }),
  held: () => base({ guardCredits: credits(400, 352, { held: 48, left: 0 }) }),
  soon: () => base({ billing: billing({ plansAvailable: [] }) }),
  insider: () => base({ account: account('free', 'none', { insider: true }), guardCredits: credits(10_000, 1840) }),
  plus: () => paid('plus'),
  plusout: () => paid('plus', {}, 10_000),
  pro: () => paid('pro'),
  proout: () => paid('pro', {}, 40_000),
  nofields: () => paid('plus', { amount: undefined, currency: undefined, renewsAt: undefined }),
  trial: () => paid('pro', { status: 'trialing', trial: { days: 7, eligible: false, active: true } }, 300, 'trialing'),
  cancel: () => paid('plus', { cancelAtPeriodEnd: true, endsAt: new Date(now + 18 * DAY).toISOString() }),
  pending: () => paid('pro', { pendingPlan: 'plus', pendingAt: new Date(now + 18 * DAY).toISOString() }),
  grace: () => paid('plus', { status: 'past_due', graceEndsAt: now + 9 * DAY }, 3200, 'past_due'),
  graceover: () => base({ account: account('free', 'past_due'), billing: billing({ subscribedPlan: 'plus', canManageBilling: true, status: 'past_due' }), legal: { version: '1', consentRequired: true, upToDate: true } }),
  ended: () => base({ account: account('free', 'canceled'), billing: billing({ subscribedPlan: 'plus', canManageBilling: true, status: 'canceled', endsAt: new Date(now - 2 * DAY).toISOString() }) }),
  offline: () => ({ ...paid('plus'), reachable: false, fromCache: true }),
  offlinenew: () => ({ ...base({ billing: undefined, guardCredits: undefined }), reachable: false, fromCache: false }),
  unpaid: () => ({ ...paid('plus', { status: 'past_due', unpaidRenewal: true, graceEndsAt: now + 9 * DAY }, 120, 'past_due'), guardCredits: credits(400, 120) }),
  carddue: () => paid('plus', { cardNeedsUpdate: true }), // PAY10: the overdue renewal was paid, the failing card is still on file
  waiting: () => base({ payment: { plan: 'plus', since: now - 30_000 } }),
  confirming: () => base({ payment: { plan: 'plus', since: now - 90_000, returnedAt: now - 70_000 } }),
  closed: () => base({ payment: { plan: 'plus', since: now - 90_000, ended: 'closed' } }),
  timedout: () => base({ payment: { plan: 'plus', since: now - 700_000, ended: 'timed_out' } }),
  signedout: () => ({ ...base({}), account: { signedIn: false, plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0 } }),
}
let state: Raw = (SCENES[scene] ?? SCENES.free!)()
const calls: string[] = []
const log = (name: string, payload?: unknown) => { if (!/state|info|refresh/.test(name)) { calls.push(name + (payload === undefined ? '' : ` ${JSON.stringify(payload)}`)); (window as unknown as { pay2Calls: string[] }).pay2Calls = calls } }
const info = { configured: true, authProviders: [], legal: { terms: 'https://example.com/terms', privacy: 'https://example.com/privacy', refund: 'https://example.com/refunds', support: q.get('support') === 'mail' ? null : 'https://example.com/support', supportEmail: q.get('support') === 'mail' ? 'help@example.com' : null }, plans: { perTask: 20, plans: { free: 400, plus: 10_000, pro: 40_000, insider: 10_000, team: 40_000 } }, offer: null, reporting: {} }
/** The pretend server: a paid checkout is "confirmed" on window.pay2Pay(). */
const answer = async (name: string, payload?: unknown): Promise<unknown> => {
  log(name, payload)
  const slow = Number(q.get('slow') ?? 0)
  if (scene === 'loading' && /state|refresh/.test(name)) return new Promise(() => undefined)
  if (scene === 'error' && /state|refresh/.test(name)) throw new IpcError('No answer.', 'unavailable')
  if (name === 'account.info') return info
  if (name === 'account.state' || name === 'account.refresh') return { ...state, fetchedAt: Date.now() }
  if (slow) await new Promise(r => setTimeout(r, slow))
  if (name === 'account.upgrade' && q.get('refuse')) throw new IpcError('Refused.', q.get('refuse')!)
  if (name === 'account.portal' && q.get('refuse') === 'portal') throw new IpcError('Refused.', 'billing_error')
  if (name === 'account.focusCheckout' || name === 'account.cancelCheckout') throw new IpcError('Unknown channel.', 'unknown_channel')
  if (name === 'account.acceptTerms') { state = { ...state, legal: { version: '1', consentRequired: true, upToDate: true } }; return state }
  if (name === 'account.restore') return { ...state, billing: { ...(state.billing as Raw), reconcile: { ran: true, outcome: q.get('restore') ?? 'none' } } }
  if (name === 'account.signOut') { state = SCENES.signedout!(); return { ok: true } }
  return { ok: true }
}
;(window as unknown as { pay2Set: (s: string) => void }).pay2Set = s => { state = SCENES[s]!(); setGateSnapshot(normalizeSnapshot({ ...state, fetchedAt: Date.now() }), true); window.dispatchEvent(new Event('focus')) }
/** PAY9: a payment of `s` that is confirmed now: its result line, on the plan card or above the message box. */
;(window as unknown as { pay2Pay: (s: string) => void }).pay2Pay = s => { startWatch('checkout', normalizeSnapshot({ ...state, fetchedAt: Date.now() }), 'plus'); (window as unknown as { pay2Set: (x: string) => void }).pay2Set(s) }
setIpcForTests({ available: true, invoke: answer as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: q.get('view') && q.get('view') !== 'settings' ? 'side' : 'settings', settingsLoaded: true }))
if (scene !== 'loading' && scene !== 'error') setGateSnapshot(normalizeSnapshot(state), true)

/** The harness's own line for the short message (the app's ToastHost draws it in the product). */
function ToastWords() { const t = useApp(s => s.toast); return t ? <p data-testid="toast-words" style={{ position: 'fixed', bottom: 8, insetInlineStart: 8, margin: 0, font: '12px/16px var(--font-ui)', color: 'var(--text-2)' }}>[toast] {t.text}</p> : null }

function Settings() {
  return (
    <div className="ap-settings ap-settings--embedded" data-page="model" style={{ height: '100vh' }}>
      <div className="ap-settings__frame browser-settings settings-acira" data-page="model">
        <div className="bs-main" data-page="model"><div className="bs-page">
          <section id="settings-section-plan" className="ap-section ap-settings__page"><PlanSection /></section>
        </div></div>
      </div>
    </div>
  )
}
const Box = ({ children }: { children: React.ReactNode }) => <div style={{ width: Number(q.get('w') ?? 380), padding: 16, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 16 }}>{children}</div>
function Chat() {
  return (
    <Box>
      <TaskGateCards chatId="c1" busy={false} />
      <footer className="ap-dock" style={{ position: 'static' }}><LowTasksLine /><div style={{ height: 44, marginTop: 6, borderRadius: 12, boxShadow: 'inset 0 0 0 1px var(--menu-line)' }} /></footer>
      {q.get('notices') && <><PlanLimitNotice limit="schedules" /><PlanLimitNotice limit="workers" /><PlanLimitNotice limit="included_ai" /><Problem text="x" upgrade /></>}
      <button type="button" data-testid="try-task" style={{ position: 'absolute', insetInlineEnd: 0, bottom: 0, opacity: 0 }} onClick={() => showNoneLeft()}>try</button>
    </Box>
  )
}
/** PAY11: the panel's own foot (Dock.tsx), so the place of the line is the real one. `w`: the width of the panel. */
const Foot = () => <div className="ap-chat" style={{ width: Number(q.get('w') ?? 380), height: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}><Dock chatId="c1" busy={false} stopping={false} noModel={false} submit={async () => undefined} retry={() => undefined} /></div>
const Menu = () => <Box><header className="ap-header" style={{ justifyContent: 'flex-end', display: 'flex' }}><AccountChip onSignIn={() => undefined} onSettings={() => log('open settings')} /></header><div style={{ height: 260 }} /></Box>
const Connect = () => <Box><AccountConnect onConnected={() => undefined} /></Box>

const view = q.get('view') ?? 'settings'
document.documentElement.lang = lang
document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'
document.body.style.margin = '0'
// Payments look (proposal): `from=chat`: the payment page was opened from the chat ("Switch to Pro" on the no-credits card), so the line above the message box follows it
if (q.get('from') === 'chat' && scene !== 'loading' && scene !== 'error') startWatch('checkout', normalizeSnapshot(state), 'pro', ((state.payment as { since?: number } | undefined)?.since ?? Date.now() - 30_000) - 1_000, 'chat') // as in the app: the watch starts just before the payment page
void setLocale(lang as LocaleCode).then(() => ensureAgentMessages()).then(() => {
  // as the real panel (src/main.tsx): #root IS .app, so the redesign's #root.app rules apply here too
  const root = document.getElementById('root')!
  root.className = 'app ap-app style-acira'
  root.dataset.theme = dark ? 'dark' : 'light'
  root.dataset.surface = view === 'settings' ? 'settings' : 'side'
  root.dataset.view = view === 'settings' ? 'settings' : 'chat'
  root.style.minHeight = '100vh'
  applyAppearance(dark)
  createRoot(root).render(<>
      {view === 'settings' ? <Settings /> : view === 'chat' ? <Chat /> : view === 'dock' ? <Foot /> : view === 'menu' ? <Menu /> : <Connect />}
      <ToastWords />
    </>)
  // the real app sets the browser's tokens on the .app element itself
  requestAnimationFrame(() => { applyAppearance(dark); document.body.style.background = dark ? '#1b1b1d' : '#ffffff'; document.body.dataset.ready = '1' })
})
