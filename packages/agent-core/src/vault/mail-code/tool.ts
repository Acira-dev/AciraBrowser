// SPDX-License-Identifier: AGPL-3.0-only
// fill_mailed_code: the page asks for a one-time code that the SITE e-mailed the person (sign in, sign up, e-mail verification). The vault reads the newest matching mail in the
// person's own webmail and types the code itself. The model passes only the field refs: it never sees the mail, the sender's text or the code, not in this call, not in the page
// afterwards (the fields are masked like password fields and the page is withheld from capture), not in any log. A SEPARATE trusted action class (`mail_code_fill`): the
// "Type passwords or codes: Block" floor stays exactly as it is for the model.
//
// This file decides only what can be decided BEFORE the mail is read (the switch, the person's request, the page and its kind, the code field, rate limits) and asks the shell.
// The shell reads the mail and decides by match.ts; its answer is a fixed sentence, never mail text.

import { z } from 'zod'
import { CdpToolError } from '../../cdp/errors'
import { pageNotHttps } from '../../cdp/page-security'
import type { AciraTool, ActionFacts, TabInfo, TargetFacts, ToolContext, VaultFillRequest } from '../../contracts'
import { sensitiveCategoryOfUrl } from '../../policy/sensitive-sites'
import { baseFacts, err, ok, requirePage, requireTab, toToolErr } from '../../tools/common'
import { resolveTargetFacts } from '../../tools/facts'
import { addWithheldFields } from '../withhold'
import { pageHost, siteOfHost } from './domains'
import { classifyPageKind } from './kind'
import { refusalText } from './match'
import { signInIntent } from './signin-intent'
import { attemptAllowed, codeAskedAt, mailCodesEnabled, noteAttempt, noteCodeAsked } from './state'

const REF = z.string().regex(/^e\d+$/, 'refs look like e12 (from the snapshot)')

const schema = z
  .object({
    tab: z.string().optional().describe('Tab id from the tabs tool. Optional when the task has exactly one tab.'),
    codeRefs: z.array(REF).min(1).max(8).describe('Ref of the one-time-code field, or (a code split over single-digit boxes) the refs of every box in order.'),
  })
  .strict()

type Args = z.infer<typeof schema>

const OTP_TYPES = new Set(['text', 'tel', 'number', 'password', '', 'search'])
/** When the page's code field was not noted by the snapshot step, a mail up to this much older than the call still counts. */
const FALLBACK_LOOKBACK_MS = 45_000

function originOfUrl(url: string | undefined): string | undefined {
  try {
    const u = new URL(url ?? '')
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : undefined
  } catch {
    return undefined
  }
}

const stripFragment = (url: string): string => (url.includes('#') ? url.slice(0, url.indexOf('#')) : url)

function sameTarget(a: TargetFacts, b: TargetFacts): boolean {
  return a.backendNodeId === b.backendNodeId && (a.documentId ?? '') === (b.documentId ?? '') && (a.frameId ?? '') === (b.frameId ?? '')
}

/** The page's own words about the code screen: the tab title and the code fields' names and labels. Page text: used only as input to the kind rules, never shown, never returned. */
function pageContextOf(tab: TabInfo, targets: readonly TargetFacts[]): string {
  const parts = [tab.title]
  for (const t of targets) {
    parts.push(t.name)
    const attrs = (t.attrs ?? {}) as Record<string, unknown>
    for (const key of ['ariaLabel', 'placeholder', 'nameAttr', 'id']) if (typeof attrs[key] === 'string') parts.push(attrs[key] as string)
  }
  return parts.filter(Boolean).join(' | ').slice(0, 600)
}

async function notHttpsFact(ctx: ToolContext, tabId: string): Promise<{ pageNotHttps?: true }> {
  try {
    const { page } = await requirePage(ctx, tabId)
    return (await pageNotHttps(page)) === true ? { pageNotHttps: true } : {}
  } catch {
    return {}
  }
}

