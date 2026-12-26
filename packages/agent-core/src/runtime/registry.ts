// SPDX-License-Identifier: AGPL-3.0-only
// Tool registry: A's browserTools plus meta tools other streams register (propose_task_rules, request_profile_access,
// vault tools, connector tools, propose_schedule/propose_memory) plus the runtime's own (run_parallel, set_progress,
// request_user_help). The registry is the only place the dispatcher looks tools up; the agent loop never sees a tool
// that is not here, and it can only call them through the dispatcher.

import type { AciraTool } from '../contracts'

const TOOL_NAME_RE = /^[a-zA-Z0-9_.-]{1,64}$/

export class ToolRegistry {
  private readonly byName = new Map<string, AciraTool>()

  constructor(tools: ReadonlyArray<AciraTool> = []) {
    for (const t of tools) this.register(t)
  }

  /** Later registrations of the same name replace earlier ones only when `replace` is set (connector reload). */
  register(tool: AciraTool, opts: { replace?: boolean } = {}): void {
    if (!TOOL_NAME_RE.test(tool.name)) throw new Error(`Invalid tool name "${tool.name}"`)
    if (this.byName.has(tool.name) && !opts.replace) throw new Error(`Tool "${tool.name}" is already registered`)
    this.byName.set(tool.name, tool)
  }

  unregister(name: string): void {
    this.byName.delete(name)
  }

  has(name: string): boolean {
    return this.get(name) !== undefined
  }

  /** A tool whose own `enabled()` says false (a person's setting) does not exist for the model or the dispatcher. */
  get(name: string): AciraTool | undefined {
    const tool = this.byName.get(name)
    return tool && tool.enabled?.() === false ? undefined : tool
  }

  list(): AciraTool[] {
    return [...this.byName.values()].filter((t) => t.enabled?.() !== false)
  }

  /** A filtered snapshot (workers get everything except run_parallel). */
  without(...names: string[]): AciraTool[] {
    const skip = new Set(names)
    return this.list().filter((t) => !skip.has(t.name))
  }
}
