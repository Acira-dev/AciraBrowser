// SPDX-License-Identifier: AGPL-3.0-only
// Stream R public surface. The lead wires `createAgentRuntime(deps)` in src/index.ts; desktop/agent/agent-main.cjs
// calls it. Stubs (stubs.ts) stand in for C (policy/guard), D (quarantine) and E (grants) until they land.

import { AgentRuntimeImpl } from './run-manager'
import type { AgentRuntime, RuntimeDeps } from './types'

export function createAgentRuntime(deps: RuntimeDeps): AgentRuntime {
  return new AgentRuntimeImpl(deps)
}

export { AgentRuntimeImpl, extractOrigins, RuntimeError } from './run-manager'
export type { RunRow } from './run-manager'
export { Dispatcher, toolErr } from './dispatcher'
export type { DispatchCall, GateDeps } from './dispatcher'
export { Approvals } from './approvals'
export type { ApprovalOutcome, ApprovalRow, ApprovalStatus, NewApproval } from './approvals'
export { Ledger, computeReceipt } from './ledger'
export type { RunEventPayload } from './ledger'
export { Run } from './run'
export type { InflightOp, QueuedMessage, TakeoverLock, TakeoverReason, WorkerRec } from './run'
export { RunBudgetTree, RUNTIME_LIMITS, describeLimit } from './budget'
export type { RunLimits, RuntimeStopReason } from './budget'
export { ChunkBuffer, ChunkHub } from './chunk-buffer'
export type { ChunkEnvelope, ChunkStreamEnd } from './chunk-buffer'
export { WriteLocks, lockKey, LockAbortedError } from './write-locks'
export { TabRegistry } from './tab-registry'
export type { TabClaimRec } from './tab-registry'
export { Takeover } from './takeover'
export { Workers } from './workers'
export type { WorkerResult, WorkerTask } from './workers'
export { ToolRegistry } from './registry'
export { createRuntimeTools } from './runtime-tools'
export { actionDigest, actionIdentity } from './digest'
export { buildDFacts } from './dfacts'
export { createStubGate, InMemoryRules, StubGrants, StubGuard, StubPolicy, StubQuarantine } from './stubs'
export type {
  AccountHooks,
  AgentFactory,
  AgentRuntime,
  AnswerResult,
  ExternalRunHandle,
  ExternalRunInput,
  GateGuard,
  GateQuarantine,
  GuardExt,
  ModelResolution,
  ProfileEvaluator,
  ProviderLookup,
  QuarantineExt,
  RulesPort,
  RuntimeDeps,
  RuntimeHooks,
  RuntimeSettings,
  SendInput,
  SendResult,
  StartRunInput,
  StopReport,
} from './types'
