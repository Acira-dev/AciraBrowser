// SPDX-License-Identifier: AGPL-3.0-only
// request_security_code: the field-scoped hand-off for a card's security code (CVV/CVC).
//
// Acira NEVER stores or fills a security code (no PCI-sensitive storage, no opt-in). When a payment form asks for one, the agent stops at THAT field:
//   1. the shell puts the focus in the one field the page marks as a card security code (vault-fill.cjs `security_code_focus`; any other field is refused),
//   2. the chat asks the person to type it in the page ("Type the security code for your card on <exact host>"), the existing take-over,
//   3. a short poll asks the shell only HOW MANY characters the field holds and whether it still has focus (`security_code_status`: a length, never the value),
//   4. when the field is filled the control goes back by itself and the task resumes with a fresh snapshot. Paying stays a separate, gated step.
// The value of the field is not read by this tool, the shell's status call, the model, the ledger or the replay.
//
// SEC-V7: asking for a CVV is a PAYMENT action. The call carries card facts (vault_fill / card / part 'csc'), so the payment rules apply: read-only mode blocks it, the card-fill
// policy asks unless the shop is named in the person's request, and a sensitive-site rule can block it. On top of that the tool itself only runs on the top-level shop where a saved
// card was filled in THIS task or that the person named: a page that merely shows a payment-looking form cannot make the agent ask for a CVV.

import { z } from 'zod'
import { CdpToolError } from '../cdp/errors'
import type { AciraTool, ActionFacts, TargetFacts, ToolContext, ToolResult, VaultFillRequest } from '../contracts'
import { siteInUserRequest } from '../policy'
import { addWithheldFields } from '../vault/withhold'
import { baseFacts, requireTab } from '../tools/common'
import { resolveTargetFacts } from '../tools/facts'
import type { RuntimeToolHost } from './runtime-tools'
import { Takeover } from './takeover'
import { nobodyToAsk, UNATTENDED_HELP_MESSAGE } from './unattended'

const schema = z
  .object({
    tabId: z.string().max(100).optional().describe('The tab with the payment form (defaults to your only tab).'),
    ref: z.string().regex(/^e\d+$/, 'refs look like e12 (from the snapshot)').describe('Ref of the card security code (CVV/CVC) field.'),
  })
  .strict()

const POLL_MS = 700
const MIN_DIGITS = 3
const STABLE_POLLS = 2

const err = (code: Extract<ToolResult, { ok: false }>['code'], message: string, retryable = false): ToolResult => ({ ok: false, delivery: 'not_sent', code, message, retryable })

function hostOf(url: string | undefined): string {
  try {
    return new URL(url ?? '').host
  } catch {
    return ''
  }
}

/** Filled = at least three characters and the person has left the field, or the count has not changed for a moment. */
export function codeLooksFilled(state: { len: number; focused: boolean }, previousLen: number, stableCount: number): { done: boolean; stable: number } {
  const stable = state.len === previousLen ? stableCount + 1 : 0
  return { done: state.len >= MIN_DIGITS && (!state.focused || stable >= STABLE_POLLS), stable }
}

