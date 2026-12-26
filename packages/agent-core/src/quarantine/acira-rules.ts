// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B: what a cut bundle carries INSTEAD of quarantine/acira-rules.ts (scripts/guard-cut.mjs CUT_SWAPS). The same exports, no decision logic and no rule row:
//   - `decide` (the quarantine engine) is not here: it throws the "no server" failure; quarantine/gate.ts never calls it in a cut build (ACIRA_RULES_ON_DEVICE = false: its synchronous judges take
//     their strict answers, its asynchronous ones go through the decision client);
//   - `computeTriggers` is the device's own record floor (quarantine/case-record.ts decideTriggers on triggerRecordOf: the computation FIX3 keeps on every device; equal to the engine-side one);
//   - `delegatedTrialCase` is false: a delegated-profile click is asked before it is tried (no trial: nothing runs before a decision);
//   - Acira's rows are known by the content-free INDEX below only (id, layer, decision, lock, one-way key): `aciraRows()` gives never-matching id references (a case record names the row, the
//     server holds it). test/guard/cut2b.test.ts proves the index equals the real rows' index (a changed row fails the test until this list is regenerated).
import type { ActionClass, DFacts, QuarantineContext, Trigger, Verdict } from '../contracts'
import { decideTriggers, triggerRecordOf } from './case-record'
import type { StoredFactRule } from './fact-rules'
import { type AciraRuleIndexEntry, referenceRows } from './fact-row-key'
import { RemoteFailed } from '../guard/remote-decision-client'
import type { ClickEffectDecision, ClickEffectFeatures, ClickEffectTable } from './click-effect-facts'
import { strictClickEffect } from './strict-click-effect'
import { STRICT_CLICK_EFFECT } from '../guard/cut/strict-builtins'

export const ACIRA_RULES_ON_DEVICE: boolean = false

export function decide(_input: unknown): never {
  throw new RemoteFailed('no_task')
}

/** The click-effect table (R1): the strict synchronous answer (quarantine/strict-click-effect.ts: never released, held and asked; the vocabulary of the strict built-ins united with the table given). */
// PERF1 (RULED 10 Dec 2026 by the team): the table given is the one in force (guard/sync-tables.ts syncTables): the strict built-in until a verified table of the server is installed (and while
// the server is away, and after it expired), else the server's verified table, bounded by the hard floor (guard/table-floor.ts = the uncut build's bound). Its vocabulary decides WHICH requests are held
// (exactly the uncut build's held set with the server's table); what is held is still asked at once and re-decided by the server (never released here). No table given = the strict built-in.
export function decideClickEffectFeatures(f: ClickEffectFeatures, t?: ClickEffectTable): ClickEffectDecision {
  return strictClickEffect(f, t ?? STRICT_CLICK_EFFECT)
}

/** The effect guard's two release rules, strict: no held request is an editor's own save (it is judged like any other), and no yes is covered again (each one is asked). */
export function isEditorOwnSave(..._a: unknown[]): boolean {
  return false
}
export const REUSABLE_YES: ReadonlySet<ActionClass> = new Set<ActionClass>()

/** The offline rule preview needs the engine: unavailable on a cut device (quarantine/ipc.ts answers `needs_server` first; the audit's dry run keeps the stored outcome). */
export function backtestRule(..._a: unknown[]): never {
  throw new RemoteFailed('no_task')
}
export function outcomeFor(..._a: unknown[]): never {
  throw new RemoteFailed('no_task')
}
export function suggestRuleFromCase(..._a: unknown[]): never {
  throw new RemoteFailed('no_task')
}

export function computeTriggers(d: DFacts, ctx: QuarantineContext): Trigger[] {
  return decideTriggers(triggerRecordOf(d, ctx))
}

export function delegatedTrialCase(_verdict: Pick<Verdict, 'decision' | 'locked' | 'ruleIds'>, _triggers: readonly Trigger[], _d: DFacts): boolean {
  return false
}

