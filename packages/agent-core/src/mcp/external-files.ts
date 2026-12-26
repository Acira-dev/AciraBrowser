// SPDX-License-Identifier: AGPL-3.0-only
// G2: files for an EXTERNAL agent (an MCP client, or the person's coding agent hosted over ACP). Their own file tools are switched off by design, so
// the only way they can hand the person a document is Acira's own create_file / file_spec_help / read_file (D2). Nothing about them is new
// authority: the calls go through the same governed path as every browser tool (lease, run, dispatcher, policy, ledger, Stop), and what is added
// here is the narrow part that only exists for an agent that is not Acira's own:
//   - they are WRITES: a read-only lease blocks all three (the lease card says "can save files to your Acira folder" next to "Allow actions"),
//     and they are offered in tools/list only while the lease allows actions;
//   - the agent never chooses where a file goes: `saveAs` (the OS Save dialog) is refused, the folder is the Acira documents folder (exclusive
//     create, a taken name gets " (2)"), and the file name is cleaned by D2 before it is used;
//   - read_file reads only what THIS run saved or what the person attached to THIS run's chat; not the rest of the Acira folder, not other chats' files.

import path from 'node:path'
import type { AciraTool, ToolResult } from '../contracts'
import { safeSegment } from '../store/folders'
import { mcpError, type McpToolResult } from './results'

export const FILE_TOOL_NAMES: ReadonlySet<string> = new Set(['create_file', 'file_spec_help', 'read_file'])

/** Most paths remembered per run (a task that saves more than this keeps working; only the oldest are forgotten for read-back). */
const MAX_REMEMBERED = 200

function same(p: string): string {
  const r = path.resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

function inside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * What an outside agent sees of a file tool: create_file without `saveAs` (it cannot open the person's Save dialog or choose a place). The registry
 * tool that actually runs is unchanged; the gateway also refuses a `saveAs` that arrives anyway.
 */
export function forExternal(tool: AciraTool): AciraTool {
  if (tool.name !== 'create_file') return tool
  const schema = tool.inputSchema as { omit?: (keys: Record<string, true>) => unknown } | undefined
  if (!schema || typeof schema.omit !== 'function') return tool
  try {
    return { ...tool, inputSchema: schema.omit({ saveAs: true }) as AciraTool['inputSchema'] }
  } catch {
    return tool
  }
}

export interface ExternalFilesDeps {
  /** The app's attachments folder (<agent data>/uploads): a chat's own files are in <root>/<chat>. Absent: nothing counts as attached. */
  uploadsRoot?: () => string | undefined
}

export type FileCheck = { args: Record<string, unknown> } | { refused: McpToolResult }

export class ExternalFiles {
  /** runId -> the files that run saved (normalised absolute paths): the only Acira-folder files it may read back. */
  private readonly made = new Map<string, string[]>()

  constructor(private readonly deps: ExternalFilesDeps = {}) {}

  static isFileTool(name: string): boolean {
    return FILE_TOOL_NAMES.has(name)
  }

  /** Arguments of a file call as the gateway may pass them on, or the refusal (nothing is raised, asked or written for a refused call). */
  check(name: string, args: Record<string, unknown>, run: { runId: string; chatId: string }): FileCheck {
    if (name === 'create_file') {
      if ('saveAs' in args) {
        if (args.saveAs !== undefined && args.saveAs !== false) {
          return { refused: mcpError('blocked_by_policy', 'Acira saves files only in its own folder; you cannot choose where, and the Save dialog is not available to an outside agent. Call create_file again without saveAs and tell the user the file name.') }
        }
        const { saveAs: _drop, ...rest } = args
        return { args: rest }
      }
      return { args }
    }
    if (name === 'read_file') {
      const p = typeof args.path === 'string' ? args.path : ''
      if (!p || p.includes('\0') || !path.isAbsolute(p)) return { refused: mcpError('invalid_args', 'read_file: pass the absolute path of the file (the path create_file returned).') }
      if (!this.mayRead(run, p)) {
        return { refused: mcpError('blocked_by_policy', 'That file is not one this task saved or the user attached to this chat, so it cannot be read. Ask the user to attach it in the Acira chat.') }
      }
      return { args }
    }
    return { args }
  }

  private mayRead(run: { runId: string; chatId: string }, p: string): boolean {
    const key = same(p)
    if (this.made.get(run.runId)?.includes(key)) return true
    const root = this.deps.uploadsRoot?.()
    if (!root || !run.chatId) return false
    return inside(same(path.join(root, safeSegment(run.chatId))), key) && key !== same(path.join(root, safeSegment(run.chatId)))
  }

  /** A create_file that saved: this run may read that file back. */
  saved(runId: string, tool: string, result: ToolResult): void {
    if (tool !== 'create_file' || !result.ok) return
    const data = result.data as { file?: { path?: unknown } } | undefined
    const p = data?.file?.path
    if (typeof p !== 'string' || !path.isAbsolute(p)) return
    const list = this.made.get(runId) ?? []
    list.push(same(p))
    if (list.length > MAX_REMEMBERED) list.shift()
    this.made.set(runId, list)
  }

  forget(runId: string): void {
    this.made.delete(runId)
  }
}
