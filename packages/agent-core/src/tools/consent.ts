// SPDX-License-Identifier: AGPL-3.0-only
// dismiss_consent (AC-19): decline a cookie / consent banner with its most privacy-preserving choice, without a model call.
// It is an ordinary gated click: facts() resolves the exact reject control (a real, live element) so the classifier sees its true role
// and name, the policy engine / quarantine decide like for any other click, Stop applies, and the step shows in the work log. The
// dispatcher runs it by itself right after a navigate / tabs open / snapshot reports a banner with a reject choice (consent.autoDismiss
// in runtime/dispatcher.ts); the model can also call it. It can only ever click the control that cdp/consent.ts classified as a reject /
// necessary-only choice, and re-checks that it is still the same element right before clicking.

import { z } from 'zod'
import { CdpToolError } from '../cdp/errors'
import { detectConsent, findConsentButton } from '../cdp/consent'
import { describeUploadTarget } from '../cdp/upload-target'
import type { ActionFacts, AciraTool } from '../contracts'
import { baseFacts, delay, err, makeGate, ok, requirePage, toToolErr } from './common'

const schema = z
  .object({
    tab: z.string().optional().describe('Tab id. Optional when the task has one tab.'),
  })
  .strict()

export const dismissConsentTool: AciraTool<z.infer<typeof schema>> = {
  name: 'dismiss_consent',
  description:
    'Decline the cookie / consent banner on the page with its "Reject all" / "Only necessary" choice (OneTrust, Cookiebot, Didomi, Quantcast, TrustArc, Usercentrics, Google and most other banners). It never accepts. Acira normally does this by itself when a page with such a banner loads; call it only if a banner is still covering the page (the result of navigate / snapshot says consentBanner).',
  inputSchema: schema,
  effect: 'write',
  async facts(ctx, args): Promise<ActionFacts> {
    const { tab, page } = await requirePage(ctx, args.tab)
    const button = await findConsentButton(page)
    if (!button) throw new CdpToolError('element_not_found', 'No cookie banner with a reject / necessary-only choice is showing on this page.')
    const documentId = page.observer.currentScope?.documentId
    const target = await describeUploadTarget(button, 'consent', documentId)
    return { ...baseFacts('dismiss_consent', 'click', 'write', tab), target }
  },
  async run(ctx, args, facts) {
    const { gate, writes } = makeGate(ctx.signal)
    try {
      const { tab, page } = await requirePage(ctx, args.tab)
      const button = await findConsentButton(page)
      if (!button) return err('element_not_found', 'The cookie banner is no longer showing.')
      // The click goes to exactly the element that was classified (and approved, if it came to that).
      if (facts.target && button.backendNodeId !== facts.target.backendNodeId) {
        return err('target_changed', 'The cookie banner changed before it was dismissed; nothing was clicked.')
      }
      await page.input.clickResolved({ session: button.session, backendNodeId: button.backendNodeId }, { gate })
      await delay(450, ctx.signal)
      const after = await detectConsent(page)
      const stillShowing = Boolean(after?.present && after.label)
      return ok(
        {
          text: stillShowing
            ? `Clicked the cookie banner's "${button.label}" choice (${button.cmp}), but a consent banner still seems to be showing: take a snapshot.`
            : `Declined the cookie banner (${button.cmp}: "${button.label}"). The page content is no longer covered by it; take a fresh snapshot before acting.`,
          tab: tab.tabId,
          cmp: button.cmp,
          dismissed: !stillShowing,
        },
        'done',
      )
    } catch (error) {
      return toToolErr(error, { writes: writes() })
    }
  },
}
