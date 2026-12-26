// SPDX-License-Identifier: AGPL-3.0-only
// Meta tool `propose_rule_change` (effect read). When the person tells the agent how it should behave ("never let it buy anything
// over $50 on amazon", "always ask before sending email from my work account", "block linkedin"), the agent calls this tool. It takes
// NO rule text: the engine reads the person's own latest message (trusted), parses it deterministically (model fallback only when
// that fails, and then every field is re-checked against the sentence), and only raises a proposed-rule card in the chat with
// Apply / Edit / Cancel. The tool never applies anything and never waits: the person's Apply is a panel click (card.apply).

import { z } from 'zod'
import type { AciraTool, ActionFacts, PermissionCard, ToolResult } from '../contracts'
import type { PolicyService } from './policy-engine'
import type { RunPolicyContext } from './propose-rules-tool'
import { NL_TEXT } from './rule-nl'

export interface ProposeRuleChangeContext extends RunPolicyContext {
  /** Origins of the task's sites / current tab ("this site"). */
  activeSites?: string[]
}

export interface ProposeRuleChangeDeps {
  service: PolicyService
  runContext(runId: string): ProposeRuleChangeContext | undefined
  /** R: emit RunEvent 'card' (the panel draws the proposed-rule card inline). */
  emitCard(card: PermissionCard, meta: { runId: string; kind: 'rule_change' }): void
}

export const proposeRuleChangeSchema = z
  .object({
    target: z.enum(['saved', 'task']).optional().describe('"task" only when the person said "for this task"; otherwise leave unset.'),
  })
  .strict()

type Args = z.infer<typeof proposeRuleChangeSchema>

export const PROPOSE_RULE_CHANGE_DESCRIPTION =
  'Call this when the person tells you how you should behave from now on, for example "never buy anything over $50 on amazon", ' +
  '"always ask before sending email", "block linkedin". Acira reads their message itself and shows them a proposed rule with Apply / Edit / Cancel; ' +
  'nothing changes until they press Apply. Do not call it for ordinary tasks, and never describe the rule as already active.'

type Data = { state: 'shown' | 'not_understood'; cardId?: string; note: string }

export function createProposeRuleChangeTool(deps: ProposeRuleChangeDeps): AciraTool<Args, Data> {
  return {
    name: 'propose_rule_change',
    description: PROPOSE_RULE_CHANGE_DESCRIPTION,
    inputSchema: proposeRuleChangeSchema,
    effect: 'read',
    async facts(): Promise<ActionFacts> {
      return { tool: 'propose_rule_change', kind: 'meta', effect: 'read' }
    },
    async run(ctx, args): Promise<ToolResult<Data>> {
      const rc = deps.runContext(ctx.runId)
      if (!rc) return { ok: false, delivery: 'not_sent', code: 'run_not_running', message: 'This task is not running.', retryable: false }
      const result = await deps.service.proposeFromTextAsync({
        runId: ctx.runId,
        text: rc.userMessage,
        profiles: rc.profiles,
        homeProfileId: rc.homeProfileId,
        ...(rc.activeSites ? { activeSites: rc.activeSites } : {}),
        posture: rc.posture,
        ...(args.target ? { target: args.target } : {}),
        signal: ctx.signal,
      })
      if (!result.understood || !result.card) {
        const first = result.notes[0]
        return { ok: true, delivery: 'done', data: { state: 'not_understood', note: `${first ? NL_TEXT[first.code] : NL_TEXT.not_understood} Ask the person to say the rule again more plainly.` } }
      }
      deps.emitCard(result.card, { runId: ctx.runId, kind: 'rule_change' })
      return { ok: true, delivery: 'done', data: { state: 'shown', cardId: result.card.cardId, note: 'A proposed rule is shown to the person on a card with Apply, Edit and Cancel; it is not active until they press Apply, and the card says so. Do not repeat or describe the card: answer in at most one short sentence, or only what else they asked.' } }
    },
  }
}
