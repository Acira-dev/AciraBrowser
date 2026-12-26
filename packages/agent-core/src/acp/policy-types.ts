// SPDX-License-Identifier: AGPL-3.0-only
// Shapes shared by policy.ts and client.ts without importing the process-spawning code into pure helpers.

export type { AcpAgentId } from './types'

export interface AcpPermissionRequestLike {
  sessionId?: string
  toolCall: { toolCallId?: string; title?: string; name?: string | null; kind?: string; rawInput?: unknown; status?: string; [k: string]: unknown }
  options: Array<{ optionId: string; name?: string; kind: string }>
  /** The request's own `_meta` (Codex marks an MCP tool approval with `is_mcp_tool_approval`). */
  _meta?: unknown
}
