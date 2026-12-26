// SPDX-License-Identifier: AGPL-3.0-only
// Stream P panel feature (Acira Cloud account): Settings > Plan & usage, and the "Use your Acira account" card of first-run
// Connect AI (`accountConnect` slot). See src/app/registry.ts for the slots.
import type { PanelFeature } from '../../app/registry'
import { AccountConnect } from './AccountConnect'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: [{
    id: 'plan',
    title: tr("pn.registry.planUsage"),
    description: tr("pn.account.yourPlanAndWhatIt"),
    order: 0,
    Component: PlanSection,
  }, {
    // PLANS (24 Dec 2026): Settings › Your AI › Plans, the page every "See plans" opens
    id: 'plans',
    title: tr("aciraSettings.plans"),
    description: tr("aciraSettings.lede.plans"),
    order: 0,
    Component: PlansPage,
  }],
  accountConnect: AccountConnect,
}

export { AccountConnect } from './AccountConnect'
export { CreditsMeter } from './CreditsMeter'
export { OfflineBanner, PlanBody, PlanSection } from './PlanSection'
export { PlansBody, PlansPage } from './PlansPage'
export { SignInForm } from './SignInForm'
export { ConsentBox, LegalFooter } from './legal'
export { useOfferText } from './useOffer'
export { accountApi } from './api'
export { useAccount } from './useAccount'
export * from './model'
export * from './billing'
