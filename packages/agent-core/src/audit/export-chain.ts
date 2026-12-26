// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 1b: the audit trail OUT of the app for a company's monitoring tools, tamper-evident.
//
// Format `acira-audit/1`: newline-delimited JSON, one record per line, keys in a fixed order (see ExportBody for the names). Every record carries `prev` (the hash of the record before it) and
// `hash` = sha256 of the record's own JSON text WITHOUT the `hash` key (so `prev` is inside what is hashed). The first record of a chain has prev = 64 zeros. `n` counts 1, 2, 3 ...
// A changed line no longer matches its hash, a removed or inserted line breaks `n` and `prev`, a reordered line breaks both. `scripts/verify-audit-export.mjs` checks a file or a folder and names the first bad line.
//
// Two ways out, one format. 1) A manual export (the Audit page, a date range) is a finished chain: it opens with an `export.opened` record and closes with `export.closed` (which counts the records),
// so a file with its head or tail cut off is caught too. 2) The continuous writer (a folder the administrator sets in the managed policy) appends to one file per day (`acira-audit-YYYY-MM-DD-NN.ndjson`),
// starts a new file past the size cap, and keeps the SAME chain across files: the first record of a new file is `chain.continued` whose prev is the last hash of the file before. The latest head
// is also kept in `.acira-audit-head.json` so a restart carries on; old files past `keepFiles` are deleted (a verify of the rest says the chain starts later, never that it is broken).
//
// What is in a record is what the audit log already holds, scrubbed the same way: a plain sentence, the site, the control's role and label, the decision and the rule ids, who acted and who approved. Never a
// typed or filled value (the row says •••), never page content, never a password, card or code. Honest limit: removing the LAST records of a continuous file cannot be seen from the file alone; the collector
// that ingested them (or the head file) has the later `n`.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AuditActor, AuditApproval } from './actor'
import { person, system } from './actor'
import type { AuditRow, AuditSession } from './audit-log'

export const EXPORT_FORMAT = 'acira-audit/1'
export const GENESIS = '0'.repeat(64)
export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/** One record before it is chained. The key ORDER here is the order on the line. */
export interface ExportBody {
  v: 1
  at: string
  t: number
  kind: string
  group: string
  id: string
  run?: string
  chat?: string
  seq?: number
  actor: AuditActor
  approvedBy?: AuditApproval
  decision?: string
  rules?: string[]
  site?: string
  where?: string
  to?: string
  /** One plain English sentence (a typed value is "•••"). */
  what: string
  target?: { role: string; name: string }
  masked?: boolean
  worker?: string
  model?: string
  account?: string
  answer?: { choice: string; via: string; waitedMs?: number }
  safety?: { outcome: string; triggers: string[] }
  /** Extra plain facts of a record that is not a step (a policy change, a pause, an export range). Short values only. */
  detail?: Record<string, string | number | boolean>
}
export type ExportRecord = Omit<ExportBody, 'v'> & { v: 1; n: number; prev: string; hash: string }

const KEY_ORDER = ['v', 'n', 'at', 't', 'kind', 'group', 'id', 'run', 'chat', 'seq', 'actor', 'approvedBy', 'decision', 'rules', 'site', 'where', 'to', 'what', 'target', 'masked', 'worker', 'model', 'account', 'answer', 'safety', 'detail', 'prev', 'hash'] as const

/** The record as one line: keys in the fixed order, hash last. */
export function sealRecord(body: ExportBody, n: number, prev: string): ExportRecord {
  const rec: Record<string, unknown> = { ...body, n, prev }
  const ordered: Record<string, unknown> = {}
  for (const k of KEY_ORDER) if (k !== 'hash' && rec[k] !== undefined) ordered[k] = rec[k]
  const hash = sha256(JSON.stringify(ordered))
  return { ...ordered, hash } as unknown as ExportRecord
}
export const lineOf = (r: ExportRecord): string => JSON.stringify(r)

const iso = (t: number): string => new Date(t).toISOString()
const short = (s: unknown, n: number): string => String(s ?? '').slice(0, n)

