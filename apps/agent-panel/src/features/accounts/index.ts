// SPDX-License-Identifier: AGPL-3.0-only
// Stream E panel feature (cross-profile accounts): consent card (`grant.requested`), the account badge used on every
// step / card / status line, and Settings > Account access. See src/app/registry.ts for the slots.
import type { PanelFeature } from '../../app/registry'
import { ConsentEvent } from './ConsentEvent'
import { AccountsSettings } from './AccountsSettings'
import { GrantsList } from './GrantsList'
import { ProfileBadge } from './ProfileBadge'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'accounts',
    title: tr("pn.registry.accountAccess"),
    get description() { return tr("pn.accounts.yourAccountsTheirOwnRules") }, // worded when shown, not when this file loads: the AI the chat uses is the actor (i18n setAiName)
    Component: AccountsSettings,
  },
  eventRenderers: { 'grant.requested': ConsentEvent },
  ProfileBadge,
}

export { AccountsSettings } from './AccountsSettings'
export { AddAccountCard } from './AddAccountCard'
export { ConsentCard } from './ConsentCard'
export { GrantsList } from './GrantsList'
export { ProfileBadge } from './ProfileBadge'
export * from './model'
