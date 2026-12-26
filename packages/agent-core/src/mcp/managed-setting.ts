// SPDX-License-Identifier: AGPL-3.0-only
// The organisation's settings for connectors (R101 MARKET, wired to the enterprise managed policy in LAND23). The one seam the connector directory reads: by default it
// answers from `enterprise/managed-entry.ts managedSetting(name)` (the signed / machine-folder managed-policy file, `connectors` section). Tests (and a build without the feature)
// may register another source with `setManagedSettingSource`; a missing or unreadable answer means the product default. Nothing here can LOOSEN anything: an answer can only restrict.
//
// Names read by connectors (policy file: `"connectors": { "directory": false, "allowList": [...], "localServers": false }`):
//   connectors.directory     false  -> the public directory is switched off (the ready-made list stays; Add your own server stays unless allowList is set)
//   connectors.allowList     string[] -> only these may be connected, by ANY route (ready-made, directory, pasted address, Add your own server). An entry is:
//                              a registry name  "com.stripe/mcp"      | a publisher  "com.stripe"  or  "com.stripe/*"  | a host  "mcp.stripe.com"  or  "*.stripe.com"
//                              | a ready-made app "acira:slack" (or "acira:*" for the whole ready-made list)
//   connectors.localServers  false  -> programs on this computer (stdio) can neither be added nor started
import { managedSetting as enterpriseManagedSetting } from '../enterprise/managed-entry'

export type ManagedSettingSource = (name: string) => unknown

let source: ManagedSettingSource | undefined

/** Tests call this with a fake and reset it with undefined (undefined = the enterprise managed policy). */
export function setManagedSettingSource(next: ManagedSettingSource | undefined): void {
  source = next
}

/** The organisation's value for `name`, or undefined when it set none (or its policy could not be read: never a reason to loosen anything). */
export function managedSetting(name: string): unknown {
  try {
    return source ? source(name) : enterpriseManagedSetting(name as Parameters<typeof enterpriseManagedSetting>[0])
  } catch {
    return undefined
  }
}
