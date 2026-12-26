// SPDX-License-Identifier: AGPL-3.0-only
// Public entry of @acira/agent-core (bundled to desktop/agent/agent-core.cjs).
// OWNED BY THE INTEGRATOR. Explicit named exports only (no `export *` from stream barrels) so generic names from
// different streams can never collide. Electron needs: createAgentApp (agent-main.cjs) / createAciraCore, createStore,
// and the contract types. Everything else is here for tests, harnesses and the other streams' tooling.
export * from './contracts'

// ---- composition root (the one call that wires every stream) ----------------------------------------------------
export { createAciraCore, createAgentApp } from './compose'
// SEC-R110: how many hosted coding agents' process-tree kills are still in flight (the shell does not close its window or restart for an update while it is above 0)
export { pendingTreeKillCount } from './acp/proc'
// ---- Acira Guard, device side: the connection to the safety server (install key, signed envelope, link away/back) ----
export { createGuardNet, createGuardLink, GUARD_MESSAGES, defaultTransportFactory } from './guard/net'
export type { GuardNet, GuardConnection, GuardLink, GuardLinkEvent, GuardResult } from './guard/net'
// WIRE1: the wiring of the guard (remote decisions, the task lifecycle, the shadow log); nothing is constructed without a configured endpoint.
export { createGuardWiring, GuardTaskRefused, guardBuildConfig } from './guard'
export type { GuardMode, GuardTaskHooks, GuardWiring, GuardWiringOptions } from './guard'
export type {
  AciraCore,
  AciraCoreOptions,
  AgentApp,
  AgentAppDeps,
  IpcCtx,
  IpcHandler,
  IpcName,
  PhoneServerLike,
  ProbeLike,
  VaultFillLike,
  VaultHooks,
} from './compose'

// ---- F: store -----------------------------------------------------------------------------------------------------
export { createStore, MIGRATIONS, REPO_TABLES, StoreTooNewError } from './store'
export type { AgentStore, CreateStoreOptions, FrameDeleteFilter, StorePaths } from './store'

// ---- R: runtime + replay ------------------------------------------------------------------------------------------
export {
  createAgentRuntime,
  createStubGate,
  computeReceipt,
  Dispatcher,
  RuntimeError,
  RUNTIME_LIMITS,
} from './runtime'
export type {
  AccountHooks,
  AgentFactory,
  AgentRuntime,
  AnswerResult,
  ChunkEnvelope,
  ExternalRunHandle,
  ExternalRunInput,
  GateGuard,
  GateQuarantine,
  GuardExt,
  ModelResolution,
  ProfileEvaluator,
  QuarantineExt,
  RulesPort,
  RuntimeDeps,
  RuntimeHooks,
  RuntimeSettings,
  SendInput,
  SendResult,
  StartRunInput,
  StopReport,
} from './runtime'
export { buildReplay } from './runtime/replay-of'
export { buildReplayPlan, FlightRecorder, FRAME_RETENTION_MS, frameAt, stateAt, createProtectedReplay, isSealedFrame, ProtectedReplay, PROTECTED_MAGIC } from './replay'
export type { ReplayFrameRef, ReplayMarker, ReplayPlan, ReplayState, ReplayStep } from './replay'
// board #4: the shell's screenshot mask blurs the fields the snapshot hides, with the snapshot's own classifier
export { classifyField } from './cdp/target-facts'

// ---- B: providers + agent loop -----------------------------------------------------------------------------------
export {
  resolveModel,
  createLanguageModel,
  testConnection,
  detectLocalProviders,
  listModels,
  RECOMMENDED_MODELS,
  toChatErrorText,
  redactText,
} from './providers'
export { createAciraAgent, createChatAgent, buildSystemPrompt, generateStructured, BudgetTracker } from './agent'

// ---- A: CDP + browser tools --------------------------------------------------------------------------------------
export {
  createBrowserTools,
  browserTools,
  resolveTargetFacts,
  collectEvidence,
  disposePageSessions,
  detectHumanCheck,
  detectLoginWall,
  classifyHumanCheck,
  classifyLoginWall,
} from './tools'
export type { HumanCheck, HumanCheckFinding, HumanCheckKind, HumanCheckState, LoginWall, LoginWallKind } from './tools'

// ---- C: policy ---------------------------------------------------------------------------------------------------
export {
  createContentGuard,
  createPolicyEngine,
  createPolicyEngineCore,
  createProposeTaskRulesTool,
  createRulesIpc,
  createRulesPort,
  RulesService,
  configurePaymentFrames,
} from './policy'
export type { ContentGuardImpl, PolicyService } from './policy'
// premium pass: the host tells the core which AI is connected, so the sentences it writes name it (say.ts)
export { setSayAi } from './say'

// ---- D: quarantine -----------------------------------------------------------------------------------------------
export { createQuarantineGate, createQuarantineIpc, loadUserFactRules, saveFactRule, structuredCallerFrom } from './quarantine'
export type { EgressVerdict, QuarantineGateImpl } from './quarantine'
// quarantine trial (WP-D): sentinel glue for the shell's always-on egress sentinel, probation P1-P3, the typed ask payload
export {
  createProbation, createSentinelClassifier, heldEffectsValues, probationDecide, recordBlocked, recordToHeldRequest, renderHeldEffects, sentinelReasonVerdict,
} from './quarantine'
export type { ProbationState, ProbationVerdict, SentinelClassification, SentinelContext, SentinelRecord } from './quarantine'
export { classifyTargetName } from './quarantine/target-lexicon'

// ---- E: profiles + cross-profile grants --------------------------------------------------------------------------
export { createProfileService, ProfileService, GrantStoreImpl, evaluateForProfile, siteKey, requiredOp } from './profiles'
export type { GrantAnswerResult, GrantEdits, GrantView, PendingGrantView } from './profiles'

// ---- V: vault tools + capture-withhold registry ------------------------------------------------------------------
export {
  createVaultTools,
  vaultTools,
  fillSavedTotpTool,
  fillGeneratedPasswordTool,
  saveGeneratedPasswordTool,
  markCaptureWithheld,
  isCaptureWithheld,
  clearCaptureWithheld,
  addWithheldFields,
  withheldFields,
  isUserPickedFile,
  forgetVaultRun,
} from './vault'
export * as mailCode from './vault/mail-code'
export * as mailLink from './vault/mail-link'

// ---- P: Acira Cloud (accounts, plans, included AI) ----------------------------------------------------------------
export { createCloud } from './cloud'
export type { Cloud, CloudOptions } from './cloud'
// the whole cloud surface, namespaced (no name clashes): core.cloud.createCloud, core.cloud.CloudError, ...
export * as cloud from './cloud'

// ---- G: platform (MCP server, connectors, scheduler, memory, skills) ---------------------------------------------
export { createPlatform, createRuntimePort, EventHub, McpEndpoint } from './mcp'
export type { Platform, PlatformDeps } from './mcp'

// ---- I4: the person's own coding agent (Claude Code / Codex CLI / Gemini CLI) hosted over ACP --------------------------
export { createAcpService, AcpHost, AcpHostError, ACP_AGENTS } from './acp'
export type { AcpService, AcpStatus, AcpAgentView, AcpAgentId } from './acp'
