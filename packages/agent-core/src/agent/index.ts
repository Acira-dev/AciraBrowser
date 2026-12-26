// SPDX-License-Identifier: AGPL-3.0-only
export { createAciraAgent, createChatAgent } from './create-agent'
export type {
  AciraAgent,
  AciraProviderInfo,
  AgentRunResult,
  AgentStepInfo,
  AgentToolCallInfo,
  CreateAciraAgentOptions,
  StreamUIOptions,
  UIChunkStream,
} from './create-agent'
export { BudgetTracker, DEFAULT_MAX_ABSOLUTE_WALL_MS, DEFAULT_MAX_COST_USD, defaultRunCostCapUsd, toTracker } from './budget'
export type { AgentStopReason, BudgetInput, BudgetLimit, BudgetSnapshot, RunBudget } from './budget'
export { buildSystemPrompt, STANDARD_TOOL_NAMES } from './prompt'
export type { AciraPosture, AciraPromptContext, PromptAccount, PromptMemory, PromptTab } from './prompt'
export { agentIdentityLine, identityLine, identityOfProvider, modelDisplayName } from './model-identity'
export type { ModelAccess, ModelIdentity } from './model-identity'
export { sanitizeBlockForPrompt, sanitizeForPrompt } from './sanitize'
export { generateStructured, STRUCTURED_DEFAULT_TIMEOUT_MS } from './structured'
export type { StructuredFailureCode, StructuredImage, StructuredRequest, StructuredResult } from './structured'
export { buildToolSet, capForWindow, extractMedia, looksLikeNotFoundPage, toolResultToModelOutput, visionModeFor } from './tool-adapter'
export type { MediaItem } from './tool-adapter'
export { computeBudget, createCompactionPrepareStep, discountLastStep, estimateTokens, estimateTotalTokens } from './compaction'
export type { CompactionConfig, CompactionInfo, CompactionStage } from './compaction'
export { getMessageNormalizationOptions, normalizeMessagesForModel, stripReasoningFromModelMessages } from './message-normalization'
export type { MessageNormalizationOptions } from './message-normalization'
export { AGENT_LIMITS } from './limits'
export { pruneStaleToolOutputs, DEFAULT_PRUNABLE_TOOLS } from './stale-output'
export type { StaleOutputOptions } from './stale-output'
export { announceNudgeMiddleware, EMPTY_NUDGE_TEXT, FILE_NUDGE_PREFIX, missingFileNudge, SEARCH_FIRST_NUDGE_TEXT, gaveUpAfterNotFound, looksLikeAnnouncedAction, looksLikeAskedPermission, NOT_FOUND_MARK, NOT_FOUND_NUDGE_TEXT, NUDGE_TEXT, nudgeTextFor, PERMISSION_NUDGE_TEXT, RULES_NUDGE_TEXT } from './announce-nudge'
export { createToolCallRepair, fixActSteps, inferActKind, isCutOffArguments, normalizeToolName, parseLooseJson, repairShape } from './repair'
export type { RepairInfo } from './repair'
export { extractTextToolCalls, textToolCallMiddleware } from './text-tool-calls'
export { COMPACT_CONTEXT_THRESHOLD, COMPACT_DROPPED_TOOLS, planAgent, reduceTools, resolveAgentProfile, resultCapChars, shortenDescription } from './profile'
export type { AgentPlan, AgentProfile, AgentProfileInput } from './profile'
export { withRollingCacheBreakpoint } from './create-agent'
export { injectFindings, NOTE_MAX_LINE_CHARS, NOTES_MAX_CHARS, RunNotes } from './notes'
export type { NoteResult } from './notes'
export { DEFAULT_PREFETCH_TIMEOUT_MS, ensureEnvelope, injectPageContext, looksLikePageQuestion, namesOtherSite, OMITTED_NOTE, renderPageContext, resolvePrefetch, TRUNCATED_NOTE } from './prefetch'
export type { PagePrefetch, PrefetchSource, RenderPageContextOptions } from './prefetch'
export { ATTACHMENT_LIMITS, attachmentContent, attachmentSummaryText, defaultExtractPdfText, estimatePdfPages, injectAttachments, prepareAttachments, scanForInjection, sniffMediaType, supportsNativePdf, wrapUntrustedFile } from './attachments'
export type { AttachmentFile, AttachmentKind, PdfTextResult, PrepareAttachmentsOptions, PreparedAttachments, PreparedFile, PreparedPart } from './attachments'
export { pickOpenTab, pointsAtOpenTab, renderOpenTabs, renderPagePending, siteLabel, type OpenTab } from './open-tabs'
