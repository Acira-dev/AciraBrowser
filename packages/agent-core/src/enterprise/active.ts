// SPDX-License-Identifier: AGPL-3.0-only
// The managed policy in force for this process, for the few places that cannot be handed it (the one door every model object comes through: providers/factory.ts). Set by the composition (enterprise/index.ts).
import type { ManagedPolicyService } from './managed-policy'

let current: ManagedPolicyService | undefined
export const setActiveManaged = (m: ManagedPolicyService | undefined): void => { current = m }
export const activeManaged = (): ManagedPolicyService | undefined => current
