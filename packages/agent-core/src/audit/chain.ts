// SPDX-License-Identifier: AGPL-3.0-only
// R101 S2 (R2): tamper evidence for the history (the events the Audit log and Activity read). Every event written is followed by one link of a per-run hash chain:
//   digest = sha256(the event exactly as stored)    hash = sha256(prev | n | eventId | digest)
// where `prev` is the previous link's hash of the same run ("0" x 64 for the first). Checking walks the links and the stored events: a changed event no longer matches its digest, a removed
// event or link breaks the numbering or the chain, an event slipped in has no link. What this does NOT do: stop deletion of a whole tail, or detect someone who rewrites the events AND every
// later link; it makes a quiet edit of one row visible, which is the realistic same-user case. The chain starts at the upgrade: events written before it have no link and are simply not covered.
// Pure functions only (the store owns the table `audit_chain` and the writes); nothing here reads a secret or the content of a page.

import { createHash } from 'node:crypto'
import type { AuditChainStatus } from '../contracts'

export const GENESIS = '0'.repeat(64)

export interface ChainRow {
  id: string
  runId: string
  /** 1, 2, 3 ... per run (also the row's `seq` column). */
  seq: number
  eventId: string
  eventSeq: number
  digest: string
  prev: string
  hash: string
  at: number
}

export const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
export const linkHash = (prev: string, n: number, eventId: string, digest: string): string => sha(`${prev}|${n}|${eventId}|${digest}`)

/** The next link of a run, after `last` (undefined for the first). */
export function nextLink(last: Pick<ChainRow, 'seq' | 'hash'> | undefined, runId: string, eventId: string, eventSeq: number, data: string, at: number): ChainRow {
  const n = (last?.seq ?? 0) + 1
  const prev = last?.hash ?? GENESIS
  const digest = sha(data)
  return { id: `${runId}#${n}`, runId, seq: n, eventId, eventSeq, digest, prev, hash: linkHash(prev, n, eventId, digest), at }
}

export type RunVerdict = 'ok' | 'edited' | 'removed' | 'added' | 'link'

/** One run: its links (any order) and its stored events (id, seq, the raw stored text). */
export function verifyRun(links: readonly ChainRow[], events: ReadonlyArray<{ id: string; seq: number; data: string }>): RunVerdict {
  const rows = [...links].sort((a, b) => a.seq - b.seq)
  let prev = GENESIS
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] as ChainRow
    if (r.seq !== i + 1 || r.prev !== prev || r.hash !== linkHash(r.prev, r.seq, r.eventId, r.digest)) return 'link'
    prev = r.hash
  }
  const latest = new Map<string, ChainRow>()
  for (const r of rows) latest.set(r.eventId, r)
  const byId = new Map(events.map((e) => [e.id, e]))
  for (const [id, r] of latest) {
    const e = byId.get(id)
    if (!e) return 'removed'
    if (sha(e.data) !== r.digest) return 'edited'
  }
  const from = rows.length ? Math.min(...rows.map((r) => r.eventSeq)) : Infinity
  for (const e of events) if (e.seq >= from && !latest.has(e.id)) return 'added'
  return 'ok'
}

/** The status the Audit log shows, from per-run verdicts. */
export function statusOf(verdicts: ReadonlyArray<{ runId: string; verdict: RunVerdict }>, since: number | undefined): AuditChainStatus {
  const broken = verdicts.filter((v) => v.verdict !== 'ok').map((v) => ({ runId: v.runId, why: v.verdict as Exclude<RunVerdict, 'ok'> }))
  return {
    state: verdicts.length === 0 ? 'none' : broken.length ? 'broken' : 'ok',
    covered: verdicts.length,
    broken: broken.slice(0, 50),
    brokenCount: broken.length,
    ...(since !== undefined ? { since } : {}),
  }
}
