// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT: what a cut bundle carries INSTEAD of guard/local-decision-client.ts (packages/agent-core/scripts/guard-cut.mjs swaps it at build time). The same exports, no decision logic:
//   - every method of `LocalDecisionClient` fails with the remote failure marker of "no server for this call" (`RemoteFailed('no_task')`): each call-site wrapper (guard/calls.ts, task-permit.ts)
//     answers its fail-closed value, and in enforce mode (the only mode of a cut build) guard/away-decision-client.ts `awayCall` routes the call to the strict away client;
//   - the tables are the strict built-ins (./strict-builtins.ts), the limit numbers are the device's own counters' built-in numbers (a floor: they can only be lowered by the server);
//   - `PERMIT_FLOOR` is 'limits': guard/task-permit.ts floors a server permit by its limit numbers only (the device has no reading of the words of its own here).
import type {
  BacktestRecord, BacktestResult, AnswerNote, AskInput, AskOutcome, CaseFeatures, CaseOutcome, ClickEffectDecision, ClickEffectFeatures, DecisionClient, DoubtDecision, DoubtFeatures, EgressDecision, EgressFeatures,
  ExplainRecord, HeldDoubtFeatures, LearnOutcome, Permit, PermitLimits, PermitRequest, RequestFeatures, RequestOutcome, SignedTables, SiteGrid, StepRecord, StepVerdict, TriggerFeatures,
  TypingTrafficFeatures, TypingTrafficResult,
} from './decision-client'
import type { Trigger } from '../contracts'
import { DUPLICATE_WINDOW_MS, EFFECT_LIMITS } from '../runtime/effect-limits'
import { DEFAULT_BUDGET } from '../quarantine/budget'
import { RemoteFailed } from './remote-decision-client'
import { strictTables } from './cut/strict-builtins'

export class NotMovedYetError extends Error {
  constructor(what: string) {
    super(`not_moved_yet: ${what}`)
    this.name = 'NotMovedYetError'
  }
}

export const PERMIT_LIFETIME_MS = 30 * 60_000
/** How guard/task-permit.ts floors a permit that is not the plain local client's: 'limits' here (see the header). */
export const PERMIT_FLOOR: 'own' | 'limits' = 'limits'

export function localLimits(): PermitLimits {
  return { send: EFFECT_LIMITS.send, buy: EFFECT_LIMITS.buy, add: EFFECT_LIMITS.add, duplicateWindowMs: DUPLICATE_WINDOW_MS, autoClear: { ...DEFAULT_BUDGET } }
}

export function localTables(): SignedTables {
  return strictTables()
}

/** No decision on this device: the typed failure every wrapper fails closed on. */
const none = (): never => { throw new RemoteFailed('no_task') }

export class LocalDecisionClient implements DecisionClient {
  async ask(_i: AskInput): Promise<AskOutcome> { return none() }
  async answered(_i: AnswerNote): Promise<LearnOutcome> { return none() }
  async egress(_i: EgressFeatures): Promise<EgressDecision> { return none() }
  async doubt(_i: DoubtFeatures): Promise<DoubtDecision> { return none() }
  async heldDoubt(_i: HeldDoubtFeatures): Promise<DoubtDecision> { return none() }
  async clickEffect(_i: ClickEffectFeatures): Promise<ClickEffectDecision> { return none() }
  async typingTraffic(_i: TypingTrafficFeatures): Promise<TypingTrafficResult> { return none() }
  async tables(): Promise<SignedTables> { return localTables() }
  async decideCase(_i: CaseFeatures): Promise<CaseOutcome> { return none() }
  async triggers(_i: TriggerFeatures): Promise<Trigger[]> { return none() }
  async permit(_i: PermitRequest): Promise<Permit> { return none() }
  async step(_i: StepRecord): Promise<StepVerdict> { return none() }
  async explain(_i: ExplainRecord): Promise<SiteGrid> { return none() }
  async request(_i: RequestFeatures, _p?: Permit): Promise<RequestOutcome> { return none() }
  async backtest(_i: BacktestRecord): Promise<BacktestResult> { return none() } // FIX4 (item 4)
}
