// SPDX-License-Identifier: AGPL-3.0-only
export { createLanguageModel, DEFAULT_BASE_URLS, isLocalProvider, ProviderConfigError, serializesReasoningContent } from './factory'
export type { CreateModelOptions } from './factory'
export { testConnection, TEST_CONNECTION_TIMEOUT_MS } from './test-connection'
export type { ConnectionTestResult, TestConnectionOptions } from './test-connection'
export { createDetector, detectOnComputer, DETECT_TIMEOUT_MS, ENV_KEY_SOURCES } from './detect'
export type { DetectionReport, DetectOptions, Detector, FoundApiKey, FoundCodingAgent, FoundLocalServer } from './detect'
export { detectLocalProviders, DEFAULT_LMSTUDIO_HOST, DEFAULT_OLLAMA_HOST, LOCAL_PROBE_TIMEOUT_MS } from './local-detect'
export type { DetectLocalOptions, LocalModel, LocalProviderDetection } from './local-detect'
export {
  contextWindowFor,
  DEFAULT_CONTEXT_WINDOW_BY_KIND,
  defaultModelFor,
  findRecommendedModel,
  isExperimentalModel,
  RECOMMENDED_MODELS,
  supportsImagesFor,
} from './models'
export type { ModelTier, ModelVerification, RecommendedModel } from './models'
export { buildReasoningConfig } from './reasoning'
export type { AgentReasoningConfig, ReasoningEffort, ReasoningLevel } from './reasoning'
export { CHAT_ERROR_CODES, parseChatError, serializeChatError, toChatError, toChatErrorText } from './chat-error'
export type { ChatError, ChatErrorCode, ChatErrorContext } from './chat-error'
export { errorToText, REDACTED, redactText } from './redact'
export type { RedactOptions } from './redact'
export { listModels, LIST_MODELS_TIMEOUT_MS } from './list-models'
export type { ListedModel, ListModelsOptions, ListModelsResult } from './list-models'
export { resolveModel } from './resolve'
export type { ProviderResolver, ResolvedModel } from './resolve'
export { createScriptedModel, loadMockScript, mockModelFromEnv, MOCK_MODEL_ENV, parseMockScript } from './mock-model'
export type { MockScript, MockStep, MockToolCall, ScriptedModel } from './mock-model'
export { estimateCostUsd, parseOpenRouterPricing, pricingFor, pricingForRun, UNKNOWN_PRICE_ASSUMED_USD_PER_M, unknownPriceTokenCap } from './pricing'
export type { ModelPricing, UsageForCost } from './pricing'
export { buildChain, createFallbackModel, decideFallback, describeSwitch, isLocalOnlyAllowed, labelOf } from './fallback'
export type { ChainCandidate, FallbackDecision, FallbackHandle, FallbackModel, FallbackOptions, FallbackSwitch } from './fallback'
export { ChainRefusedError, CHAIN_REFUSED_MESSAGE, isChainRefused } from './chain-refused'
export { resolveModelChain } from './resolve'
export type { ChainResolver, ResolvedModelChain, ResolveChainOptions } from './resolve'
export {
  derivedModelName,
  ensureOllamaContext,
  getOllamaContext,
  OLLAMA_CONTEXT_TIMEOUT_MS,
  OLLAMA_DEFAULT_TARGET_CONTEXT,
  OLLAMA_MIN_AGENT_CONTEXT,
  ollamaRoot,
  pickNumCtx,
} from './ollama-context'
export type { EnsureContextResult, OllamaContextInfo, OllamaContextOptions } from './ollama-context'
