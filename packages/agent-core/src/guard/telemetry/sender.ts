// SPDX-License-Identifier: AGPL-3.0-only
// TELEM2 (U2): the device sender of the decision report. The setting `decisionReports: 'send'` really sends: ONE report per task, after its end, as the signed `report_telemetry` call the guard connection already
// knows how to make (`send` is injected: the connection's own one-shot call; this file holds no network code, no key and no rule). What it adds is the queue:
//   - a finished report is kept in a small OUTBOX (one canonical file each, `<counter>-<ref8>.json`, next to the local ring) before anything is sent, so it survives a restart and a network that is down;
//   - the outbox is bounded (the oldest are dropped first) and an item is tried a few times at most (a refusal is final: dropped at once), so nothing waits forever and nothing is retried in a loop: a drain runs
//     when a task ends and once at the next start, never on a timer;
//   - one send in flight at a time, oldest first, stopping at the first failure (the network is down: the rest waits behind it);
//   - a send that throws, rejects or hangs (it gives up after `timeoutMs`) is a failure to try again later; it never reaches the task and never blocks it (the caller does not await a send);
//   - the setting is read again at every drain: 'off' empties the outbox without sending; anything but 'send' sends nothing.
// A task that started without the server (no permit, so no level and no token) has nothing here: its report stays in the local ring only.
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { canonicalJson, validateReport } from './schema'
import { LEGACY_END_WHY, NEWER_ROW_KEYS, type DecisionReport, type ReportMode } from './vocab'

export type SendResult = 'sent' | 'refused' | 'later'
export type SentLevel = 'T1' | 'T2' | 'T3'
/** the body of the `report_telemetry` call */
export interface ReportCallBody { task_id: string; level: SentLevel; token: string; report: DecisionReport }
export interface OutboxItem extends ReportCallBody { tries?: number }

const OUTBOX_FILE = /^(\d{10})-([0-9a-f]{8})\.json$/
/** a report is tried this many times in all (it waits for a network that is back, not forever) */
export const MAX_TRIES = 5
export const DEFAULT_OUTBOX_MAX = 50
export const DEFAULT_SEND_TIMEOUT_MS = 3000
const TASK_ID = /^[A-Za-z0-9_-]{1,64}$/
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const LEVELS: readonly string[] = ['T1', 'T2', 'T3']

/** what the permit's level allows: T1 = the task row and the counters only; T2 / T3 = the whole report */
export function clipToLevel(report: DecisionReport, level: SentLevel): DecisionReport {
  return level === 'T1' ? { ...report, rows: report.rows.filter((r) => r.k === 'task') } : report
}

function itemOf(v: unknown): OutboxItem | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (typeof o.task_id !== 'string' || !TASK_ID.test(o.task_id) || typeof o.token !== 'string' || !TOKEN.test(o.token) || typeof o.level !== 'string' || !LEVELS.includes(o.level)) return null
  if (!validateReport(o.report).ok) return null
  const tries = typeof o.tries === 'number' && Number.isInteger(o.tries) && o.tries >= 0 && o.tries <= MAX_TRIES ? o.tries : 0
  return { task_id: o.task_id, level: o.level as SentLevel, token: o.token, report: o.report as DecisionReport, tries }
}

export interface ReportSenderDeps {
  /** the folder of the outbox (null = kept in memory only: lost at a restart) */
  dir: string | null
  /** the setting, read at every drain */
  mode: () => ReportMode
  /** the one-shot signed call; any answer other than 'sent' / 'refused' is 'later' */
  send: (body: ReportCallBody) => Promise<SendResult>
  max?: number
  timeoutMs?: number
  log?: (line: string) => void
}

/**
 * TELEM9: the report as an OLDER server's strict validator knows it: a newer end word put back to the old word it stands for, and the keys added since (NEWER_ROW_KEYS) left out; nothing else changes (the ref stays).
 * null = it holds nothing newer, a retry would change nothing.
 */
function legacyOf(report: DecisionReport): DecisionReport | null {
  let changed = false
  const rows = report.rows.map((x) => {
    const o: Record<string, unknown> = { ...(x as unknown as Record<string, unknown>) }
    const w = o.why
    if (x.k === 'task' && typeof w === 'string' && LEGACY_END_WHY[w]) { o.why = LEGACY_END_WHY[w]; changed = true }
    for (const key of NEWER_ROW_KEYS[x.k] ?? []) if (key in o) { delete o[key]; changed = true }
    return o as unknown as typeof x
  })
  return changed ? { ...report, rows } : null
}

