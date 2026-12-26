// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2: the public surface of the Connect component. Import from '@browser/features/connect-ai' (the panel) or './features/connect-ai' (the browser).
export { ConnectAI, signInStartedAt } from './ConnectAI'
export { BrandMark, markIdFor, markOfId, hasMark } from './marks'
export type { MarkId } from './marks'
export { entriesFrom, entryFromPreset, keyEntries, localEntries, otherEntry, visibleFields, missing as missingFields } from './entries'
export { ToneImage } from './parts'
export { createSetupConnectApi, coreLines } from './setupApi'
export type { SetupAsk } from './setupApi'
export { explainFailure, keyErrorWords, failure } from './words'
export type { PresetLike } from './entries'
export { ct, ctLine, setConnectText, setConnectSay, CONNECT_EN } from './strings'
export type { ConnectId, ConnectText, CoreLine, CoreSay } from './strings'
export { AgentSheet, LimitedBadge, LimitedSheet } from './agentSheet'
export type { LimitedAgent } from './agentSheet'
export { visiblePlans, planName, KEY_FOR_PLAN } from './plans'
export type {
  AgentRow, ConnectAIProps, ConnectApi, ConnectHandle, ConnectOutcome, ConnectView, FieldSpec, FoundAgent, FoundItem, FoundKey, FoundReport, FoundServer, PlanView, ProviderEntry, WayId,
} from './types'
