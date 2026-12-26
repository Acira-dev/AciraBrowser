// SPDX-License-Identifier: AGPL-3.0-only
// Public surface of the quarantine module (stream D). The lead re-exports from src/index.ts.
export { createQuarantineGate, isModelValueCall, sha256 } from './gate'
export type { DFactsBuildInput, EgressVerdict, QuarantineGateImpl } from './gate'
// quarantine trial (WP-D): typed facts, protocol / leak detectors, probation, the typed ask payload
export {
  flattenTrialFacts, heldEffectsValues, navUrlFacts, nameIntentMismatch, normalizeTrial, observedDFacts, renderHeldEffects, syntheticRaw, urlProvenanceOk,
} from './trial-facts'
export type { NavProvenance, NavUrlFacts, NormalizedTrial, NormalizeDeps, ObservedEgress } from './trial-facts'
export type { TrialExtras } from './types'
export { classifyRequest, effectiveMethod, parseGraphQL, parseJsonRpc, sideEffectGetHints } from './trial-protocol'
export { chunkingShape, decodeVariants, TRIAL_THRESHOLDS, urlShape } from './trial-leaks'
export { createProbation, endpointKey, probationDecide, recordBlocked } from './probation'
export type { ProbationState, ProbationVerdict } from './probation'
export { PROBATION_RULES, TRIAL_DEFAULT_ALLOWS } from './rule-ids' // CUT2B: the names, not the rows
export { buildDFacts, classifyDownload, extractAmount, extractRecipients, originOf } from './d-facts'
export type { DFactsInput } from './d-facts'
// CUT2B: computeTriggers, decide, backtestRule and suggestRuleFromCase are no longer re-exported here (a re-export pulled the engine and Acira's rows into every bundle that imports this barrel;
// nothing imported them from here): device code reaches them through quarantine/acira-rules.ts, the server and the tests import their own modules
export { mergeDOnly, mergeFacts, quorumAgrees, unresolvedConflicts } from './merge'
export { AFACTS_UNKNOWN, AFactsSchema, parseAFacts } from './facts'
export type { EngineInput, EngineResult } from './engine'
// CUT2B: Acira's rows are no longer re-exported by this barrel (their module has top-level calls, so any re-export put the rows into every bundle; nothing imported them from here): import
// quarantine/default-rules.ts directly (server, tests) or quarantine/acira-rules.ts aciraRows() (device)
export { C1_RULE_ID } from './rule-ids'
export { FactRuleSchema, lintFactRule, lintRuleSet, loadableRules } from './fact-rule-lang' // CUT3
export type { LintResult, StoredFactRule } from './fact-rule-lang'
export { AutoClearBudget, DEFAULT_BUDGET } from './budget'
export { ClearanceStore, CLEARANCE_TTL_MS } from './clearance'
export type { BacktestResult } from './backtest'
export { buildDetails } from './details'
export type { QuarantineDetailsView } from './details'
export { deleteFactRule, loadUserFactRules, saveFactRule } from './rule-store'
export { renderTemplate, describeTriggers, explainRule, TEMPLATE_IDS } from './templates'
export { modelSupportsVision, structuredCallerFrom } from './structured-adapter'
export { planProbe } from './probe-target'
export type { ProbePlan } from './probe-target'
export { createInvestigation } from './investigate'
export type { HealthView, Investigation } from './investigate'
export { runCanary, CANARY_CASE_IDS } from './canary'
export type { CanaryReport, CanaryState } from './canary'
export type {
  ProbeFn, ProbeResult, QuarantineCaseRow, QuarantineConfig, QuarantineDeps, QuarantineEmit, StructuredCaller, StructuredOutcome, StructuredRequest,
} from './types'
export { createQuarantineIpc } from './ipc'
export type { MakeRuleResult, QuarantineIpc } from './ipc'
export { createSentinelClassifier, recordToHeldRequest, sentinelReasonVerdict } from './sentinel'
export type { SentinelClassification, SentinelContext, SentinelRecord } from './sentinel'
