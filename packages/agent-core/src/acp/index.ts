// SPDX-License-Identifier: AGPL-3.0-only
// I4: host the person's own coding-agent CLI (Claude Code, Codex CLI, Gemini CLI) as the brain of an Acira task, over the Agent Client Protocol.
export { AcpHost, AcpHostError } from './host'
export type { AcpHostDeps, AcpStartInput } from './host'
export { createAcpService, locateBundledAdapters } from './service'
export { defaultSpawner, childProcessSpawner, utilityProcessSpawner, UTILITY_WRAPPER_SOURCE } from './proc'
export type { AcpProcess, Spawner } from './proc'
export type { AcpService, AcpServiceDeps, AcpStatus } from './service'
export { detectAgents, geminiFlagsFrom, parseClaudeStatus, parseCodexStatus, versionOf } from './detect'
export type { DetectedAgent } from './detect'
export { AcpClient, AcpError } from './client'
export { decidePermission, isAciraTool, buildPrompt, sessionMetaFor, ACIRA_OPERATING_NOTES } from './policy'
export { ACP_AGENTS, ACP_AGENT_IDS, ACP_POLICY, DEFAULT_ACP_BUDGETS, acpProviderId, parseAcpProviderId } from './types'
export type { AcpAgentId, AcpAgentView, AcpAgentStatus, AcpBudgets } from './types'
