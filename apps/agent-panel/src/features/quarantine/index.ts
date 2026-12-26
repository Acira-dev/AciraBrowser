// SPDX-License-Identifier: AGPL-3.0-only
// Stream D panel feature (quarantine): inline lines for `quarantine.opened` / `quarantine.decided`, the details
// sheet, the "Why you are asked" row for approvals raised by a case, and "Make this a rule" with a backtest preview.
// See src/app/registry.ts for the slots.
import type { PanelFeature } from '../../app/registry'
import { QuarantineApprovalExtra, WhyAskedRow } from './QuarantineDetails'
import { QuarantineDecided, QuarantineOpened } from './QuarantineLine'

export const feature: PanelFeature = {
  eventRenderers: { 'quarantine.opened': QuarantineOpened, 'quarantine.decided': QuarantineDecided },
  WhyAskedRow,
  approvalExtras: QuarantineApprovalExtra,
}

export { MakeRuleButton, QuarantineDetails, WhyAskedRow } from './QuarantineDetails'
export { QuarantineDecided, QuarantineOpened } from './QuarantineLine'
export * from './model'
