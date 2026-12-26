// SPDX-License-Identifier: AGPL-3.0-only
// PAY2: the two payment pages a line in the chat can open (the plan and plans cards use useAccount.ts). Nothing is bought here: Stripe's page shows the exact amount and asks.
import { openSettings } from '../../state/app'
import { tr } from '../../ui/tr'
import { IpcError } from '../../ipc/client'
import { accountApi } from './api'
import { planNameOf, startRefusedText } from './billing'
import { buyerChanged, buyerWarning } from './buyer'
import { cancelWatch, startWatch } from './checkout'
import { accountGateStore, readGate } from './gate'
import { goneLineStore } from './payResult'

const noAnswer = (e: unknown): boolean => e instanceof IpcError && e.code?.toLowerCase() === 'network'

/** "Update card": the billing page. PAY10: resolves with the sentence to show beside the key that was pressed when the page did not open, else null. */
export async function openBillingPage(flow?: 'update_card' | 'keep'): Promise<string | null> {
  try {
    await accountApi.portal(flow)
    const s = accountGateStore.get().snapshot
    if (s) startWatch('portal', s)
    return null
  } catch (e) { return noAnswer(e) ? tr('pn.pay.unreachable') : tr('pn.pay.check.failed') }
}

/** PAY10: somebody who pays is told once that the plan goes on, where the sign-in form now is. */
export const saySignedOut = (plan: string): void => { if (plan !== 'free') goneLineStore.set(tr('pn.pay.toast.signedOut', { plan: planNameOf(plan) })) }

/** Sign out from a menu: the plan and its numbers go at once; somebody who pays is told once that the plan goes on. */
export async function signOutEverywhere(): Promise<void> {
  const before = accountGateStore.get().snapshot
  const ok = await accountApi.signOut().then(() => true, () => false)
  if (ok) cancelWatch(before)
  await readGate()
  if (ok && before) saySignedOut(before.account.plan)
}

/** "Switch to Pro" on the no-credits card. When the terms are still to be accepted, the plans card asks for them. Resolves with the refusal to show on that card, else null. */
export async function switchToPro(): Promise<string | null> {
  const s = accountGateStore.get().snapshot
  if (s?.legal && !s.legal.upToDate) { openSettings('plan'); return null }
  // PLANS: another account on this profile pays already (or could not be asked), or the AI's account changed since: the Plans page says so before anything opens
  try { const b = await accountApi.buyer(); if (b && s && (buyerChanged(b, s) || buyerWarning(b))) { openSettings('plans'); return null } } catch { return startRefusedText(null) }
  try {
    await accountApi.upgrade('pro')
    if (s) startWatch('checkout', s, 'pro', Date.now(), 'chat') // the line above the message box follows this page
    return null
  } catch (e) { return startRefusedText(e instanceof IpcError ? e.code ?? null : null) }
}

/** Payments look (a proposal for the co-founder): "Open the tab" on the line above the message box: the payment tab to the front, else Checkout again (the same way the plan card's key does). */
export async function openPaymentTab(): Promise<void> {
  if (await accountApi.focusCheckout()) return
  await switchToPro()
}

/** "Check again" on that line when the payment is not confirmed yet: asks Stripe now. */
export async function checkPaymentAgain(): Promise<void> {
  await accountApi.restore().catch(() => undefined)
  await readGate()
}
