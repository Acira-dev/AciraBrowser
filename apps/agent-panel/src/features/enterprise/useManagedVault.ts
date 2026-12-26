// SPDX-License-Identifier: AGPL-3.0-only
// What the organisation fixed for the vault (Settings > Vault shows those rows locked, "Set by your organisation"). null while unknown or when nothing is fixed: the person's own choice applies.
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { ENT_CHANGED } from './PausedBar'

export interface ManagedVault { agent: boolean | null; mailCodes: boolean | null; links: boolean | null; cardLimitMinor: number | null }

export function useManagedVault(): ManagedVault | null {
  const [rows, setRows] = useState<ManagedVault | null>(null)
  useEffect(() => {
    let alive = true
    const load = (): void => {
      ipc().invoke<{ managed?: { locked?: { vaultRows?: ManagedVault } } }>('enterprise.status', {}).then((s) => alive && setRows(s?.managed?.locked?.vaultRows ?? null), () => undefined)
    }
    load()
    window.addEventListener(ENT_CHANGED, load)
    return () => { alive = false; window.removeEventListener(ENT_CHANGED, load) }
  }, [])
  return rows
}
