// SPDX-License-Identifier: AGPL-3.0-only
// open_mailed_link: the page says it e-mailed the person a SIGN-IN LINK (a "magic link"). The vault finds that one mail in the person's own webmail, checks where the link goes
// (the asking site itself, or the mail provider's click tracking that ENDS on the site, followed by the trusted layer with no cookies), and opens it in THIS tab itself. The model passes
// nothing but the tab: it never sees the mail, the link, its token or the page the link was in. What it gets back is {opened:true} and the link's origin and path with the query and
// the fragment hidden; or one plain refusal. The same trusted action class as mail codes (`mail_code_fill`: one per-site grant, "Allow once / Always on this site", the sign-in list
// with its end date), a SEPARATE switch (`mailLinks`, off by default).
// This file decides only what can be decided BEFORE the mail is read; the shell reads the mail and decides by match.ts.

import { z } from 'zod'
import { CdpToolError } from '../../cdp/errors'
import { pageNotHttps } from '../../cdp/page-security'
import type { AciraTool, ActionFacts, TabInfo, ToolContext, VaultFillRequest } from '../../contracts'
import { sensitiveCategoryOfUrl } from '../../policy/sensitive-sites'
import { baseFacts, err, ok, requirePage, requireTab, toToolErr } from '../../tools/common'
import { pageHost, siteOfHost } from '../mail-code/domains'
import { classifyPageKind } from '../mail-code/kind'
import { signInIntent } from '../mail-code/signin-intent'
import { attemptAllowed, codeAskedAt, noteAttempt, noteCodeAsked } from '../mail-code/state'
import { linkRefusalText } from './match'
import { mailLinksEnabled } from './state'

const schema = z
  .object({
    tab: z.string().optional().describe('Tab id from the tabs tool. Optional when the task has exactly one tab.'),
  })
  .strict()

type Args = z.infer<typeof schema>

/** The mail may be a little older than the call (the person's sign-in request was sent a moment before the model asked). */
const LOOKBACK_MS = 90_000

function originOfUrl(url: string | undefined): string | undefined {
  try {
    const u = new URL(url ?? '')
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : undefined
  } catch {
    return undefined
  }
}

const stripFragment = (url: string): string => (url.includes('#') ? url.slice(0, url.indexOf('#')) : url)

/** The page's own words: the tab title. Used only as input to the kind rules, never shown, never returned. */
const pageContextOf = (tab: TabInfo): string => String(tab.title ?? '').slice(0, 300)

async function notHttpsFact(ctx: ToolContext, tabId: string): Promise<{ pageNotHttps?: true }> {
  try {
    const { page } = await requirePage(ctx, tabId)
    return (await pageNotHttps(page)) === true ? { pageNotHttps: true } : {}
  } catch {
    return {}
  }
}

export const openMailedLinkTool: AciraTool<Args, { opened: true; text: string }> = {
  name: 'open_mailed_link',
  description:
    'The site says it just E-MAILED the user a sign-in link ("check your e-mail", "we sent you a magic link"), for a sign-in or sign-up the user asked for. Call it with no arguments after the page says the link was sent. Acira\'s vault finds that one mail in the user\'s own webmail, checks that the link really goes to this site, and opens it in this tab itself: you never see the mail or the link, you only get {opened:true} and the link\'s address without its query. Then read the page to see whether the user is signed in. It never works for payments, transfers, password / e-mail / phone / recovery / 2-step changes, account deletion, device approvals, or banking, health and government sites, and never when the mail has more than one link or the link goes anywhere else. If it says to open the link yourself, call request_user_help and let the user do it.',
  inputSchema: schema,
  effect: 'write',
  enabled: () => mailLinksEnabled(),
  async facts(ctx, args): Promise<ActionFacts> {
    if (!mailLinksEnabled()) throw new CdpToolError('blocked_by_policy', 'Opening sign-in links from the mail is switched off. Call request_user_help so the user can open the link themselves.')
    const tab = await requireTab(ctx, args.tab)
    const url = tab.url
    const site = siteOfHost(pageHost(url))
    if (!site) throw new CdpToolError('blocked_by_policy', 'Sign-in links are only opened for a website with a normal address. Call request_user_help.')
    if (sensitiveCategoryOfUrl(url)) throw new CdpToolError('blocked_by_policy', linkRefusalText('sensitive_site', site) + ' Call request_user_help.')
    // the account action must be the person's: they asked to sign in or sign up (their own words, in this run)
    if (!signInIntent(ctx.userMessages?.() ?? [])) throw new CdpToolError('blocked_by_policy', 'The user did not ask to sign in or sign up in this task, so sign-in links are not opened from the mail. Call request_user_help.')
    const kind = classifyPageKind(url, pageContextOf(tab))
    if (!kind.ok) throw new CdpToolError('blocked_by_policy', linkRefusalText('page_kind', site) + ' Call request_user_help.')
    const gate = attemptAllowed(ctx.runId, url)
    if (gate !== 'ok') {
      throw new CdpToolError('blocked_by_policy', gate === 'too_soon' ? 'A sign-in link was just asked for here. Wait a few seconds for the mail, or call request_user_help.' : 'Acira already tried several links on this site in this task, so the next one stays with the user. Call request_user_help.')
    }
    noteCodeAsked(ctx.runId, tab.tabId, url, Date.now() - LOOKBACK_MS)
    return {
      ...baseFacts('open_mailed_link', 'vault_fill', 'write', tab),
      ...(await notHttpsFact(ctx, tab.tabId)),
      vault: { itemId: 'mail-link', revision: 0, kind: 'login', label: `${site} (the sign-in link it e-mailed you)`, part: 'maillink' },
    }
  },
  async run(ctx, _args, facts: ActionFacts) {
    let started = false
    try {
      const approved = facts.vault
      const tabId = facts.tabId
      const profileId = facts.profileId
      if (!approved || !tabId || !profileId) return err('internal', 'open_mailed_link: facts are incomplete.')
      if (!mailLinksEnabled()) return err('blocked_by_policy', 'Opening sign-in links from the mail was switched off. Nothing was opened.')
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before the vault opened anything.')
      const tab = await requireTab(ctx, tabId)
      if (originOfUrl(tab.url) !== facts.origin || stripFragment(tab.url) !== stripFragment(facts.url ?? tab.url)) return err('target_changed', 'The page changed after you were asked. Nothing was opened.')
      const site = siteOfHost(pageHost(tab.url))
      const asked = codeAskedAt(ctx.runId, tabId, tab.url) ?? Date.now() - LOOKBACK_MS
      noteAttempt(ctx.runId, tab.url)
      const request: VaultFillRequest = {
        runId: ctx.runId,
        tabId,
        profileId,
        fields: [],
        op: 'open_mail_link',
        mail: { askedAtMs: asked, context: pageContextOf(tab) },
        display: `Open the sign-in link ${site} e-mailed you`,
      }
      started = true
      const result = await ctx.host.vault.fill(request, ctx.signal)
      if (!result.ok) return result
      const shown = String(((result.data ?? {}) as { shown?: string }).shown ?? '')
      return ok(
        { opened: true as const, text: `The vault opened the sign-in link from the user's mail in this tab${shown ? ` (${shown})` : ''}. You never see the link itself. Read the page to see whether the user is signed in.` },
        result.delivery,
      )
    } catch (error) {
      return toToolErr(error, { writes: started ? 1 : 0 })
    }
  },
}
