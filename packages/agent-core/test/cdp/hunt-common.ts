// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area): small shared pieces of the hunt-*.chromium tests: a tool call exactly as the dispatcher makes it (facts() then run()), and the ref of a
// named element in a snapshot.
import { createBrowserTools } from '../../src/tools'
import type { AciraTool, ToolContext } from '../../src/contracts'

const tools = createBrowserTools()
export const toolNamed = (name: string): AciraTool => {
  const t = tools.find((x) => x.name === name)
  if (!t) throw new Error(`no tool ${name}`)
  return t
}

export type Called = { ok: boolean; delivery?: string; code?: string; message?: string; data?: any; thrown?: string; stage?: 'facts' | 'run'; ms: number }

/** facts() then run(), as the dispatcher does; a throw from facts() is returned as `thrown` (with its code) and delivery not_sent: the dispatcher refuses the step then, before anything runs. */
export async function call(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<Called> {
  const t = toolNamed(name)
  const parsed = t.inputSchema.parse(args)
  const t0 = Date.now()
  let facts
  try {
    facts = await t.facts(ctx, parsed)
  } catch (error) {
    return { ok: false, delivery: 'not_sent', stage: 'facts', thrown: String(error), code: (error as { code?: string }).code, message: (error as Error).message, ms: Date.now() - t0 }
  }
  try {
    const r = (await t.run(ctx, parsed, facts)) as Called
    return { ...r, stage: 'run', ms: Date.now() - t0 }
  } catch (error) {
    return { ok: false, stage: 'run', thrown: String(error), code: (error as { code?: string }).code, message: (error as Error).message, ms: Date.now() - t0 }
  }
}

/** The ref of the first element whose quoted name is exactly `name` in a snapshot text. */
export const refOf = (text: string, name: string): string | undefined => new RegExp(`"${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^\\n]*\\[ref=(e\\d+)\\]`).exec(text)?.[1]

export async function snapshotText(ctx: ToolContext, tab: string): Promise<string> {
  const r = await call(ctx, 'snapshot', { tab })
  if (!r.ok) throw new Error(`snapshot failed: ${r.code} ${r.message}`)
  return String(r.data?.text ?? '')
}
