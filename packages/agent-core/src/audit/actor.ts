// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 1a: WHO acted, on every record of the audit trail. Four kinds of actor, nothing else:
//   person  a real person: the panel, the phone, the browser itself (a trusted input while they had control)
//   agent   Acira's agent: which AI connection and model, which chat and run, and its role (lead, helper, a coding agent Acira hosts, an outside app)
//   vault   a trusted fill from the person's saved logins and cards (the agent asked, the vault typed; the value is never in the record)
//   system  Acira's own deterministic engine: the rules, the safety check, the schedule, the managed policy, the limits
// and WHO APPROVED a decision: the person at this computer, the person on the phone, a saved rule, the plan card, the built-in default, a timeout, Stop, or no one (nothing needed asking).
// Pure types and small functions; audit-log.ts stamps every row with them and the export carries them unchanged.

export const ACTOR_KINDS = ['person', 'agent', 'vault', 'system'] as const
export type ActorKind = (typeof ACTOR_KINDS)[number]
export const ACTOR_ROLES = ['panel', 'phone', 'browser', 'tray', 'lead', 'helper', 'hosted', 'external', 'vault', 'engine', 'quarantine', 'schedule', 'policy', 'limits'] as const
export type ActorRole = (typeof ACTOR_ROLES)[number]

export interface AuditActor {
  kind: ActorKind
  role: ActorRole
  runId?: string
  chatId?: string
  /** An agent: the AI connection and model ("openai/gpt-4o", "ollama/qwen3:8b"). */
  connection?: string
  /** A helper's label. */
  helper?: string
  /** A hosted coding agent or an outside app by name. */
  client?: string
}

export const APPROVED_BY = ['person_here', 'person_phone', 'saved_rule', 'plan_card', 'engine_default', 'safety_check', 'timeout', 'stop', 'none'] as const
export type ApprovedByKind = (typeof APPROVED_BY)[number]
export interface AuditApproval { by: ApprovedByKind; /** The rule ids behind the decision (a saved rule, a task rule, a floor, a managed or limit rule). */ ruleIds?: string[] }

export const person = (role: Extract<ActorRole, 'panel' | 'phone' | 'browser' | 'tray'>, ctx: { runId?: string; chatId?: string } = {}): AuditActor => ({ kind: 'person', role, ...ctx })
export const system = (role: Extract<ActorRole, 'engine' | 'quarantine' | 'schedule' | 'policy' | 'limits'>, ctx: { runId?: string; chatId?: string } = {}): AuditActor => ({ kind: 'system', role, ...ctx })

/** Which kind of rule decided (by its id and layer): the approval of an allowed or asked step. */
export function approvalFromRules(ruleIds: readonly string[] | undefined, layers: ReadonlyMap<string, string> | undefined): AuditApproval {
  const ids = [...(ruleIds ?? [])]
  const layerOf = (id: string): string => layers?.get(id) ?? (id.startsWith('floor.') ? 'floor' : id.startsWith('default.') || id.startsWith('posture.') ? 'default' : id.startsWith('managed.') || id.startsWith('limit.') ? 'managed' : id.startsWith('task_') || /^card[_:]/.test(id) ? 'task' : /^(q|qr|fact)\./.test(id) ? 'safety' : 'user')
  const layers2 = ids.map(layerOf)
  const by: ApprovedByKind = layers2.includes('user') ? 'saved_rule' : layers2.includes('task') ? 'plan_card' : layers2.includes('safety') ? 'safety_check' : 'engine_default'
  return { by, ...(ids.length ? { ruleIds: ids.slice(0, 6) } : {}) }
}
