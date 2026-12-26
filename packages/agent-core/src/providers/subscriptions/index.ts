// SPDX-License-Identifier: AGPL-3.0-or-later
// "Use your subscription" (builder I1): sign in with an AI plan instead of an API key.
export { COPILOT_HEADERS, copilotApiOf, isSubscriptionId, kindForApi, SUBSCRIPTION_IDS, subscriptionKindOf, SUBSCRIPTIONS } from './defs'
export type { SubscriptionApi, SubscriptionCredential, SubscriptionDef, SubscriptionId, SubscriptionModel } from './defs'
export { adaptClaudeBody, adaptCodexBody, copilotInitiator, createSubscriptionFetch, limitResponse, parseGeminiUrl, signedOutResponse, sseToFinalJson, unwrapCodeAssistSse } from './fetch'
export type { AuthSource, SubscriptionFetchOptions } from './fetch'
export { copilotBaseFromToken, FLOWS, maskAccount, parseCopilotModels, parsePasted } from './flows'
export type { SignInIO, SignInProgress, SubscriptionFlow } from './flows'
export { createSubscriptionModel, setSubscriptionRuntime, SUBSCRIPTION_PLACEHOLDER_KEY } from './model'
export type { SubscriptionRuntime } from './model'
export { deviceAnswer, pkcePair, pollDeviceCode, startLoopback, SubscriptionError } from './oauth-util'
export type { SubscriptionErrorCode } from './oauth-util'
export { createSubscriptionService, SUBSCRIPTION_PROVIDER_PREFIX, subscriptionProviderId } from './service'
export type { SubscriptionPort, SubscriptionService, SubscriptionServiceDeps, SubscriptionView } from './service'
