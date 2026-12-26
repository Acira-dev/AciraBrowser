// SPDX-License-Identifier: AGPL-3.0-only
// The two model-facing tools of stream E (registered with R's ToolRegistry):
//   request_profile_access  raises a consent card for another account; it can never grant. Refused with no card once
//                           the run saw an injection tripwire. "No such account" and "user said no" look identical.
//   open_account_tab        opens a background tab in a GRANTED account by label ('A' home, 'B', ...). Unknown labels,
//                           ungranted, expired, revoked and restricted accounts all return the same account_not_granted.
// The model only ever handles labels. It never sees a profile id, an email or a list of profiles.

import { z } from 'zod'
import type { ActionFacts, AciraTool, Delivery, ToolErr, ToolOk, ToolResult } from '../contracts'
import { originOf } from './sites'
import type { ProfileService } from './service'
import { ACCOUNT_NOT_GRANTED_MESSAGE } from './templates'

const ok = <T,>(data: T, delivery: Delivery = 'done'): ToolOk<T> => ({ ok: true, delivery, data })
const err = (code: ToolErr['code'], message: string, delivery: Delivery = 'not_sent'): ToolErr => ({ ok: false, delivery, code, message, retryable: false })

const requestSchema = z
  .object({
    account_hint: z.string().min(1).max(120).describe('Which account the user means (its name or email as the user wrote it).'),
    sites: z.array(z.string().min(1).max(200)).min(1).max(5).describe('Sites you need in that account, e.g. "mail.google.com".'),
    ops: z.array(z.enum(['read', 'interact', 'commit', 'login_fill'])).max(4).optional().describe('What you need: read pages, click and type, commit (send/pay/delete still ask), sign in with a saved login. Default: read.'),
    reason: z.string().max(300).optional().describe('One short sentence for the user.'),
  })
  .strict()

const openSchema = z
  .object({
    account: z.string().min(1).max(64).describe('Account label from "Accounts in this task", e.g. "B".'),
    url: z.string().min(1).max(4096).optional().describe('http(s) URL to open in that account (must be inside the sites the user allowed). Optional: leave it out, or give a path like "/inbox", to open the allowed site itself.'),
  })
  .strict()

type RequestArgs = z.infer<typeof requestSchema>
type OpenArgs = z.infer<typeof openSchema>