export const fillMailedCodeTool: AciraTool<Args, { filled: true; text: string }> = {
  name: 'fill_mailed_code',
  description:
    'The page asks for a one-time code that THE SITE JUST E-MAILED to the user (sign in, sign up or e-mail verification, for an account action the user asked for). Pass the ref of the code field, or the refs of every digit box in order. Acira\'s vault reads the newest matching mail in the user\'s own webmail and types the code itself: you never see the mail or the code, and the field stays masked. It does NOT click Verify/Continue: do that as a separate step. Only after the page really shows the code field and the site said it sent a code. It never works for payments, transfers, password / e-mail / phone / recovery / 2-step changes or banking, health and government sites. If it says to enter the code yourself, call request_user_help (kind "2fa") and let the user type it. Codes from an authenticator app are filled with fill_saved_totp instead.',
  inputSchema: schema,
  effect: 'write',
  enabled: () => mailCodesEnabled(),
  async facts(ctx, args): Promise<ActionFacts> {
    if (!mailCodesEnabled()) throw new CdpToolError('blocked_by_policy', 'Filling codes from the mail is switched off. Call request_user_help so the user can type the code.')
    const tab = await requireTab(ctx, args.tab)
    const url = tab.url
    const site = siteOfHost(pageHost(url))
    if (!site) throw new CdpToolError('blocked_by_policy', 'Codes from the mail are only filled on a website with a normal address. Call request_user_help.')
    if (sensitiveCategoryOfUrl(url)) throw new CdpToolError('blocked_by_policy', refusalText('sensitive_site', site) + ' Call request_user_help.')
    // the account action must be the person's: they asked to sign in or sign up (their own words, in this run)
    if (!signInIntent(ctx.userMessages?.() ?? [])) throw new CdpToolError('blocked_by_policy', 'The user did not ask to sign in or sign up in this task, so codes are not filled from the mail. Call request_user_help.')
    const topOrigin = originOfUrl(url)
    const targets: TargetFacts[] = []
    for (const ref of args.codeRefs) {
      const target = await resolveTargetFacts(ctx, tab.tabId, ref)
      if (target.tagName !== 'input' || !OTP_TYPES.has(target.inputType ?? '') || target.isPaymentField === true || target.isOtpField !== true) {
        throw new CdpToolError('invalid_args', `Ref ${ref} is not a one-time-code field. Pass the ref of the code box from a fresh snapshot.`)
      }
      const frameOrigin = originOfUrl(target.frameUrl)
      if (frameOrigin && topOrigin && frameOrigin !== topOrigin) throw new CdpToolError('blocked_by_policy', 'Codes are only typed on the main page, not inside an embedded frame. Call request_user_help.')
      targets.push(target)
    }
    const kind = classifyPageKind(url, pageContextOf(tab, targets))
    if (!kind.ok) throw new CdpToolError('blocked_by_policy', refusalText('page_kind', site) + ' Call request_user_help.')
    const gate = attemptAllowed(ctx.runId, url)
    if (gate !== 'ok') {
      throw new CdpToolError('blocked_by_policy', gate === 'too_soon' ? 'A code was just asked for here. Wait a few seconds for the mail, or call request_user_help.' : 'Acira already tried several codes on this site in this task, so the next one stays with the user. Call request_user_help.')
    }
    noteCodeAsked(ctx.runId, tab.tabId, url, Date.now() - FALLBACK_LOOKBACK_MS)
    return {
      ...baseFacts('fill_mailed_code', 'vault_fill', 'write', tab),
      ...(await notHttpsFact(ctx, tab.tabId)),
      target: targets[0]!,
      fields: targets.map((target) => ({ target, text: '' })),
      vault: { itemId: 'mail-code', revision: 0, kind: 'login', label: `${site} (the code it e-mailed you)`, part: 'mailcode' },
    }
  },
  async run(ctx, args, facts: ActionFacts) {
    let started = false
    try {
      const approved = facts.vault
      const tabId = facts.tabId
      const profileId = facts.profileId
      if (!approved || !tabId || !profileId || !facts.fields?.length) return err('internal', 'fill_mailed_code: facts are incomplete.')
      if (!mailCodesEnabled()) return err('blocked_by_policy', 'Filling codes from the mail was switched off. Nothing was typed.')
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before the vault typed anything.')
      const tab = await requireTab(ctx, tabId)
      if (originOfUrl(tab.url) !== facts.origin || stripFragment(tab.url) !== stripFragment(facts.url ?? tab.url)) return err('target_changed', 'The page changed after you were asked. Nothing was typed.')
      if (args.codeRefs.length !== facts.fields.length) return err('target_changed', 'The code fields changed after you were asked. Nothing was typed.')
      const fields: VaultFillRequest['fields'] = []
      const nowTargets: TargetFacts[] = []
      for (const [i, ref] of args.codeRefs.entries()) {
        const now = await resolveTargetFacts(ctx, tabId, ref)
        const approvedTarget = facts.fields[i]!.target
        if (!sameTarget(now, approvedTarget)) return err('target_changed', 'A code field moved or was replaced after you were asked. Nothing was typed.')
        fields.push({ target: approvedTarget, part: 'mailcode' })
        nowTargets.push(now)
      }
      const site = siteOfHost(pageHost(tab.url))
      const asked = codeAskedAt(ctx.runId, tabId, tab.url) ?? Date.now() - FALLBACK_LOOKBACK_MS
      noteAttempt(ctx.runId, tab.url)
      const request: VaultFillRequest = {
        runId: ctx.runId,
        tabId,
        profileId,
        fields,
        mail: { askedAtMs: asked, context: pageContextOf(tab, nowTargets) },
        display: `Fill the sign-in code ${site} e-mailed you`,
      }
      started = true
      let result
      try {
        result = await ctx.host.vault.fill(request, ctx.signal)
      } finally {
        // the page is withheld from capture after any typing: remember which fields so the approval screenshot can cover exactly them (refs and node ids only, never a value)
        try {
          addWithheldFields(tabId, fields.map((f) => ({ ref: f.target.ref, ...(typeof f.target.backendNodeId === 'number' ? { backendNodeId: f.target.backendNodeId } : {}), ...(f.target.frameId ? { frameId: f.target.frameId } : {}) })))
        } catch {
          /* a registry problem never changes the fill's outcome */
        }
      }
      if (!result.ok) return result
      return ok({ filled: true as const, text: 'The vault filled the sign-in code from the user\'s mail (you never see it). Click the verify / continue button as a separate step.' }, result.delivery)
    } catch (error) {
      return toToolErr(error, { writes: started ? 1 : 0 })
    }
  },
}
