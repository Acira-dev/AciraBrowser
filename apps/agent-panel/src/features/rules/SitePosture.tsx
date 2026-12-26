// SPDX-License-Identifier: AGPL-3.0-only
// S2: the one-tap site posture chip (composer chip row, via the registry's composerChips slot). Shows what Acira may do on the site
// of the current tab: Allowed / Ask first / Blocked / Sensitive. One tap opens the effective rules for this site: every kind of action
// with its answer and where the answer comes from (Acira safety floor, Acira default, your rule, sensitive-site pack), plus the pack
// switch for the relaxable packs (health, government). The answer comes from main's dry run of the real policy engine (rules.explain);
// nothing about the site leaves the computer.
import type { ActionClass, Decision } from '@contracts'
import { Lock, ShieldAlert } from '@/ui/icons'
import { Item } from '@browser/features/agent-ui/Parts'
import { useEffect, useRef, useState } from 'react'
import { ipc, seenOnce } from '../../ipc/client'
import { actionTitle } from '../../run/labels'
import { activeTab, openSettings, useApp } from '../../state/app'
import { Popover } from '../../ui/Popover'
import { punyHost } from '../../ui/safeText'
import { DECISION_WORD } from './model'

import { tr, trRich } from '../../ui/tr'
export interface EffectiveRowView {
  actionClass: ActionClass
  decision: Decision
  locked: boolean
  ruleIds: string[]
  reasonTpl: string
  layer: 'floor' | 'default' | 'saved' | 'sensitive' | 'read_only'
}

export interface SiteExplanationView {
  ok: boolean
  origin: string
  posture: 'allowed' | 'ask' | 'blocked' | 'sensitive' | 'read_only'
  sensitive?: { category: string; label: string; relaxable: boolean; relaxed: boolean; via: string }
  rows: EffectiveRowView[]
  savedRuleIds: string[]
}

export const POSTURE_WORD: Record<SiteExplanationView['posture'], string> = { allowed: tr("al.d.allowed"), ask: tr("setup.care.askFirst"), blocked: tr("al.d.blocked"), sensitive: tr("rec.sensitive"), read_only: tr("rl.f.readOnly") }
const LAYER_WORD: Record<EffectiveRowView['layer'], string> = { floor: tr("pn.rules.SitePosture.aciraSafetyFloor"), default: tr("pn.rules.model.aciraDefault"), saved: tr('pn.activity.model.yourRule'), sensitive: tr('pn.rules.SitePosture.sensitivePack'), read_only: tr("pn.rules.SitePosture.readOnlySiteYourRule") }

function originOfUrl(url: string | undefined): string | undefined {
  try {
    const u = new URL(url ?? '')
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : undefined
  } catch {
    return undefined
  }
}

export async function explainSite(origin: string): Promise<SiteExplanationView | undefined> {
  try {
    const r = await ipc().invoke<SiteExplanationView | { ok: false }>('rules.explain', { origin })
    return r && r.ok && Array.isArray((r as SiteExplanationView).rows) ? (r as SiteExplanationView) : undefined
  } catch {
    return undefined
  }
}

export function SitePostureChip(_props: { chatId: string }) {
  const tab = useApp(activeTab)
  const origin = originOfUrl(tab?.url)
  const [view, setView] = useState<SiteExplanationView | undefined>()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)

  const load = async (o: string | undefined) => {
    if (!o) return setView(undefined)
    setView(await explainSite(o))
  }
  // 25 Dec 2026: a page that has never been on screen (the chat's view made ahead of the press, panel.cjs warm) asks about no site: measured, this question reached the person's AI
  // 2 s after the page loaded. It is asked when the page is first shown, for the site in front then, never for one that was left meanwhile; once shown, it is asked as always.
  useEffect(() => {
    let live = true
    void seenOnce().then(() => { if (live) void load(origin) })
    return () => { live = false }
  }, [origin])

  if (!origin || !view) return null
  const host = punyHost(origin)

  const toggleRelax = async (relaxed: boolean) => {
    if (!view.sensitive) return
    setBusy(true)
    try {
      await ipc().invoke('rules.sensitive', { category: view.sensitive.category, relaxed })
      await load(origin)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Item
        ref={trigger}
        more
        icon="globe"
        value={POSTURE_WORD[view.posture]} // Q-UX: a long host is what gets cut off, never the decision
        data-testid="site-posture"
        data-posture={view.posture}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={tr("pn.rules.SitePosture.whatAciraMayDoOn", { host: host })}
        onClick={() => {
          setOpen((o) => !o)
          if (!open) void load(origin)
        }}
      >
        {host}
      </Item>
      <Popover open={open} onClose={() => setOpen(false)} triggerRef={trigger} label={tr("pn.rules.SitePosture.rulesOn", { host: host })} className="ap-pop--wide ap-pop--end" align="end">
        <div className="rl-posture" data-testid="site-posture-panel">
          <p className="rl-posture__head"><strong>{host}</strong> · {POSTURE_WORD[view.posture]}</p>
          {view.sensitive && (
            <div className="rl-posture__pack" data-testid="site-posture-pack">
              <p>
                {trRich("pn.rules.SitePosture.aciraAlwaysAsksBeforeSubmitting", { shieldAlert: <ShieldAlert size={12} aria-hidden />, label: view.sensitive.label, off: view.sensitive.relaxed ? ' (You turned this off.)' : '' })}</p>
              {view.sensitive.relaxable ? (
                <button type="button" className="ap-link-btn" disabled={busy} onClick={() => void toggleRelax(!view.sensitive!.relaxed)}>
                  {view.sensitive.relaxed ? tr("pn.rules.SitePosture.turnThisSafetyPackBack") : tr("pn.rules.SitePosture.useMyNormalRulesHere")}
                </button>
              ) : (
                <p className="ap-muted"><Lock size={11} aria-hidden /> {tr("pn.rules.SitePosture.thisSafetyPackCannotBe")}</p>
              )}
            </div>
          )}
          <table className="rl-posture__rows">
            <tbody>
              {view.rows.map((r) => (
                <tr key={r.actionClass} data-class={r.actionClass} data-decision={r.decision}>
                  <th scope="row">{actionTitle(r.actionClass)}</th>
                  <td>
                    {DECISION_WORD[r.decision]}
                    {r.locked ? <Lock size={10} aria-label={tr("transfer.file.locked")} /> : null}
                  </td>
                  <td className="ap-muted">{LAYER_WORD[r.layer]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="ap-link-btn" onClick={() => { setOpen(false); openSettings('rules') }}>
            {view.savedRuleIds.length ? tr("pn.rules.SitePosture.yourCountPluralOneRule", { count: view.savedRuleIds.length }) : tr("pn.rules.SitePosture.addARuleForThis")}
          </button>
        </div>
      </Popover>
    </>
  )
}
