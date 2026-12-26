// SPDX-License-Identifier: AGPL-3.0-only
// Test helpers: a scripted mock language model (the shared providers/mock-model) and AciraTool fakes.

import { vi } from 'vitest'
import { z } from 'zod'
import type { AciraTool, DispatchFn, ToolResult } from '../../src/contracts'
import { createScriptedModel, type MockStep } from '../../src/providers/mock-model'

export interface ScriptedStep {
  text?: string
  toolCalls?: Array<{ name: string; args: unknown; id?: string }>
  usage?: { input: number; output: number }
  /** Emit chunks with this delay between them (lets a test abort mid-stream). */
  chunkDelayMs?: number
  /** After the text, never finish; only an abort ends the stream. */
  hang?: boolean
}

/**
 * A model that plays back `steps` one per call; once the script is exhausted it answers with
 * fallbackText. `calls` records the options each call received (prompt, tools, toolChoice, ...).
 */
export function scriptedModel(steps: ScriptedStep[]) {
  const mapped: MockStep[] = steps.map((s) => ({
    text: s.text,
    toolCalls: s.toolCalls,
    usage: s.usage,
    delayMs: s.chunkDelayMs,
    hang: s.hang,
  }))
  const scripted = createScriptedModel({ steps: mapped })
  return { model: scripted.model as any, calls: scripted.calls, get callCount() { return scripted.callCount } }
}

export const okResult = (data: unknown, delivery: 'done' | 'not_sent' | 'unknown' = 'done'): ToolResult => ({ ok: true, delivery, data })

/** An AciraTool whose own facts/run are spies that MUST NOT be called by the agent. */
export function fakeTool(name: string, effect: 'read' | 'write' = 'read', schema: z.ZodType = z.object({ q: z.string().optional(), n: z.number().optional() })) {
  const run = vi.fn(async () => okResult('RUN-WAS-CALLED-DIRECTLY'))
  const facts = vi.fn(async () => ({ tool: name, kind: 'snapshot', effect }) as any)
  const tool: AciraTool = { name, description: `Test tool ${name}`, inputSchema: schema, effect, facts: facts as any, run: run as any }
  return { tool, run, facts }
}

export function fakeDispatch(handler?: (call: Parameters<DispatchFn>[0]) => ToolResult | Promise<ToolResult>) {
  return vi.fn<DispatchFn>(async (call) => (handler ? handler(call) : okResult({ text: `dispatched ${call.tool}` })))
}

export async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

export const userMessage = (text: string) => ({ id: 'u1', role: 'user' as const, parts: [{ type: 'text' as const, text }] })

/** Finds tool-result content of a given tool-call id in a recorded prompt. */
export function toolOutputsInPrompt(prompt: any[]): Array<{ toolName: string; output: any }> {
  const out: Array<{ toolName: string; output: any }> = []
  for (const msg of prompt) {
    if (msg.role !== 'tool') continue
    for (const part of msg.content) if (part.type === 'tool-result') out.push({ toolName: part.toolName, output: part.output })
  }
  return out
}
