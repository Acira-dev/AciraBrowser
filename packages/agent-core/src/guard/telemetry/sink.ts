// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): where a finished report goes. The report is written through an INJECTED sink (nothing is sent anywhere by this unit). The default sink is a local file ring under the profile
// (<user data>/acira-agent/decision-reports/, the last 200 reports, the oldest dropped), also what a later "show what was sent" view and the local scorecard read.
import { mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { DecisionReport } from './vocab'

export interface ReportSink {
  /** `text` is the report's canonical encoding (schema.ts `encodeReport`): what is stored or sent is exactly these bytes */
  write(report: DecisionReport, text: string): void | Promise<void>
}

export const DEFAULT_RING_MAX = 200
export const REPORT_FILE = /^(\d{10})-([0-9a-f]{8})\.json$/

/** A sink that keeps the reports in memory (tests, and a profile with no folder). */
export function createMemorySink(): ReportSink & { reports: DecisionReport[] } {
  const reports: DecisionReport[] = []
  return { reports, write: (r) => { reports.push(r) } }
}

/**
 * One canonical file per report: `<10-digit counter>-<first 8 of the reference>.json` (the counter, not a time, orders them: a file name holds no clock). After a write the oldest files beyond `max` are removed.
 * Writes are serialized, a file appears whole (written under a temporary name, then renamed), and a file that is not one of its own is never touched.
 */
export function createFileRingSink(o: { dir: string; max?: number }): ReportSink & { max: number; dir: string } {
  const max = Math.max(1, Math.floor(o.max ?? DEFAULT_RING_MAX))
  let next: number | undefined
  let chain: Promise<unknown> = Promise.resolve()
  const own = async (): Promise<string[]> => (await readdir(o.dir).catch(() => [] as string[])).filter((f) => REPORT_FILE.test(f)).sort()
  async function put(report: DecisionReport, text: string): Promise<void> {
    await mkdir(o.dir, { recursive: true })
    if (next === undefined) next = Math.max(0, ...(await own()).map((f) => Number(REPORT_FILE.exec(f)![1]))) + 1
    const name = `${String(next).padStart(10, '0')}-${report.ref.slice(0, 8)}.json`
    next++
    const tmp = path.join(o.dir, `${name}.tmp`)
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, path.join(o.dir, name))
    const all = await own()
    for (const f of all.slice(0, Math.max(0, all.length - max))) await unlink(path.join(o.dir, f)).catch(() => undefined)
  }
  return {
    max,
    dir: o.dir,
    write(report, text) {
      const run = chain.then(() => put(report, text))
      chain = run.catch(() => undefined)
      return run
    },
  }
}