/** An audit row as a record body (scrubbed by the caller's `scrub`). */
export function bodyOfRow(row: AuditRow, session: Pick<AuditSession, 'runId' | 'chatId'>, scrub: (t: string) => string): ExportBody {
  const rules = row.decidedBy?.rules?.map((r) => r.id) ?? row.approvedBy?.ruleIds
  return {
    v: 1, at: iso(row.at), t: row.at, kind: row.kind, group: row.group, id: row.id, run: session.runId, chat: session.chatId, seq: row.seq,
    actor: row.actor, ...(row.approvedBy ? { approvedBy: row.approvedBy } : {}),
    ...(row.decision ? { decision: row.decision } : {}), ...(rules?.length ? { rules: rules.slice(0, 6).map((x) => short(x, 80)) } : {}),
    ...(row.site ? { site: short(row.site, 80) } : {}), ...(row.where ? { where: short(row.where, 160) } : {}), ...(row.to ? { to: short(row.to, 160) } : {}),
    what: scrub(short(row.sentence, 240)),
    ...(row.target ? { target: { role: short(row.target.role, 30), name: scrub(short(row.target.name, 60)) } } : {}),
    ...(row.masked ? { masked: true } : {}), ...(row.worker ? { worker: scrub(short(row.worker, 60)) } : {}), ...(row.model ? { model: short(row.model, 80) } : {}), ...(row.account ? { account: scrub(short(row.account, 40)) } : {}),
    ...(row.answer ? { answer: { choice: short(row.answer.choice, 30), via: short(row.answer.via, 20), ...(row.answer.waitedMs !== undefined ? { waitedMs: row.answer.waitedMs } : {}) } } : {}),
    ...(row.quarantine ? { safety: { outcome: row.quarantine.outcome, triggers: row.quarantine.triggers.slice(0, 6).map((x) => short(x, 40)) } } : {}),
  }
}

/** A record that is not a step of a run: the kill switch, the managed policy, a setting of limits or masking, the start and end of an export. */
export function journalBody(at: number, kind: string, actor: AuditActor, what: string, detail?: Record<string, string | number | boolean>): ExportBody {
  return { v: 1, at: iso(at), t: at, kind, group: 'system', id: `${kind}:${at}`, actor, what: short(what, 240), ...(detail ? { detail } : {}) }
}

/** A finished chain over the bodies (sorted by time), opened and closed, ready to save. */
export function buildExport(bodies: readonly ExportBody[], o: { now: number; from?: number; to?: number }): { text: string; count: number; head: string } {
  const sorted = [...bodies].sort((a, b) => a.t - b.t || a.id.localeCompare(b.id))
  const range: Record<string, string | number | boolean> = { format: EXPORT_FORMAT, records: sorted.length, ...(o.from !== undefined ? { from: iso(o.from) } : {}), ...(o.to !== undefined ? { to: iso(o.to) } : {}) }
  const all: ExportBody[] = [journalBody(o.now, 'export.opened', person('panel'), 'An audit export was made', range), ...sorted, journalBody(o.now, 'export.closed', system('engine'), 'End of the audit export', { records: sorted.length })]
  const lines: string[] = []
  let prev = GENESIS
  all.forEach((b, i) => { const r = sealRecord(b, i + 1, prev); prev = r.hash; lines.push(lineOf(r)) })
  return { text: lines.join('\n') + '\n', count: sorted.length, head: prev }
}

// ---- continuous writer --------------------------------------------------------------------------------------------------------

export interface WriterState { n: number; hash: string; file: string; marks: Record<string, { at: number; ids: string[] }> }
export interface ExportWriterOptions {
  dir: string
  now: () => number
  maxFileBytes: number
  keepFiles: number
  log?: (m: string) => void
}
export interface ExportWriter {
  readonly dir: string
  append(bodies: readonly ExportBody[]): boolean
  head(): { n: number; hash: string }
  state(): WriterState
  saveState(): void
  dispose(): void
}

const FILE_RE = /^acira-audit-(\d{4}-\d{2}-\d{2})-(\d{2,})\.ndjson$/
const HEAD = '.acira-audit-head.json'

