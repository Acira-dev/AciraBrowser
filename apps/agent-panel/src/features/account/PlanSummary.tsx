// SPDX-License-Identifier: AGPL-3.0-only
// PLANS (24 Dec 2026): Plan & usage's way to the Plans page (the plans table that stood here moved there): what the next plan gives in one line, and See plans.
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { openSettings } from '../../state/app'
import { isFreeLike, planNameOf, planStateOf } from './billing'
import { formatCount } from './model'
import type { UseAccount } from './useAccount'
import { tr } from '../../ui/tr'
import { serverFacts } from './serverFacts'
import './account.css'

export function SeePlans({ account }: { account: UseAccount }) {
  const s = account.snapshot
  const state = planStateOf(s)
  const free = isFreeLike(state)
  const next = s.account.plan === 'pro' ? null : free ? 'plus' : 'pro'
  const f = next ? serverFacts(next, s, account.info) : null
  const line = f && next ? f.tasks === undefined ? '' : tr('pn.plans.sum.next', { plan: planNameOf(next), n: formatCount(f.tasks) }) : tr('pn.plans.sum.top', { plan: planNameOf(s.account.plan) })
  return (
    <section className="ap-plan-sum" data-testid="see-plans" aria-label={tr('aciraSettings.plans')}>
      <span className="ap-plan-sum__words"><strong>{tr('aciraSettings.plans')}</strong>{line && <span>{line}</span>}</span>
      <Key className="ap-acc-key" kind={free ? 'main' : 'quiet'} onClick={() => openSettings('plans')}>{tr('pn.gate.seePlans')}</Key>
    </section>
  )
}