export function createSecurityCodeTool(host: RuntimeToolHost): AciraTool<z.infer<typeof schema>> {
  return {
    name: 'request_security_code',
    description:
      'A payment form asks for the card security code (CVV/CVC). Acira never stores or fills it, so the USER types it: call this with the ref of that field, on the shop where you filled their saved card (or that they named). Acira puts the cursor in the field, the chat asks the user to type the code in the page, and the task resumes by itself once it is typed (you never see it). Use it after fill_saved_card, or whenever the form needs the code. Paying is a separate step.',
    inputSchema: schema,
    // The CALL is classified as a payment WRITE through its facts (policy, read-only mode, sensitive sites). The tool itself only waits for the person, like request_user_help: a
    // 'write' tool would be aborted by the very take-over lock it creates.
    effect: 'read',
    async facts(ctx: ToolContext, args): Promise<ActionFacts> {
      const tab = await requireTab(ctx, args.tabId)
      let target: TargetFacts
      try {
        target = await resolveTargetFacts(ctx, tab.tabId, args.ref)
      } catch (error) {
        const code = (error as { code?: string })?.code
        throw new CdpToolError(code === 'stale_ref' ? 'stale_ref' : 'invalid_args', 'That ref is not available. Take a new snapshot and pass the ref of the security code field.')
      }
      if (target.tagName !== 'input' || target.isPaymentField !== true) throw new CdpToolError('invalid_args', `Ref ${args.ref} is not a card security code field.`)
      const where = hostOf(tab.url) || 'this site'
      return {
        ...baseFacts('request_security_code', 'vault_fill', 'write', tab),
        target,
        fields: [{ target, text: '' }],
        vault: { itemId: 'security-code', revision: 0, kind: 'card', label: `the security code for your card on ${where}`, part: 'csc' },
      }
    },
    async run(ctx: ToolContext, args, facts: ActionFacts) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      const tabId = facts.tabId
      const target = facts.target
      if (!tabId || !target) return err('internal', 'request_security_code: facts are incomplete.')
      const tab = await ctx.host.getTab(tabId)
      if (!tab) return err('page_not_in_task', 'That tab is gone.')
      const where = hostOf(tab.url) || 'this site'
      // Only the shop where a saved card was filled in this task, or that the person named. Anything else: the agent does not ask (the user can type it themselves).
      const named = siteInUserRequest(facts.origin, run.userMessages, [...run.userOrigins])
      if (!run.cardOnTab.has(tabId) && !named) {
        return err('blocked_by_policy', `The security code is only requested on the shop where you filled the saved card in this task, or one the user named. ${where} is neither: tell the user the payment form needs the code and let them decide.`)
      }
      const vault = ctx.host.vault
      if (!vault || typeof vault.fill !== 'function') return err('blocked_by_policy', 'Typing the security code cannot be arranged here: ask the user to type it themselves.')

      const base: Omit<VaultFillRequest, 'op'> = { runId: ctx.runId, tabId, profileId: tab.profileId, fields: [{ target, part: 'csc' }] }
      const focus = await vault.fill({ ...base, op: 'security_code_focus' }, ctx.signal)
      if (!focus.ok) return focus // the shell's fixed text: not a security code field, page changed, ...
      // NEW-C: the shell has withheld this document from capture (ticks, screenshots, replay) for the typing that follows, whether or not a saved card was filled here; the approval
      // screenshot cover is told which field to paint over. Only a ref and a node id are kept, never a value.
      try {
        addWithheldFields(tabId, [{ ref: target.ref, ...(typeof target.backendNodeId === 'number' ? { backendNodeId: target.backendNodeId } : {}), ...(target.frameId ? { frameId: target.frameId } : {}) }])
      } catch {
        /* a registry problem never changes the hand-off */
      }

      // The take-over lock created below aborts a call's own tab signal (ctx.signal): the wait and the poll follow STOP (the run's signal) instead, so Stop still cancels everything.
      const stop = run.abort.signal
      // The poll only learns a length and whether the field still has focus. It ends the hand-off by itself when the code has been typed.
      let busy = false
      let previousLen = -1
      let stable = 0
      let finished = false
      const timer = setInterval(() => {
        if (busy || finished || !run.isLive()) return
        busy = true
        void vault
          .fill({ ...base, op: 'security_code_status' }, stop)
          .then((status) => {
            if (!status.ok) return
            const data = status.data as unknown as { len?: unknown; focused?: unknown }
            if (typeof data?.len !== 'number') return
            const verdict = codeLooksFilled({ len: data.len, focused: data.focused === true }, previousLen, stable)
            previousLen = data.len
            stable = verdict.stable
            if (verdict.done && !finished) {
              finished = true
              host.takeover.handback(run, tabId)
            }
          })
          .catch(() => {
            /* a failed poll is not a failed hand-off: the person can still press "Hand back" */
          })
          .finally(() => {
            busy = false
          })
      }, POLL_MS)
      ;(timer as { unref?: () => void }).unref?.()

      if (!nobodyToAsk(run)) host.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.help_requested', values: { kind: 'other', agentSays: `Type the security code for your card on ${where}. Acira never stores or sees it.` } })
      const handed: { note?: string; unattended?: boolean } = {}
      try {
        const outcome = await host.takeover.requestHelp(run, ctx.workerId, tabId, 'card_code', stop, handed)
        if (outcome === 'cancelled') return err('cancelled', 'Stopped while waiting for the user.')
        if (handed.unattended) return err('blocked_by_policy', `${UNATTENDED_HELP_MESSAGE} The payment still needs the security code.`) // REVIEW O5
        if (outcome === 'timed_out') return err('timeout', 'The user did not type the security code in time, so control was taken back. Do not wait for them again: tell them the payment still needs the code.')
        return { ok: true, delivery: 'done', data: { text: `The user typed the security code (you never see it).${Takeover.noteSentence(handed.note)} Take a fresh snapshot of the tab; paying is a separate step.` } }
      } finally {
        finished = true
        clearInterval(timer)
      }
    },
  }
}
