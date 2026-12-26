// SPDX-License-Identifier: AGPL-3.0-only
// The panel's side of the account IPC. Channels (answered by main, see .scratch/builders/P.md REQUESTS):
//   account.state                       -> AccountSnapshot (cached, instant)
//   account.refresh {force?}            -> AccountSnapshot (asks Acira Cloud)
//   account.signIn {kind:'email',email} | {kind:'oauth',provider}   -> {ok:true}   (opens the system browser / sends the e-mail)
//   account.cancelSignIn, account.signOut
//   account.upgrade {plan?}             -> {ok:true}   (opens Stripe Checkout in the system browser)
//   account.portal {flow?}              -> {ok:true}   (opens the Stripe billing portal; `flow` = 'update_card' opens it on the card form, every other wish and a shell that ignores it on the first page)
//   account.focusCheckout, account.cancelCheckout  -> {ok}   (PAY2, not in every shell yet: bring the payment tab to the front / stop waiting for it; a shell without them refuses and the panel copes)
// Launch additions (shell channels, desktop/agent/cloud-shell.cjs):
//   account.buyer                       -> {mine:{id,email}|null, other:{email,plan,known}|null}   PLANS: whom a purchase charges, and the plan of this profile's other account
//   account.info                        -> AccountInfo (sign-in providers, legal / support links, what the deployment offers, the crash-report switch)
//   account.verifyCode {email, code, consent?}  -> {ok:true}   finishes sign-in with the 6-digit code from the e-mail
//   account.restore                     -> AccountSnapshot     "Restore purchase / Refresh plan": asks Stripe what this person paid for
//   account.acceptTerms                 -> AccountSnapshot     records acceptance of the Terms and Privacy Policy
//   account.delete {confirm:true}       -> {ok:true}           deletes the account (cancels the subscription first); the local sign-in is wiped
//   account.export                      -> {fileName, mediaType, content}   the person's cloud-side data as JSON (the panel saves it with files.saveAs)
// Failures arrive as IpcError whose message is already plain words.
import { IpcError, ipc } from '../../ipc/client'
import { normalizeInfo, normalizeSnapshot, type AccountInfo, type AccountSnapshot } from './model'
import { normalizeBuyer, type Buyer } from './buyer'

import { tr } from '../../ui/tr'
/** `consent`: the person ticked "I agree to the Terms and Privacy Policy"; the server records the version and the time once the session exists. */
/** INS5: `password` is sent to the shell once, which derives the browser's own sign-in key from it and drops it; the panel clears its own copy at the same moment. */
export type SignInRequest =
  | { kind: 'email'; email: string; consent?: boolean }
  | { kind: 'oauth'; provider: 'google' | 'github' | 'microsoft'; consent?: boolean; via?: 'system' }
  | { kind: 'password' | 'create'; email: string; password: string; consent?: boolean }
  | { kind: 'forgot' | 'resend'; email: string }

// These channel names are not in the typed allow-list yet (REQUEST to the lead); the cast keeps the client usable until they are.
/**
 * PAY9: no key waits for ever. The core ends a call to the server after 8 seconds (30 for the export and for deleting the account); this is the net under it, a little longer, for a call the app itself never answers.
 * A sign-in has none here: a provider's page or a security check waits for the person, and each of its own calls is limited in the core.
 */
const LIMIT_MS: Record<string, number> = { 'account.upgrade': 15_000, 'account.portal': 15_000, 'account.signIn': 0, 'account.verifyCode': 0, 'account.delete': 40_000, 'account.export': 40_000 }
function call<T>(name: string, payload?: unknown): Promise<T> {
  const answer = ipc().invoke<T>(name as never, payload)
  const ms = LIMIT_MS[name] ?? 10_000
  if (ms === 0) return answer
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new IpcError(tr('pn.pay.unreachable'), 'NETWORK')), ms)
    answer.then(v => { clearTimeout(timer); resolve(v) }, (e: unknown) => { clearTimeout(timer); reject(e) })
  })
}

export const accountApi = {
  async state(): Promise<AccountSnapshot> {
    return normalizeSnapshot(await call<unknown>('account.state'))
  },
  async refresh(force = false): Promise<AccountSnapshot> {
    return normalizeSnapshot(await call<unknown>('account.refresh', { force }))
  },
  async signIn(req: SignInRequest): Promise<void> {
    await call('account.signIn', req)
  },
  /** INS6: bring the sign-in tab (the provider's page, in a tab of Acira) to the front. */
  async focusSignInTab(): Promise<boolean> {
    const r = await call<{ ok?: boolean }>('account.focusSignInTab')
    return r?.ok === true
  },
  async cancelSignIn(): Promise<void> {
    await call('account.cancelSignIn')
  },
  /** ACCT-ID PHASE 4: the answer to the first-link question. true = linked (or put off); false = could not be linked. */
  async insiderLink(action: 'link' | 'later'): Promise<boolean> {
    const r = await call<{ ok?: boolean }>('account.insiderLink', { action })
    return r?.ok === true
  },
  async signOut(): Promise<void> {
    await call('account.signOut')
  },
  async upgrade(plan: 'plus' | 'pro' | 'team' = 'pro'): Promise<void> {
    await call('account.upgrade', { plan })
  },
  async portal(flow?: 'update_card' | 'keep'): Promise<void> {
    if (flow) await call('account.portal', { flow })
    else await call('account.portal')
  },
  /** PAY2: the open payment tab to the front; false = this shell cannot (or the tab is gone). */
  async focusCheckout(): Promise<boolean> {
    try { return (await call<{ ok?: boolean }>('account.focusCheckout'))?.ok === true } catch { return false }
  },
  /** PLANS: who a plan bought here is for, and what this profile's other account pays (buyer.ts). */
  async buyer(): Promise<Buyer | null> {
    return normalizeBuyer(await call<unknown>('account.buyer'))
  },
  async cancelCheckout(): Promise<void> {
    try { await call('account.cancelCheckout') } catch { /* a shell without its own waiting state: the panel's watch is already gone */ }
  },
  async info(): Promise<AccountInfo> {
    return normalizeInfo(await call<unknown>('account.info'))
  },
  async verifyCode(email: string, code: string, consent = false, extra: { type?: 'signup' | 'recovery'; password?: string } = {}): Promise<void> {
    await call('account.verifyCode', { email, code, ...(consent ? { consent: true } : {}), ...(extra.type ? { type: extra.type } : {}), ...(extra.password ? { password: extra.password } : {}) })
  },
  async restore(): Promise<AccountSnapshot> {
    return normalizeSnapshot(await call<unknown>('account.restore'))
  },
  async acceptTerms(): Promise<AccountSnapshot> {
    return normalizeSnapshot(await call<unknown>('account.acceptTerms'))
  },
  async deleteAccount(): Promise<void> {
    await call('account.delete', { confirm: true })
  },
  /** The JSON export, saved through the OS Save dialog. Resolves false when the person cancelled the dialog. */
  async exportData(): Promise<boolean> {
    const out = await call<{ fileName?: string; mediaType?: string; content?: string }>('account.export')
    if (!out || typeof out.content !== 'string') throw new Error(tr("pn.account.api.theExportCameBackEmpty"))
    const saved = await call<{ ok?: boolean; canceled?: boolean }>('files.saveAs', { suggestedName: typeof out.fileName === 'string' ? out.fileName : 'acira-cloud-export.json', mediaType: 'application/json', content: out.content })
    return !(saved && saved.canceled === true)
  },
}

export type AccountApi = typeof accountApi
