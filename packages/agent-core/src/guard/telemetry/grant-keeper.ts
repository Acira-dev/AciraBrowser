// SPDX-License-Identifier: AGPL-3.0-only
// TELEM9 (H): the telemetry grant of a running task (its level and token, the same two the outbox already keeps on disk) is kept in ONE small file per task while the task runs, with the report reference chosen once. If the app is
// ended hard (crash, power, kill) the task never reaches its own end; at the next start the report service finds the file, makes the report from the stored events and sends it once. The file is removed when the task's report
// has been handed over (or the statistics switch is off). Words and numbers only: no page text, no address, no chat content. Never throws; a failure here is a report that is not made, never a problem for the task.
import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const REF = /^[0-9a-f]{32}$/
export const DEFAULT_KEEP_MAX = 50
/** a kept grant older than this is not worth sending (the server's token will have expired) */
export const DEFAULT_KEEP_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000

export interface KeptGrant { runId: string; level: 'T1' | 'T2' | 'T3'; token: string; /** the report's reference, chosen when the grant was kept: the same one at every attempt, so a repeat is skipped by the database */ ref: string; at: number }
export interface GrantKeeper {
  put(runId: string, g: { level: 'T1' | 'T2' | 'T3'; token: string }): void
  drop(runId: string): void
  /** the kept grant of one task (null = none): a task that ends normally uses its kept reference too, so a report repeated after a crash carries the same one */
  get(runId: string): KeptGrant | null
  list(): KeptGrant[]
}

export function createFileGrantKeeper(o: { dir: string; now?: () => number; max?: number; maxAgeMs?: number }): GrantKeeper {
  const now = o.now ?? Date.now
  const max = Math.max(1, Math.floor(o.max ?? DEFAULT_KEEP_MAX))
  const maxAge = o.maxAgeMs ?? DEFAULT_KEEP_MAX_AGE_MS
  const file = (runId: string): string => path.join(o.dir, `${runId}.json`)
  const read = (name: string): KeptGrant | null => {
    try {
      const v = JSON.parse(readFileSync(path.join(o.dir, name), 'utf8')) as Record<string, unknown>
      if (typeof v.runId !== 'string' || !RUN_ID.test(v.runId) || `${v.runId}.json` !== name) return null
      if (v.level !== 'T1' && v.level !== 'T2' && v.level !== 'T3') return null
      if (typeof v.token !== 'string' || !TOKEN.test(v.token) || typeof v.ref !== 'string' || !REF.test(v.ref) || typeof v.at !== 'number' || !Number.isFinite(v.at)) return null
      return { runId: v.runId, level: v.level, token: v.token, ref: v.ref, at: v.at }
    } catch { return null }
  }
  const names = (): string[] => { try { return readdirSync(o.dir).filter((f) => f.endsWith('.json')) } catch { return [] } }
  const drop = (runId: string): void => { try { if (RUN_ID.test(runId)) unlinkSync(file(runId)) } catch { /* already gone */ } }
  return {
    put(runId, g) {
      try {
        if (!RUN_ID.test(runId) || !TOKEN.test(g.token)) return
        mkdirSync(o.dir, { recursive: true })
        const tmp = `${file(runId)}.tmp`
        writeFileSync(tmp, JSON.stringify({ runId, level: g.level, token: g.token, ref: randomBytes(16).toString('hex'), at: now() }), 'utf8')
        renameSync(tmp, file(runId))
        const all = this.list()
        for (const old of all.sort((a, b) => a.at - b.at).slice(0, Math.max(0, all.length - max))) drop(old.runId)
      } catch { /* a kept grant is optional */ }
    },
    drop,
    get(runId) { return RUN_ID.test(runId) ? read(`${runId}.json`) : null },
    list() {
      const out: KeptGrant[] = []
      for (const name of names()) {
        const k = read(name)
        if (!k || now() - k.at > maxAge) { try { unlinkSync(path.join(o.dir, name)) } catch { /* ignore */ } continue }
        out.push(k)
      }
      return out
    },
  }
}