export function createExportWriter(o: ExportWriterOptions): ExportWriter {
  const log = (m: string): void => { try { o.log?.(m) } catch { /* a logger must not matter */ } }
  let st: WriterState = { n: 0, hash: GENESIS, file: '', marks: {} }
  const nameOf = (day: string, part: number): string => `acira-audit-${day}-${String(part).padStart(2, '0')}.ndjson`
  const files = (): string[] => { try { return fs.readdirSync(o.dir).filter((f) => FILE_RE.test(f)).sort() } catch { return [] } }

  const lastRecordOf = (file: string): ExportRecord | undefined => {
    try {
      const lines = fs.readFileSync(path.join(o.dir, file), 'utf8').split('\n').filter(Boolean)
      for (let i = lines.length - 1; i >= 0; i--) { try { const r = JSON.parse(lines[i]!) as ExportRecord; if (typeof r.n === 'number' && typeof r.hash === 'string') return r } catch { /* a torn last line */ } }
    } catch { /* unreadable */ }
    return undefined
  }
  try {
    fs.mkdirSync(o.dir, { recursive: true })
    let loaded = false
    try {
      const j = JSON.parse(fs.readFileSync(path.join(o.dir, HEAD), 'utf8')) as WriterState
      if (typeof j.n === 'number' && /^[0-9a-f]{64}$/.test(j.hash)) { st = { n: j.n, hash: j.hash, file: typeof j.file === 'string' ? j.file : '', marks: j.marks && typeof j.marks === 'object' ? j.marks : {} }; loaded = true }
    } catch { /* no head file yet, or unreadable: the newest file says where the chain is */ }
    const newest = files().at(-1)
    const rec = newest ? lastRecordOf(newest) : undefined
    // a head file that is BEHIND the files (a crash between the two writes) is mended from the files; the chain is what the files hold
    if (rec && (!loaded || rec.n >= st.n)) st = { ...st, n: rec.n, hash: rec.hash, file: newest! }
  } catch (e) { log(`audit export: folder not usable (${e instanceof Error ? e.name : 'error'})`) }

  const sizeOf = (file: string): number => { try { return fs.statSync(path.join(o.dir, file)).size } catch { return 0 } }
  const saveState = (): void => {
    try {
      const tmp = path.join(o.dir, `${HEAD}.${process.pid}.tmp`)
      const keep = Object.entries(st.marks).sort((a, b) => b[1].at - a[1].at).slice(0, 300)
      fs.writeFileSync(tmp, JSON.stringify({ ...st, marks: Object.fromEntries(keep) }))
      fs.renameSync(tmp, path.join(o.dir, HEAD))
    } catch (e) { log(`audit export: head not saved (${e instanceof Error ? e.name : 'error'})`) }
  }
  const prune = (): void => {
    const all = files()
    for (const f of all.slice(0, Math.max(0, all.length - o.keepFiles))) { try { fs.rmSync(path.join(o.dir, f)) } catch { /* in use */ } }
  }

  return {
    dir: o.dir,
    head: () => ({ n: st.n, hash: st.hash }),
    state: () => st,
    saveState,
    append(bodies) {
      if (bodies.length === 0) return true
      const before = st
      try {
        fs.mkdirSync(o.dir, { recursive: true })
        const t = o.now()
        const day = new Date(t).toISOString().slice(0, 10)
        let cur = st.file
        const m = FILE_RE.exec(cur)
        let out = ''
        const add = (b: ExportBody): void => { const r = sealRecord(b, st.n + 1, st.hash); st = { ...st, n: r.n, hash: r.hash }; out += lineOf(r) + '\n' }
        const flush = (): void => { if (out) { fs.appendFileSync(path.join(o.dir, cur), out); out = '' } }
        const open = (next: string, from: string): void => {
          if (cur) { add(journalBody(t, 'chain.rotated', system('engine'), 'This file ends here; the chain goes on in the next file', { next })); flush() }
          cur = next
          st = { ...st, file: cur }
          add(journalBody(t, 'chain.continued', system('engine'), 'This file continues the audit chain', { previous: from || 'none' }))
        }
        const needNew = (): boolean => !cur || !m || m[1] !== day || sizeOf(cur) >= o.maxFileBytes
        let rotated = false
        if (needNew()) {
          const sameDay = m && m[1] === day
          const part = sameDay ? Number(m![2]) + 1 : 1
          open(nameOf(day, part), cur)
          rotated = true
        }
        for (const b of bodies) {
          // a long batch can cross the cap: a record never splits a file, but the next batch rotates
          add(b)
        }
        flush()
        if (rotated) prune()
        saveState()
        return true
      } catch (e) {
        st = before // nothing that failed to reach the file moves the head
        log(`audit export: not written (${e instanceof Error ? e.name : 'error'}); the next batch tries again`)
        return false
      }
    },
    dispose() { saveState() },
  }
}
