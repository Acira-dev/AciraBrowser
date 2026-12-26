// SPDX-License-Identifier: AGPL-3.0-only
// In-memory implementation of contracts.Repo for tests and for runs before F's sqlite store is wired.

import type { Repo } from '../contracts'

export function createMemoryRepo<T extends { id: string }>(seed: T[] = []): Repo<T> {
  const rows = new Map<string, T>(seed.map((r) => [r.id, structuredClone(r)]))
  return {
    get: (id) => {
      const r = rows.get(id)
      return r ? structuredClone(r) : undefined
    },
    list: (filter) => {
      const all = [...rows.values()].map((r) => structuredClone(r))
      if (!filter) return all
      const entries = Object.entries(filter)
      return all.filter((r) => entries.every(([k, v]) => (r as Record<string, unknown>)[k] === v))
    },
    put: (row) => {
      rows.set(row.id, structuredClone(row))
    },
    delete: (id) => {
      rows.delete(id)
    },
  }
}
