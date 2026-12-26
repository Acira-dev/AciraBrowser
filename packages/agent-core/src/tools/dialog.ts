// SPDX-License-Identifier: AGPL-3.0-only
// handle_dialog (parity audit #5): answer a JavaScript confirm()/prompt() that act (or the page) opened and the cdp layer HELD
// (src/cdp/dialogs.ts). Every call is an ordinary gated write:
//   accept   -> class dialog_accept in C's classifier (the tool name carries "dialog" + "handle"): Ask by default, locked.
//   dismiss  -> an ordinary click-class action (allowed): answering "Cancel" never commits anything.
// Facts never put model text in `facts.text` (C's classifier tests that string for "cancel|dismiss|reject" to decide
// whether this is an accept: a model-chosen prompt answer must not be able to downgrade an accept to a dismiss). The dialog
// message is page text: it goes into `target.name`, so the approval card quotes it as an escaped value and the approval
// digest is bound to it (a different dialog at execution time -> target_changed).

import { z } from 'zod'
import { CdpToolError } from '../cdp/errors'
import { closedDialogSentences } from '../cdp/dialogs'
import { waitForInteractive } from '../cdp/interactive-wait'
import type { PageSession } from '../cdp/page-sessions'
import { QUIET_AFTER_CLICK, waitForQuiet } from '../cdp/settle'
import type { ActionFacts, AciraTool, TargetFacts } from '../contracts'
import { baseFacts, err, makeGate, ok, requirePage, toToolErr } from './common'
import { budgetsFor } from './budgets'
import { formatDiffText } from './format'
import { scrubFor } from './secrets'

const schema = z
  .object({
    tab: z.string().optional().describe('Tab id. Optional when the task has one tab.'),
    action: z.enum(['accept', 'dismiss']).describe('accept = OK / Yes (needs the user\'s approval); dismiss = Cancel / No.'),
    text: z.string().max(1000).optional().describe('prompt dialogs only: the answer to enter before accepting.'),
  })
  .strict()

type Args = z.infer<typeof schema>

function dialogTarget(name: string, role: string): TargetFacts {
  return { ref: 'dialog', role, name, backendNodeId: 0, isCredentialField: false, isPaymentField: false }
}

export const handleDialogTool: AciraTool<Args> = {
  name: 'handle_dialog',
  description:
    'Answer a JavaScript confirm() or prompt() dialog that is open on a tab (act and other tools tell you with dialogPending and refuse to touch the tab until it is answered). action "accept" confirms (the user is asked to approve it first), "dismiss" cancels. For a prompt, "text" is the answer. The dialog is dismissed automatically after 30 seconds. A plain alert() is closed by Acira itself and reported in the result of the step that caused it: there is nothing to answer then, and calling this with no dialog open does nothing (it says so).',
  inputSchema: schema,
  effect: 'write',

  async facts(ctx, args): Promise<ActionFacts> {
    const { tab, page } = await requirePage(ctx, args.tab, { allowDialog: true })
    const held = page.dialogGate.pending
    // REGFIX-B: nothing open is not an error that invites a retry. The facts say "dismiss" (a dialog-less no-op is never an accept, so it never asks the person) with an empty target;
    // run() then answers with the plain fact, and refuses (target_changed) if a dialog opened in between instead of answering one nobody approved.
    if (!held) return { ...baseFacts('handle_dialog', 'click', 'write', tab), keys: 'dismiss', target: dialogTarget('', 'dialog') }
    if (args.text !== undefined && held.type !== 'prompt') throw new CdpToolError('invalid_args', '"text" only applies to prompt dialogs.')
    const facts: ActionFacts = {
      ...baseFacts('handle_dialog', 'click', 'write', tab),
      keys: args.action,
      target: dialogTarget(held.message, 'dialog'),
    }
    if (args.text !== undefined) facts.fields = [{ target: dialogTarget('prompt answer', 'textbox'), text: args.text }]
    return facts
  },

  async run(ctx, args, facts) {
    const { gate, writes } = makeGate(ctx.signal)
    try {
      const { tab, page } = await requirePage(ctx, args.tab, { allowDialog: true })
      const held = page.dialogGate.pending
      if (!held) return ok({ text: scrubFor(ctx.host, noDialogText(page)), tab: tab.tabId }, 'not_sent') // the page's words are scrubbed of registered secrets like every other result text (a dialog may quote a filled password)
      if (facts.target?.name !== held.message || facts.keys !== args.action) {
        return err('target_changed', 'A different dialog is open now than the one that was approved. Ask again.')
      }
      gate()
      const startedBefore = page.loadStarts
      const answered = await page.dialogGate.resolve(args.action === 'accept', args.text)
      if (!answered) return err('invalid_args', 'The dialog was closed before it could be answered.')
      const summary = `${args.action === 'accept' ? 'Accepted' : 'Dismissed'} the ${answered.type} dialog.`
      const after = await settleAfterDialog(ctx.signal, page, startedBefore, budgetsFor(ctx).diff)
      return ok(
        {
          text: after.navigated ? `${summary} The page navigated to ${after.url}.` : summary,
          ...(after.diff ? { diff: scrubFor(ctx.host, after.diff) } : {}),
          tab: tab.tabId,
        },
        'done',
      )
    } catch (error) {
      return toToolErr(error, { writes: writes() })
    }
  },
}

/** What the model is told when it answers a dialog that is not there (the usual cause: an alert() Acira already closed, or a held one that timed out). A plain success, never an error. */
function noDialogText(page: PageSession): string {
  const last = page.dialogGate.all[page.dialogGate.all.length - 1]
  const earlier = last ? (last.by === 'tool' ? `The last dialog was already answered by you (${last.handledAs}).` : closedDialogSentences([last]).join(' ')) : ''
  return `No dialog is open on this tab, so there is nothing to answer.${earlier ? ` ${earlier}` : ''} Carry on with the task.`
}

async function settleAfterDialog(
  signal: AbortSignal,
  page: PageSession,
  startedBefore: number,
  diffTokens: number,
): Promise<{ navigated: boolean; url?: string; diff?: string }> {
  try {
    const { session } = await page.getSession()
    const stillInPage = await waitForQuiet(session, QUIET_AFTER_CLICK, signal)
    const navigating = !stillInPage || page.loadStarts !== startedBefore
    if (navigating) await waitForInteractive(page, { signal })
    let diff: string | undefined
    try {
      const raw = await page.retryRead(() => page.observer.diff())
      diff = formatDiffText({ ...raw }, raw.afterUrl ?? '', 'full', diffTokens).text
    } catch {
      diff = undefined
    }
    const tree = await session.Page.getFrameTree().catch(() => undefined)
    return { navigated: navigating, url: tree?.frameTree?.frame?.url, ...(diff ? { diff } : {}) }
  } catch {
    return { navigated: false }
  }
}
