// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE x the vault: what an organisation fixed (managed policy `vault.*`) reaches the vault's switches and the card guard. Only the STRICTER side counts: a managed OFF beats the person's ON
// (Settings > Vault shows the row locked), a managed "on" is never used to switch a feature on for the person, and a managed card limit only ever lowers the person's own (the minimum of the two).
import { configureManagedCardGuard } from '../vault/card-guard-run'
import { configureManagedMailCodes } from '../vault/mail-code/state'
import { configureManagedMailLinks } from '../vault/mail-link/state'
import type { ManagedPolicyService } from './managed-policy'

type Source = () => Pick<ManagedPolicyService, 'managedSetting'> | undefined

export function wireManagedVault(source: Source): void {
  configureManagedMailCodes(() => (source()?.managedSetting('vault.mailCodes') === false ? false : undefined))
  configureManagedMailLinks(() => (source()?.managedSetting('vault.links') === false ? false : undefined))
  configureManagedCardGuard(() => {
    const v = source()?.managedSetting('vault.cardLimitMinor')
    return typeof v === 'number' && v > 0 ? { perPurchaseMinor: v } : undefined
  })
}
