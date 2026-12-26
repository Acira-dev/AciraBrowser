// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE controls 2 + 3: the provider the rule lattice asks (policy/managed-floor.ts). It joins the organisation's managed policy (sites, action classes, the highest mode) and the circuit
// breakers (a limit tripped) into verdicts that can only make an action stricter. Rule ids: `managed.site_block`, `managed.site_allow`, `managed.action_block`, `managed.action_ask`,
// `managed.unusable` (the policy file cannot be trusted), `limit.<name>` (the person's own limit: Ask) and `managed.limit.<name>` (an organisation's limit: Block).

import type { ActionClass } from '../contracts'
import type { ActionWhere, FloorHit, ManagedFloorProvider } from '../policy/managed-floor'
import type { Breakers } from './breakers'
import { hostOfSite } from './managed-policy'
import { deliveryKey } from '../policy/site-identity'
import type { Masker } from './masker'
import type { ManagedPolicyService } from './managed-policy'

const NAV_LIKE: ReadonlySet<ActionClass> = new Set<ActionClass>(['navigate', 'nav_new_origin', 'nav_with_data', 'private_network', 'blocked_scheme', 'tab_open', 'file_download'])
const VAULT_FILL: ReadonlySet<ActionClass> = new Set<ActionClass>(['credential_fill', 'card_fill', 'mail_code_fill'])
const isWeb = (o: string): boolean => /^https?:\/\//i.test(o)
/** R101 SHIP2 (RED2): the shared-host-aware site key of a host (undefined for an IP address or a dotless name such as localhost: those keep the plain host / subdomain comparison). */
/** R101 finishc (REVIEW8 MS-1..3, RULED 29 Nov 2026): the mask compares by the product's delivery identity again (the exact host on a tenant / user-content platform), as before c4580f19. */
const sameSiteKey = (h: string): string | undefined => (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h) || h.includes(':') || !h.includes('.') ? undefined : deliveryKey(h) || undefined)

export function createFloorProvider(managed: ManagedPolicyService, breakers: Pick<Breakers, 'trip'>, mask?: { masker: () => Masker | undefined; userGave: (runId: string, value: string) => boolean }): ManagedFloorProvider {
  const block = (ruleId: string): FloorHit => ({ decision: 'block', ruleId, reasonTpl: `why.${ruleId.replace(/^managed\./, 'managed_')}` })
  return {
    postureCeiling: () => managed.modeCeiling(),
    floorFor(cc: ActionClass, where: ActionWhere): FloorHit | undefined {
      if (managed.snapshot().failClosed) return block('managed.unusable')
      const web = (xs: readonly string[]): string[] => xs.filter(isWeb)
      // a blocked site is blocked for everything the agent does there, and for going there
      if ([...web(where.page), ...web(where.dest)].some((o) => managed.siteBlocked(o))) return block('managed.site_block')
      // an allow-list: an action on a page that is off the list is blocked, except a navigation to a site that is on it (so the agent can leave); a navigation off the list is blocked
      const dests = web(where.dest)
      const pages = web(where.page)
      if (NAV_LIKE.has(cc) && dests.length) {
        if (dests.some((o) => managed.siteOffAllowList(o))) return block('managed.site_allow')
      } else if (pages.some((o) => managed.siteOffAllowList(o)) || dests.some((o) => managed.siteOffAllowList(o))) return block('managed.site_allow')
      // an organisation that does not let the agent use the vault: a vault fill (saved login, card, mailed code or link) is blocked, whatever the person's own switches say
      if (managed.managedSetting('vault.agent') === false && VAULT_FILL.has(cc)) return { decision: 'block', ruleId: 'managed.vault_agent', reasonTpl: 'why.managed_action_block' }
      const f = managed.actionFloor(cc)
      if (f) return { decision: f, ruleId: `managed.action_${f}`, reasonTpl: `why.managed_action_${f}` }
      return undefined
    },
    maskFlowFor(runId, texts, where) {
      const m = mask?.masker()
      if (!m) return undefined
      const here = [...where.page, ...where.dest].map((o) => hostOfSite(o)).filter(Boolean)
      // R101 SHIP2 (RED2): the product's shared-host-aware site identity (public-suffix list incl. private suffixes: github.io, blogspot.com ...), the one the plan card uses; an IP address or localhost has no registrable domain and keeps the plain host / subdomain comparison
      const sameSite = (a: string, b: string): boolean => {
        if (a === b) return true
        const ka = sameSiteKey(a)
        const kb = sameSiteKey(b)
        return ka !== undefined && kb !== undefined ? ka === kb : a.endsWith(`.${b}`) || b.endsWith(`.${a}`)
      }
      for (const e of m.find(texts)) {
        if (e.user && mask!.userGave(runId, e.value)) continue // the person wrote it themselves: they said where it goes
        if (e.hosts.size > 0 && here.length > 0 && here.every((h) => [...e.hosts].some((src) => sameSite(h, src)))) continue // back on the site it was read from
        return { decision: 'ask', ruleId: 'mask.flow', reasonTpl: 'why.other_site_value' }
      }
      return undefined
    },
    limitFor(runId: string, cc: ActionClass): FloorHit | undefined {
      const t = breakers.trip(runId, cc)
      return t ? { decision: t.decision, ruleId: t.ruleId, reasonTpl: t.reasonTpl } : undefined
    },
  }
}
