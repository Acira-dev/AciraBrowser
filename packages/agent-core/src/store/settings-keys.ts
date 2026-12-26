// SPDX-License-Identifier: AGPL-3.0-only
// Settings keys the panel writes that need more than "store whatever comes":
//   maxRunCostUsd, dailyCostCapUsd    spend caps (a number >= 0, 0 = no cap; null clears the setting)
//   helperProviderId                  the provider (a connected provider id) parallel helpers use instead of the run's own model; null / unset = the run's model
//   modelChain.actor / .investigator  the person's fallback chain for a role, a DOTTED key stored inside the `modelChain` object ({actor?: id[], investigator?: id[]})
//                                     that the provider service reads as one setting (`modelChain`); reading `modelChain.actor` gives the array back.
// Every other key (including other dotted ones) is stored flat, as before.

const MAX_CAP_USD = 100_000
const ID = /^[A-Za-z0-9_.:-]{1,80}$/
const ROLES = new Set(['actor', 'investigator'])

export class SettingValueError extends Error {
  readonly code = 'invalid_value'
  constructor(message: string) {
    super(`invalid_value: ${message}`)
  }
}

function chainOf(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length > 20) throw new SettingValueError(`${label} must be a list of up to 20 provider ids`)
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !ID.test(item)) throw new SettingValueError(`${label} holds something that is not a provider id`)
    if (!out.includes(item)) out.push(item)
  }
  return out
}

// eslint-disable-next-line no-control-regex
const isAbsoluteFolder = (v: string): boolean => v.trim().length > 0 && v.length <= 400 && !/[\u0000-\u001f]/.test(v) && /^([A-Za-z]:[\\/]|\\\\|\/)/.test(v.trim())

/** The value to store for `key` (throws SettingValueError for a value the setting cannot hold). Unknown keys pass through untouched. */
export function normalizeSetting(key: string, value: unknown): unknown {
  if (key === 'maxRunCostUsd' || key === 'dailyCostCapUsd') {
    if (value === null || value === undefined) return null
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_CAP_USD) {
      throw new SettingValueError(`${key} must be a number from 0 to ${MAX_CAP_USD} (0 means no cap)`)
    }
    return Math.round(value * 10_000) / 10_000
  }
  // D2: Settings > Files. `documentsFolder` is the folder generated files go to (an absolute path the OS folder dialog gave; null / '' = <Downloads>\Acira);
  // `documentsFolders` are the folders files ever went to, so a file card in an old chat still opens after the folder changed.
  if (key === 'documentsFolder') {
    if (value === null || value === undefined || value === '') return null
    if (typeof value !== 'string' || !isAbsoluteFolder(value)) throw new SettingValueError('documentsFolder must be an absolute folder path')
    return value.trim()
  }
  if (key === 'documentsFolders') {
    if (value === null || value === undefined) return null
    if (!Array.isArray(value) || value.length > 10 || value.some((v) => typeof v !== 'string' || !isAbsoluteFolder(v))) throw new SettingValueError('documentsFolders must be a list of up to 10 absolute folder paths')
    return value.map((v) => (v as string).trim())
  }
  if (key === 'helperProviderId') {
    if (value === null || value === undefined || value === '') return null
    if (typeof value !== 'string' || !ID.test(value)) throw new SettingValueError('helperProviderId must be a provider id')
    return value
  }
  // TELEM0: the switch of the decision reports (guard/telemetry/reports.ts): 'off' | 'local' | 'send'; null clears it (= the default, 'local')
  if (key === 'decisionReports') {
    if (value === null || value === undefined) return null
    if (value !== 'off' && value !== 'local' && value !== 'send') throw new SettingValueError('decisionReports must be "off", "local" or "send"')
    return value
  }
  if (key === 'modelChain') {
    if (value === null || value === undefined) return null
    if (typeof value !== 'object' || Array.isArray(value)) throw new SettingValueError('modelChain must be an object with actor and investigator lists')
    const out: Record<string, string[]> = {}
    for (const [role, list] of Object.entries(value as Record<string, unknown>)) {
      if (!ROLES.has(role)) throw new SettingValueError(`modelChain has no role "${role}"`)
      if (list !== null && list !== undefined) out[role] = chainOf(list, `modelChain.${role}`)
    }
    return out
  }
  return value
}

/** Splits `modelChain.actor` into ['modelChain', 'actor']; null for every key that is stored flat. */
export function nestedPath(key: string): [string, string] | null {
  const dot = key.indexOf('.')
  if (dot <= 0) return null
  const root = key.slice(0, dot)
  const leaf = key.slice(dot + 1)
  if (root !== 'modelChain' || !ROLES.has(leaf)) return null
  return [root, leaf]
}

export interface SettingRows {
  read(key: string): unknown | undefined
  write(key: string, value: unknown): void
}

export function getSetting<T>(rows: SettingRows, key: string, fallback: T | undefined): T {
  const path = nestedPath(key)
  if (path) {
    const root = rows.read(path[0])
    const leaf = root && typeof root === 'object' && !Array.isArray(root) ? (root as Record<string, unknown>)[path[1]] : undefined
    return (leaf === undefined ? fallback : leaf) as T
  }
  const direct = rows.read(key)
  return (direct === undefined ? fallback : direct) as T
}

export function putSetting(rows: SettingRows, key: string, value: unknown): void {
  const path = nestedPath(key)
  if (!path) {
    rows.write(key, normalizeSetting(key, value))
    return
  }
  const [rootKey, leaf] = path
  const list = value === null || value === undefined ? undefined : chainOf(value, key)
  const current = rows.read(rootKey)
  const root: Record<string, unknown> = current && typeof current === 'object' && !Array.isArray(current) ? { ...(current as Record<string, unknown>) } : {}
  if (list === undefined) delete root[leaf]
  else root[leaf] = list
  rows.write(rootKey, root)
}
