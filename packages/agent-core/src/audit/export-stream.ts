// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 1b, continuous writing: when an administrator sets an audit folder in the managed policy, every new row of the audit trail is appended to it (audit/export-chain.ts). Event driven:
// a run's event only marks the run as touched, and one short timer (not a loop: it is set only after an event and gone once it ran) writes what is new. Nothing runs while nothing happens, and
// nothing runs at all when no folder is set or the agent is off (dispose). A row is written once: each run keeps a mark (the time of the last row written and the ids at that moment), kept in the
// writer's head file so a restart does not write a row twice.

import type { AuditRow, AuditSession } from './audit-log'
import { bodyOfRow, type ExportBody, type ExportWriter } from './export-chain'

export interface StreamerDeps {
  /** The writer in force (it follows the managed policy's folder); undefined: no folder, nothing to do. */
  writer: () => ExportWriter | undefined
  rowsOfRun: (runId: string) => { session: Pick<AuditSession, 'runId' | 'chatId'>; rows: readonly AuditRow[] } | undefined
  scrub: (text: string) => string
  /** Coalescing delay after an event. */
  flushMs?: number
}

export interface ExportStreamer {
  /** A run had an event: its new rows go out within `flushMs`. */
  touch(runId: string): void
  /** A record that is not a step of a run (kill switch, policy, settings) goes out at once. */
  global(body: ExportBody): void
  flush(): void
  dispose(): void
}

export function createExportStreamer(d: StreamerDeps): ExportStreamer {
  const dirty = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  function flush(): void {
    if (timer) { clearTimeout(timer); timer = undefined }
    const w = d.writer()
    if (!w) { dirty.clear(); return }
    for (const runId of [...dirty]) {
      const hit = d.rowsOfRun(runId)
      if (!hit) { dirty.delete(runId); continue }
      const marks = w.state().marks
      const mark = marks[runId]
      const fresh = hit.rows.filter((r) => !mark || r.at > mark.at || (r.at === mark.at && !mark.ids.includes(r.id))).sort((a, b) => a.at - b.at || a.seq - b.seq)
      if (fresh.length === 0) { dirty.delete(runId); continue }
      const bodies = fresh.map((r) => bodyOfRow(r, hit.session, d.scrub))
      if (!w.append(bodies)) return // kept dirty: the next event tries again (no retry loop)
      const top = fresh.reduce((m, r) => Math.max(m, r.at), 0)
      marks[runId] = { at: top, ids: fresh.filter((r) => r.at === top).map((r) => r.id).concat(mark && mark.at === top ? mark.ids : []).slice(-50) }
      w.saveState()
      dirty.delete(runId)
    }
  }
  return {
    touch(runId) {
      if (disposed || !d.writer()) return
      dirty.add(runId)
      if (!timer) { timer = setTimeout(() => { timer = undefined; try { flush() } catch { /* the trail must never break the run */ } }, d.flushMs ?? 2500); timer.unref?.() }
    },
    global(body) {
      if (disposed) return
      try { d.writer()?.append([body]) } catch { /* the trail must never break the caller */ }
    },
    flush: () => { try { flush() } catch { /* as above */ } },
    dispose() {
      disposed = true
      if (timer) { clearTimeout(timer); timer = undefined }
      try { flush() } catch { /* as above */ }
      dirty.clear()
    },
  }
}
