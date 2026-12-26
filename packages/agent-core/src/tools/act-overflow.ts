// SPDX-License-Identifier: AGPL-3.0-only
// What act needs around one action beyond "do it and diff" (parity audit #4 #5 #6), kept out of act.ts so A's file stays small:
//   - dialogs   : a click that opens a confirm()/prompt() never acknowledges (the page is frozen), so the action is raced against
//                 the dialog gate and returns dialogPending {type, message}; handle_dialog answers it (accept goes through the gate)
//   - popups    : new tabs the action opened are attributed (cdp/popups.ts), claimed into the run and returned as openedTabs
//   - network   : a navigation the action may cause is watched from before the click so the post-action wait can be
//                 "DOMContentLoaded + quiet DOM + no script/XHR in flight" instead of the full load event
// One instance per act call; dispose() always runs.

import { type DialogRace, type HeldDialog, raceDialog } from '../cdp/dialogs'
import { AbortedError, type WriteGate } from '../cdp/errors'
import { NetworkWatch } from '../cdp/interactive-wait'
import type { PageSession } from '../cdp/page-sessions'
import { PopupWatch } from '../cdp/popups'
import type { ActionFacts, TabInfo, TargetFacts, ToolContext, ToolOk } from '../contracts'
import { ok } from './common'
import { scrubFor } from './secrets'
import { claimOpenedTabs, openedTabsNote } from './opened-tabs'

const POPUP_KINDS = new Set(['click', 'press', 'check', 'uncheck'])
/** EXEC4 B: the steps whose in-page requests (XHR / fetch started by the click or key) are waited for and told to the model: the network is watched from before the step. */
const REQUEST_KINDS = new Set(['click', 'press', 'check', 'uncheck', 'select', 'drag'])

/** Would this action plausibly start a navigation? (a link, a submit button, Enter) Shared with act's settle. */
export function likelyNavigates(kind: string, key: string | undefined, t: TargetFacts | undefined): boolean {
  return (
    (kind === 'click' &&
      (Boolean(t?.href) || (Boolean(t?.formAction) && (t?.inputType === 'submit' || t?.inputType === 'image')))) ||
    (kind === 'press' && /^(enter|return)$/i.test(key ?? ''))
  )
}

export interface OverflowFinish {
  /** Sentences to append to the result text (ids only, no page text). */
  notes: string[]
  /** Extra result fields (openedTabs). */
  data: Record<string, unknown>
}

export class Overflow {
  private abandoned = false

  constructor(
    private readonly ctx: ToolContext,
    private readonly page: PageSession,
    private readonly tab: TabInfo,
    private readonly grace: number,
    readonly watch: NetworkWatch | undefined,
    private readonly popups: PopupWatch | undefined,
  ) {}

  /**
   * Runs the action; returns early with the dialog when it opened a confirm()/prompt() (see cdp/dialogs.ts raceDialog). From
   * then on the abandoned action cannot dispatch anything more (its gate throws), so nothing lands after the model was told.
   */
  async perform<T>(gate: WriteGate, op: (gate: WriteGate) => Promise<T>): Promise<DialogRace<T>> {
    const guarded: WriteGate = (kind) => {
      if (this.abandoned) throw new AbortedError()
      gate(kind)
    }
    const raced = await raceDialog(this.page.dialogGate, () => op(guarded))
    if (!raced.done) this.abandoned = true
    return raced
  }

  /** The act result when the action opened a dialog: data for the model, enveloped by the dispatcher. */
  dialogPending(dialog: HeldDialog): ToolOk {
    return ok(
      {
        text: `The action opened a ${dialog.type} dialog and the page is frozen until it is answered. Call handle_dialog with action "dismiss", or "accept" (the user is asked to approve accepting). It is dismissed automatically after 30 seconds.`,
        tab: this.tab.tabId,
        effect: 'dialog', // EXEC2 port C: the one fixed word (tools/act-evidence.ts)
        dialogPending: {
          type: dialog.type,
          message: scrubFor(this.ctx.host, dialog.message),
          ...(dialog.defaultPrompt !== undefined ? { defaultPrompt: scrubFor(this.ctx.host, dialog.defaultPrompt) } : {}),
        },
      },
      'done',
    )
  }

  /** After the action settled: claim the tabs it opened. */
  async finish(): Promise<OverflowFinish> {
    if (!this.popups) return { notes: [], data: {} }
    const opened = await this.popups.collect({ waitMs: 1_000, graceMs: this.grace, signal: this.ctx.signal })
    if (opened.length === 0) return { notes: [], data: {} }
    // CUT5: a cut build judges the one page-opened tab with the server's gate (held until then: the tab is not the run's before the answer; no answer = not claimed)
    const later = this.ctx.judgePageOpenedTabLater
    const judged = later && opened.length === 1 ? await later(this.tab, { tabId: opened[0]!.tabId, url: opened[0]!.url }).catch(() => false) : undefined
    const ctx: ToolContext = judged === undefined ? this.ctx : Object.assign(Object.create(this.ctx) as ToolContext, { judgePageOpenedTab: () => judged })
    const claim = claimOpenedTabs(ctx, this.tab, opened)
    if (claim.claimed.length === 0) return { notes: [], data: {} }
    return { notes: [openedTabsNote(claim, this.tab.tabId)], data: { openedTabs: claim.claimed.map((t) => ({ ...t, url: scrubFor(this.ctx.host, t.url), title: scrubFor(this.ctx.host, t.title) })) } }
  }

  async dispose(): Promise<void> {
    this.popups?.dispose()
    await this.watch?.stop()
  }
}

export async function beginOverflow(
  ctx: ToolContext,
  page: PageSession,
  tab: TabInfo,
  args: { kind: string; key?: string },
  facts: ActionFacts,
): Promise<Overflow> {
  let watch: NetworkWatch | undefined
  let popups: PopupWatch | undefined
  try {
    const { session } = await page.getSession()
    if (likelyNavigates(args.kind, args.key, facts.target) || REQUEST_KINDS.has(args.kind)) watch = await NetworkWatch.start(session)
    if (POPUP_KINDS.has(args.kind)) popups = await PopupWatch.start(ctx.host, session, tab)
  } catch {
    // Best effort: the action itself must not fail because the watchers could not start.
  }
  // A link click may open a tab a moment after the click returns; a plain button does not wait for one.
  const grace = facts.target?.href || facts.target?.role === 'link' ? 250 : 0
  return new Overflow(ctx, page, tab, grace, watch, popups)
}
