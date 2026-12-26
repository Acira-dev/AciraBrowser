// SPDX-License-Identifier: AGPL-3.0-only
// FIX2 (L1): the `guard.*` names are NOT settings. Where Acira's guard server is, which keys it is trusted with and which mode the device starts in come from the build (guard/build-config.ts),
// never from a stored value: anything that can write a setting (the agent, an external agent, a page-driven path, an import) could otherwise point the device's account token at its own server.
// The settings table therefore refuses to hold such a name: a write is refused, a read finds nothing, a listing leaves it out, and a value that is already stored (an older build, a restored database)
// is deleted when the store opens. One predicate and one purge, used by the store only, so every writer (the panel IPC, the shell IPC, `store.settings`, the generic repo, a restored database) is covered.

/** True for every name in the reserved `guard.` namespace (case-insensitive, leading space ignored, so no spelling slips past). */
export function isReservedSetting(key: unknown): boolean {
  return typeof key === 'string' && /^\s*guard\./i.test(key)
}

/** The error a refused write throws (the panel shows its message). */
export function reservedSettingError(key: string): Error {
  return new Error(`invalid_key: ${key.trim().slice(0, 40)} is not a setting (it comes from the build)`)
}

/** SQL that deletes every stored reserved name. Plain text for the store's own statement cache. */
export const PURGE_RESERVED_SETTINGS_SQL = "DELETE FROM settings WHERE lower(trim(id)) LIKE 'guard.%'"
