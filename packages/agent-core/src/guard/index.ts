// SPDX-License-Identifier: AGPL-3.0-only
// SEAM1: the guard's decision seam. The dispatcher reaches guard decisions only through a `DecisionClient`.
export type * from './decision-client'
export { LocalDecisionClient, NotMovedYetError, localTables } from './local-decision-client'
export { DECISION_TIMEOUT_MS, guardCall } from './call'
// WIRE1: the remote client, the task lifecycle, the shadow log and the wiring that composes them (all behind `guard.endpoint` / `guard.mode`, off by default).
export { RemoteDecisionClient } from './remote-decision-client'
export type { Remote, RemoteDecisionDeps, RemoteFailure } from './remote-decision-client'
export { createTaskLifecycle, GuardTaskRefused, GUARD_RULES_VERSION } from './task-lifecycle'
export type { BeginInput, EndInput, GuardMode, GuardRefusalReason, GuardTaskHooks, TaskLifecycle, TaskLifecycleDeps } from './task-lifecycle'
export { createShadowLog, SHADOW_FILE } from './shadow-log'
export type { ShadowEntry, ShadowLog, ShadowStats } from './shadow-log'
export { createModeDecisionClient } from './mode-decision-client'
export { createGuardWiring } from './wiring'
export { createDeviceLinker, installUuid, keyHashOf } from './device-link' // WIRE4 (part 3): the install is linked to the signed-in account
export type { DeviceLinker, LinkResult } from './device-link'
export { guardBuildConfig, guardEndpointOk, guardOriginOf } from './build-config' // FIX2 (L1): endpoint, keys and mode come from the build, not from settings
export type { GuardWiring, GuardWiringEnv, GuardWiringOptions } from './wiring'
