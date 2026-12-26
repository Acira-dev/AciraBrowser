// SPDX-License-Identifier: AGPL-3.0-only
// The text-flow ledger as an interface: what the run read, and what may leave. ONE implementation runs: policy/taint.ts, the TypeScript engine (TaintLedger).
// RULED 10 Dec 2026 by the founder: the tested TypeScript engines are the ones that run. The compiled core (packages/agent-core/native/guard-core, Rust to WebAssembly), its loader
// and its environment switch left the product: the loader is kept, retired and unused, in packages/agent-core/native/retired/.

import type { ProfileId, TaintHit } from '../contracts'
import type { ReadLabel } from './labels'
import { type NavQuiet, TaintLedger, type TaintMemoryStats } from './taint'

export interface TaintCheckOpts {
  /** `value` is a request the PAGE made (text overlap only, no provenance rule, no chunk bookkeeping) */
  egress?: boolean
  /** only text read under ANOTHER account counts */
  accountOnly?: boolean
  /** the requesting page's own text: every scan skips such a fragment */
  own?: (fragment: string) => boolean
  navQuiet?: NavQuiet
  /** `value` is text the model TYPED (the word-level rule applies) */
  words?: boolean
  /** only asking: nothing is remembered as sent */
  probe?: boolean
  /** registrable domains of the sites the person named */
  named?: ReadonlySet<string>
}

export interface TextFlowLedger {
  record(runId: string, text: string, origin: string, profileId: ProfileId, label?: ReadLabel, url?: string, rawEntities?: readonly string[]): void
  check(runId: string, value: string, toOrigin: string, toProfileId: ProfileId, exempt?: (fragment: string) => boolean, opts?: TaintCheckOpts): TaintHit | null
  recordUserSecret(runId: string, value: string): void
  noteTwin(runId: string, origin: string, profileId: ProfileId, url: string, text: string | undefined): void
  twinTried(runId: string, origin: string, profileId: ProfileId, url: string): boolean
  wordsNotPublic(runId: string, words: readonly string[]): string[]
  /** GUARD FIX22 item 1 (counts only; decides nothing): of these words, those the run READ on a page not labelled public and that nothing public of the run shows */
  wordsReadNonPublic?(runId: string, words: readonly string[]): string[]
  /** PLAN-FIRST: the words of a web-search query that would carry distinctive text of a non-public page of the run (empty = none; the person's own words never count) */
  heldSearchWords?(runId: string, texts: readonly string[], ownTexts: readonly string[], extra?: { texts?: readonly string[]; hashes?: ReadonlySet<number> | readonly number[] }): string[]
  /** PLAN-FIRST: hashes of the words of the run's non-public reads plus `extraTexts` (very common words left out), capped; what a chat keeps for its later tasks */
  nonPublicWordHashes?(runId: string, extraTexts: readonly string[], max: number): { hashes: number[]; full: boolean }
  twinTargets(runId: string, words: readonly string[]): Array<{ origin: string; profileId: ProfileId; url: string }>
  publicReuseOf(runId: string): { count: number; from: string[]; to: string[] } | undefined
  recordNative(runId: string, pageUrl: string, text: string, profileId: ProfileId): void
  nativeShows(runId: string, pageUrl: string, value: string, profileId: ProfileId): boolean | undefined
  nativeHas(runId: string, pageUrl: string, fragment: string, profileId: ProfileId): boolean
  seenOn(runId: string, sites: ReadonlySet<string>, fragment: string, profileId?: ProfileId): boolean
  sourcesOf(runId: string, value: string, toOrigin: string, toProfileId: ProfileId): string[]
  echoedBy(runId: string, value: string, toOrigin: string, profileId?: ProfileId): boolean
  readsToken(runId: string, token: string, toOrigin: string, toProfileId: ProfileId): TaintHit | null
  readSources(runId: string): Array<{ origin: string; profileId: ProfileId }>
  hasForeignReads(runId: string, profileId: ProfileId): boolean
  forget(runId: string): void
  memoryIncomplete(runId: string): boolean
  incompleteOrigins(runId: string): string[]
  statsOf(runId: string): TaintMemoryStats | undefined
}

// the reference satisfies the interface as it is (a compile-time check; nothing runs)
export const _referenceSatisfiesInterface: (l: TaintLedger) => TextFlowLedger = (l) => l

/** The ledger the content guard uses: the TypeScript engine, always (no switch, no compiled core). */
export function createTextFlowLedger(): TextFlowLedger {
  return new TaintLedger()
}
