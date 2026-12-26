// SPDX-License-Identifier: AGPL-3.0-only
// Per-run memory for the vault tools. Two things live here:
//  - the metadata the model was shown by list_saved_logins / list_saved_cards (so fill_saved_* can bind the item
//    revision and refuse ids the model invented without needing an unlocked vault, i.e. without a Windows Hello
//    prompt inside facts());
//  - the files the user picked through request_file (so the upload gate can tell "the user chose this file").
// Neither holds a secret: masked metadata and file paths only.

import type { VaultItemMeta } from '../contracts'

const MAX_RUNS = 64
const MAX_ITEMS_PER_RUN = 500

const listed = new Map<string, Map<string, VaultItemMeta>>()
const picked = new Map<string, Set<string>>()

function touch<T>(map: Map<string, T>, runId: string, make: () => T): T {
  let value = map.get(runId)
  if (value === undefined) {
    if (map.size >= MAX_RUNS) {
      const first = map.keys().next().value
      if (first !== undefined) map.delete(first)
    }
    value = make()
    map.set(runId, value)
  }
  return value
}

export function rememberListed(runId: string, items: VaultItemMeta[]): void {
  const bucket = touch(listed, runId, () => new Map())
  for (const item of items) {
    if (bucket.size >= MAX_ITEMS_PER_RUN && !bucket.has(item.itemId)) break
    bucket.set(item.itemId, { ...item })
  }
}

/** Everything of one kind listed so far in this run (copies). The fill tools default to it when exactly one item was listed. */
export function listedOfKind(runId: string, kind: 'login' | 'card'): VaultItemMeta[] {
  return [...(listed.get(runId)?.values() ?? [])].filter((i) => i.kind === kind).map((i) => ({ ...i }))
}

export function recallListed(runId: string, itemId: string): VaultItemMeta | undefined {
  const item = listed.get(runId)?.get(itemId)
  return item ? { ...item } : undefined
}

function normPath(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase()
}

export function recordPickedFiles(runId: string, paths: string[]): void {
  const bucket = touch(picked, runId, () => new Set())
  for (const path of paths) bucket.add(normPath(path))
}

/** True when the user chose this exact file through request_file during this run. */
export function isUserPickedFile(runId: string, path: string): boolean {
  return picked.get(runId)?.has(normPath(path)) ?? false
}

export function forgetVaultRun(runId: string): void {
  listed.delete(runId)
  picked.delete(runId)
}

export function resetVaultSessions(): void {
  listed.clear()
  picked.clear()
}
