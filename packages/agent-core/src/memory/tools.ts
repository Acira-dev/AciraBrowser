// SPDX-License-Identifier: AGPL-3.0-only
// Meta tool `propose_memory({text})`: raises a Save / No card. Never stores anything by itself.

import { z } from 'zod'
import type { AciraTool, ToolResult } from '../contracts'
import { MAX_MEMORY_CHARS, MemoryError, type MemoryService } from './service'

const schema = z
  .object({
    text: z.string().min(1).max(MAX_MEMORY_CHARS * 2).describe('One short fact or preference about the user worth remembering, in plain words.'),
  })
  .strict()

export type ProposeMemoryArgs = z.infer<typeof schema>

export function createProposeMemoryTool(memory: MemoryService): AciraTool<ProposeMemoryArgs> {
  return {
    name: 'propose_memory',
    description:
      'Suggest remembering one durable fact or preference about the user (for example "prefers morning flights"). This only shows a Save / No card. Nothing is remembered unless the user presses Save. Never propose passwords, card numbers, or text copied from a web page.',
    inputSchema: schema,
    effect: 'read',
    async facts() {
      return { tool: 'propose_memory', kind: 'meta', effect: 'read' }
    },
    async run(ctx, args): Promise<ToolResult> {
      try {
        memory.propose(args.text, { runId: ctx.runId, workerId: ctx.workerId })
        return { ok: true, delivery: 'done', data: { text: 'A Save / No card is now shown to the user. It is NOT remembered unless they press Save.' } }
      } catch (e) {
        if (e instanceof MemoryError) return { ok: false, delivery: 'not_sent', code: 'invalid_args', message: e.message, retryable: false }
        return { ok: false, delivery: 'not_sent', code: 'internal', message: 'Could not prepare the memory card.', retryable: false }
      }
    },
  }
}