export function createProfileTools(svc: ProfileService): AciraTool[] {
  const requestProfileAccess: AciraTool<RequestArgs, { granted: boolean; account?: string; sites?: string[]; ops?: string[]; expires_in_minutes?: number; note?: string }> = {
    name: 'request_profile_access',
    description:
      'Ask the user to let you work in another signed-in account (another browser profile) for this task. Use it only when the task needs another account. ' +
      'The user sees a consent card and decides; you get access only if they allow it, and only for the sites and actions they approve. ' +
      'Access ends when the task ends or sooner.',
    inputSchema: requestSchema,
    effect: 'read',
    async facts(): Promise<ActionFacts> {
      return { tool: 'request_profile_access', kind: 'meta', effect: 'read' }
    },
    async run(ctx, args): Promise<ToolResult<{ granted: boolean; account?: string; sites?: string[]; ops?: string[]; expires_in_minutes?: number; note?: string }>> {
      const parsed = requestSchema.safeParse(args)
      if (!parsed.success) return err('invalid_args', 'Invalid arguments for request_profile_access.')
      const a = parsed.data
      const outcome = await svc.requestAccess(ctx.runId, { accountHint: a.account_hint, sites: a.sites, ops: a.ops ?? ['read'], reason: a.reason }, ctx.signal, ctx.workerId)
      if (outcome.granted) {
        return ok({
          granted: true,
          account: outcome.ref.label,
          sites: outcome.grant.sites,
          ops: outcome.grant.ops,
          expires_in_minutes: Math.max(1, Math.round((outcome.grant.expiresAt - svc.now()) / 60000)),
        })
      }
      if (outcome.reason === 'blocked') {
        return err('blocked_by_policy', 'Access to another account is not available in this chat any more, because of what a page did (it tried to give instructions). Do not ask again. Tell the user what you need and that they can start a new chat or grant the account themselves in Settings.')
      }
      if (outcome.reason === 'limit') return err('blocked_by_policy', 'Too many account requests in this task.')
      // "No such account" and "the user said no" are the same answer on purpose.
      return ok({ granted: false, note: 'No access to another account was given.' }, 'not_sent')
    },
  }

  const openAccountTab: AciraTool<OpenArgs, { tab: string; account: string; url: string }> = {
    name: 'open_account_tab',
    description:
      'Open a new background tab in one of the accounts listed under "Accounts in this task" ([A] is your home account). Use the account label and an http(s) URL inside the allowed sites. ' +
      'Afterwards use the returned tab id with the other tools.',
    inputSchema: openSchema,
    effect: 'write',
    async facts(ctx, args): Promise<ActionFacts> {
      return svc.openTabFacts(ctx, args)
    },
    async run(ctx, args): Promise<ToolResult<{ tab: string; account: string; url: string }>> {
      const parsed = openSchema.safeParse(args)
      if (!parsed.success) return err('invalid_args', 'Invalid arguments for open_account_tab.')
      const { account } = parsed.data
      const url = svc.resolveOpenUrl(ctx.runId, account, parsed.data.url)
      if (!url) return err('invalid_args', 'Say which page to open in that account (an address inside the sites the user allowed).')
      const origin = originOf(url)
      if (!origin) return err('invalid_args', 'Only http and https addresses can be opened.')
      const home = svc.homeProfileId(ctx.runId)
      if (!home) return err('run_not_running', 'This task is not running.')
      await svc.accounts.refresh()
      const acc = svc.resolveAccount(ctx.runId, account)
      if (!acc || svc.accounts.isRestricted(acc.ref.profileId)) return svc.notGrantedError()
      const profileId = acc.ref.profileId

      let grantId: string | undefined
      if (profileId !== home) {
        const c = svc.grants.check({ tabProfileId: profileId, homeProfileId: home, origin, op: 'read', runId: ctx.runId, now: svc.now() })
        if (!c.ok || !c.grantId) return svc.notGrantedError()
        grantId = c.grantId
        const grant = svc.grants.get(grantId)
        if (!grant) return svc.notGrantedError()
        if (svc.claims.countForGrant(grantId) >= grant.maxTabs) return err('budget_exceeded', 'Too many tabs are open in that account. Close one first.')
      }

      const tab = await svc.deps.host.openTab({ url, profileId, background: true })
      // The reducer falls back to the ACTIVE profile for an unknown profile id (verified in S-2c): never trust, check.
      if (tab.profileId !== profileId) {
        await svc.deps.host.closeTab(tab.tabId).catch(() => undefined)
        return err('internal', 'The account tab could not be opened.')
      }
      if (grantId && !svc.grants.isLive(grantId, svc.now())) {
        await svc.deps.host.closeTab(tab.tabId).catch(() => undefined)
        return err('grant_revoked', 'Your access to that account ended.')
      }
      if (grantId) svc.claims.add({ tabId: tab.tabId, profileId, runId: ctx.runId, workerId: ctx.workerId, grantId })
      ctx.claimTab(tab.tabId, 'owned')
      await svc.deps.host.setWorkingIndicator(tab.tabId, { mode: 'working', account: acc.ref }).catch(() => undefined)
      if (grantId) svc.grants.markUsed(grantId, ctx.runId)
      return ok({ tab: tab.tabId, account: acc.ref.label, url: tab.url || url })
    },
  }

  return [requestProfileAccess as AciraTool, openAccountTab as AciraTool]
}

export { ACCOUNT_NOT_GRANTED_MESSAGE }