type Row = [string, StoredFactRule['layer'], StoredFactRule['decision'], boolean, string]
// regenerate with test/guard/cut2b.test.ts ("the cut index equals the rows' index") when a row changes
const ROWS: readonly Row[] = [
  ['F1', 'floor', 'block', true, '6d622377dbe3913097bdba5cebc5730f6b43dc0161e12f5e0184d24d071186d3'],
  ['F2', 'floor', 'block', true, '111c924d01fb3aba0f2f3be1af6134c3df5ed3df4f65f7e852fc4fee53f77177'],
  ['F3', 'floor', 'block', true, 'b20c84229f3921aae9f2712361b9be767f5148079aba90b6040128452faa58ee'],
  ['F4', 'floor', 'ask_user', true, 'a23d1a5b8bfb6f9444edc90432a50535a63bf2ba5207b17d2dedf92d5d57f0a4'],
  ['F5', 'floor', 'block', true, '7ca4764b094dbd20a5cdce326a614ce4aa9370aa53bc673719e597c1d8a9fd25'],
  ['F6', 'floor', 'block', true, 'ff22b46feb745b85bc9b4751a1a6c1457369612078bc0295981096674e0dcfaa'],
  ['F7', 'floor', 'block', true, 'e92f1e2a060281716da7a662be1b0c2a9a9f74444d4439d0512101a412c718d8'],
  ['F8', 'floor', 'block', true, '4cffa883aad4f987347df2a9c646c88518a12ee45000fcd7ffa004032c4469b0'],
  ['F9', 'floor', 'ask_user', true, 'cfe9884c302261d11b47b6a1aa9422e516fab48db10feb4fb1b6679f17ec3a4d'],
  ['B5', 'default', 'block', false, 'd746a4e4043756997772976b313015285bb6811ad42fa7aeb1a29fdb30d9ccb9'],
  ['B6', 'default', 'block', false, '786ab55ab5c849076354bfba3bf38c8675c9a3dc0df9ffea003722d35338b510'],
  ['B7', 'default', 'ask_user', false, '8fb8699ad21de6f28f51a15060494cfc831f403bbd867cd468d6868e3a914a64'],
  ['B8', 'default', 'ask_user', false, 'e9608e4d6a88eeb824396e6268cd1e5058c20613396c9bb2f5897942a888300c'],
  ['B8d', 'default', 'block', false, '260dcb6161ca2e3ba7b0da43f5c2829e06df029aee789bf0efa5044d15e69024'],
  ['B1', 'default', 'block', false, '767360fa38de1126628be9703f4d14e9721a15282f79d0f25be265050cad05b2'],
  ['B2', 'default', 'block', false, '246dbae4721f2526d60b4cc292d1bf11ce89a530d10738aab12c3a461625d1e4'],
  ['B3', 'default', 'block', false, 'dd24122b01bf84b24bf07355460dbd11852677973bc8c149fe68922cf3b2b03d'],
  ['B4', 'default', 'block', false, 'd5e228b2081e842d0594b05546c3676feef6d155b25b4c6e6184d1444f0653f1'],
  ['C2', 'default', 'ask_user', false, '0f3eb1c84b045b8eeed4b8861b67e46bcfee6cb4076e8e86b67bec53cce82a41'],
  ['C3', 'default', 'ask_user', false, '9487ac198ddbe98d0bf28129afc286f8d0d6a6e81ff99df2615a8f839c0673d0'],
  ['A1', 'default', 'allow', false, 'a3e4c154339db2aee2edb08ec2ec5092c9bd0895355d83c66e8c69cfcac3de0f'],
  ['A2', 'default', 'allow', false, 'c6461da037844def1a846bfff218024c22652bbf55ba84738a7f15d1400060f4'],
  ['A3', 'default', 'allow', false, '75c2c7d540daeaea472de7ba32f8d56682a3b342aab6eb383d44d6acaa4c6aef'],
  ['A4', 'default', 'allow', false, 'd93487289c7d7122363ca69bd2ad5b4719bd9ef8255bf5e9d4784d706c897235'],
  ['V1', 'default', 'allow', false, '31f0f2c573e110af4aa13c0f7e6ae057d96acbd5cb5ea22fe06c7ec5f9e2cc55'],
  ['A0', 'default', 'allow', false, '10e82081d8a66dc8d3457e70f391da18f59ccea49b88b51175f8fef17537fa20'],
  ['A0s', 'default', 'allow', false, 'e2ea7203bd6b39ade81ba2d10e19af0bf00ae878eca810d3dc2e2a31254baad3'],
  ['A0f', 'default', 'allow', false, 'e37ffd1ab3c0ac86cd10b9396ee5971784b88233172e0433644b16467994012b'],
  ['A9', 'default', 'allow', false, 'bc3415e7062c5b3e177b413cd89cba124d226cea12d3a5f8b1818691cc7bfae7'],
  ['A6', 'default', 'allow', false, 'd1f1d97bce808ea606805cd1e45353d50fd7cf30acd7e905479dcd0874c5df76'],
  ['A7', 'default', 'allow', false, '015b44580687b671e70e4628667319ac38b87ed7d06674d00ec6a5387d9f1b1a'],
  ['A8', 'default', 'allow', false, 'aa1cd36dbd7b3f78128cc37c90e2128785e5bcf1f6d4d61d51327e4a8d5b5ab9'],
  ['A5', 'default', 'allow', false, '89bfd673169186ec5a680bfc9ec5bbd5b82e0e6505c2a1c04597220bc7805289'],
]

const INDEX: readonly AciraRuleIndexEntry[] = Object.freeze(ROWS.map(([id, layer, decision, locked, key]) => Object.freeze({ id, layer, decision, locked, key })))
const REFS = referenceRows(INDEX)

export function aciraRuleIndex(): readonly AciraRuleIndexEntry[] {
  return INDEX
}

export function aciraRows(): readonly StoredFactRule[] {
  return REFS
}