export function createReportSender(deps: ReportSenderDeps) {
  const max = Math.max(1, Math.floor(deps.max ?? DEFAULT_OUTBOX_MAX))
  const timeoutMs = Math.max(1, Math.floor(deps.timeoutMs ?? DEFAULT_SEND_TIMEOUT_MS))
  const log = deps.log ?? ((l: string) => console.warn(l))
  let chain: Promise<unknown> = Promise.resolve()
  let next: number | undefined
  let logged = false
  const memory: Array<{ name: string; item: OutboxItem }> = []
  const serial = <T,>(f: () => Promise<T>): Promise<T> => { const run = chain.then(f); chain = run.catch(() => undefined); return run }
  const once = (what: string): void => { if (logged) return; logged = true; try { log(`guard.telemetry sender ${what} (counted, the task is unaffected)`) } catch { /* a log never breaks a task */ } }

  const names = async (): Promise<string[]> => (deps.dir ? (await readdir(deps.dir).catch(() => [] as string[])).filter((f) => OUTBOX_FILE.test(f)).sort() : memory.map((m) => m.name))
  async function put(item: OutboxItem): Promise<void> {
    if (deps.dir) {
      await mkdir(deps.dir, { recursive: true })
      if (next === undefined) next = Math.max(0, ...(await names()).map((f) => Number(OUTBOX_FILE.exec(f)![1]))) + 1
      const name = `${String(next++).padStart(10, '0')}-${item.report.ref.slice(0, 8)}.json`
      await write(name, item)
    } else {
      next = (next ?? 0) + 1
      memory.push({ name: `${String(next).padStart(10, '0')}-${item.report.ref.slice(0, 8)}.json`, item })
    }
    const all = await names()
    for (const f of all.slice(0, Math.max(0, all.length - max))) await remove(f) // the oldest are dropped first
  }
  async function write(name: string, item: OutboxItem): Promise<void> {
    const tmp = path.join(deps.dir!, `${name}.tmp`)
    await writeFile(tmp, canonicalJson({ ...item, tries: item.tries ?? 0 }), 'utf8')
    await rename(tmp, path.join(deps.dir!, name))
  }
  async function remove(name: string): Promise<void> {
    if (deps.dir) await unlink(path.join(deps.dir, name)).catch(() => undefined)
    else { const i = memory.findIndex((m) => m.name === name); if (i >= 0) memory.splice(i, 1) }
  }
  async function read(name: string): Promise<OutboxItem | null> {
    if (!deps.dir) return memory.find((m) => m.name === name)?.item ?? null
    try { return itemOf(JSON.parse(await readFile(path.join(deps.dir, name), 'utf8'))) } catch { return null }
  }
  async function attempt(item: OutboxItem): Promise<SendResult> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const gave = new Promise<SendResult>((res) => { timer = setTimeout(() => res('later'), timeoutMs); (timer as { unref?: () => void }).unref?.() })
      const body: ReportCallBody = { task_id: item.task_id, level: item.level, token: item.token, report: item.report }
      let r = await Promise.race([Promise.resolve().then(() => deps.send(body)).catch(() => 'later' as const), gave])
      // TELEM9: an OLDER server's validator does not know a newer end word or key and refuses the whole report (a refusal is final). The same report goes once more in the old form (the old word, without the newer keys).
      if (r === 'refused') {
        const old = legacyOf(item.report)
        if (old) r = await Promise.race([Promise.resolve().then(() => deps.send({ ...body, report: old })).catch(() => 'later' as const), gave])
      }
      return r === 'sent' || r === 'refused' ? r : 'later'
    } catch { return 'later' } finally { if (timer) clearTimeout(timer) }
  }

  async function drainNow(): Promise<void> {
    let mode: ReportMode
    try { mode = deps.mode() } catch { mode = 'off' }
    const all = await names()
    if (mode === 'off') { for (const f of all) await remove(f); return } // off: nothing leaves and nothing waits
    if (mode !== 'send') return
    for (const name of all) {
      const item = await read(name)
      if (!item) { await remove(name); continue } // a file that is not a valid item is not kept
      const r = await attempt(item)
      if (r === 'sent' || r === 'refused') { await remove(name); continue } // a refusal is final: the same report would be refused again
      const tries = (item.tries ?? 0) + 1
      if (tries >= MAX_TRIES) { await remove(name); continue }
      if (deps.dir) await write(name, { ...item, tries }).catch(() => undefined)
      else { const m = memory.find((x) => x.name === name); if (m) m.item = { ...item, tries } }
      return // the network is down (or the server is): the rest waits behind this one
    }
  }

  return {
    /** keep a finished report for sending and try to send what waits. Never throws; resolves when the report is kept (the send itself is not awaited by the task). */
    async enqueue(item: OutboxItem): Promise<void> {
      try {
        let mode: ReportMode = 'off'
        try { mode = deps.mode() } catch { /* off */ }
        if (mode !== 'send') return
        await serial(() => put({ ...item, tries: 0 }))
        void serial(drainNow).catch(() => once('drain error'))
      } catch { once('queue error') }
    },
    /** try what waits, oldest first (the next start, the end of a task). Never throws. */
    async drain(): Promise<void> {
      try { await serial(drainNow) } catch { once('drain error') }
    },
    pending: async (): Promise<number> => (await serial(names)).length,
  }
}
export type ReportSender = ReturnType<typeof createReportSender>
