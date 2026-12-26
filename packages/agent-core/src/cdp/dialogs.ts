// SPDX-License-Identifier: AGPL-3.0-only
// JavaScript dialogs (parity audit #5). An open dialog freezes the page, so it must be answered; but answering a
// confirm() is a decision ("Delete your account?") that belongs to the gate, not to this layer. So:
//   alert        no choice: accepted at once (and reported)
//   beforeunload dismissed at once (stay on the page), as before
//   confirm / prompt  HELD for up to 30 s: the act that caused it returns `dialogPending {type, message}`, every other
//                tool refuses on that tab until `handle_dialog` answers it (accept goes through the gate as class
//                dialog_accept = Ask by default, dismiss is allowed). Timeout, Stop (the opening call's signal) or the
//                tab's session ending dismisses it: never accepted on the user's behalf.
// The dialog text is page-derived (untrusted): it only ever leaves this module as data inside a tool result, which the
// dispatcher envelopes; the approval card quotes it as an escaped value.

export type DialogType = 'alert' | 'confirm' | 'prompt' | 'beforeunload'

export const DIALOG_HOLD_MS = 30_000
const MESSAGE_MAX = 300

export interface HeldDialog {
  type: DialogType
  message: string
  /** prompt() default text. */
  defaultPrompt?: string
  openedAt: number
  /** When the hold ends and the dialog is dismissed. */
  expiresAt: number
}

/** Same shape as page-sessions' DialogEvent (what act/navigate report for dialogs that needed no decision). */
export interface DialogRecord {
  type: string
  message: string
  handledAs: 'accepted' | 'dismissed'
  at: number
  /** Who answered: the layer itself (alert, beforeunload), the tool, the hold timeout, or Stop / release. */
  by: 'auto' | 'tool' | 'timeout' | 'stop'
}

export type DialogResponder = (accept: boolean, promptText?: string) => Promise<void>

function kindOf(raw: unknown): DialogType {
  return raw === 'confirm' || raw === 'prompt' || raw === 'beforeunload' ? raw : 'alert'
}

export class DialogGate {
  private held?: HeldDialog
  private timer?: ReturnType<typeof setTimeout>
  private readonly waiters = new Set<(d: HeldDialog) => void>()
  private records: DialogRecord[] = []
  private readonly history: DialogRecord[] = []
  private disposed = false

  constructor(
    private readonly respond: DialogResponder,
    private readonly opts: { holdMs?: number; now?: () => number; /** The team's ruling on agent review F3 (17 Dec 2026): true while the agent acts on a tab it opened itself that the person has not worked in: a "Leave this page?" is then answered "leave" (the only unsaved changes are the agent's own typing). Absent or false: "stay", as before. */ leaveOk?: () => boolean } = {},
  ) {}

  private now(): number {
    return (this.opts.now ?? Date.now)()
  }

  /** `Page.javascriptDialogOpening` (root session only). */
  open(params: { type?: unknown; message?: unknown; defaultPrompt?: unknown }): void {
    if (this.disposed) return
    const type = kindOf(params.type)
    const message = String(params.message ?? '').slice(0, MESSAGE_MAX)
    if (type === 'alert' || type === 'beforeunload') {
      // alert has no choice; beforeunload stays dismissed (the page stays where it is), except on the agent's own tab while it acts there (see opts.leaveOk)
      let accept = type === 'alert'
      if (type === 'beforeunload') {
        try {
          accept = this.opts.leaveOk?.() === true
        } catch {
          accept = false
        }
      }
      this.record({ type, message, handledAs: accept ? 'accepted' : 'dismissed', at: this.now(), by: 'auto' })
      void this.respond(accept).catch(() => undefined)
      return
    }
    // A second dialog while one is held cannot exist (the first blocks the page); if the previous one was closed by the
    // page itself we simply replace it.
    this.clearTimer()
    const holdMs = this.opts.holdMs ?? DIALOG_HOLD_MS
    const openedAt = this.now()
    this.held = {
      type,
      message,
      ...(typeof params.defaultPrompt === 'string' ? { defaultPrompt: params.defaultPrompt.slice(0, 200) } : {}),
      openedAt,
      expiresAt: openedAt + holdMs,
    }
    this.timer = setTimeout(() => void this.dismissPending('timeout'), holdMs)
    ;(this.timer as { unref?: () => void }).unref?.()
    for (const w of [...this.waiters]) w(this.held)
  }

  /** `Page.javascriptDialogClosed`: the page or someone else answered it. */
  closed(): void {
    this.held = undefined
    this.clearTimer()
  }

  get pending(): HeldDialog | undefined {
    return this.held
  }

  /** Resolves with the held dialog as soon as there is one (immediately if one is already held). */
  watch(): { promise: Promise<HeldDialog>; cancel: () => void } {
    let resolveFn!: (d: HeldDialog) => void
    const promise = new Promise<HeldDialog>(resolve => {
      resolveFn = resolve
    })
    if (this.held) {
      resolveFn(this.held)
      return { promise, cancel: () => undefined }
    }
    this.waiters.add(resolveFn)
    return { promise, cancel: () => void this.waiters.delete(resolveFn) }
  }

  /** The tool's answer. Undefined when nothing is held. `promptText` is only used for prompt dialogs. */
  async resolve(accept: boolean, promptText?: string): Promise<HeldDialog | undefined> {
    const d = this.held
    if (!d) return undefined
    this.held = undefined
    this.clearTimer()
    this.record({ type: d.type, message: d.message, handledAs: accept ? 'accepted' : 'dismissed', at: this.now(), by: 'tool' })
    await this.respond(accept, d.type === 'prompt' ? (promptText ?? '') : undefined)
    return d
  }

  /** Timeout, Stop or release: dismiss (never accept). */
  async dismissPending(by: 'timeout' | 'stop'): Promise<void> {
    const d = this.held
    if (!d) return
    this.held = undefined
    this.clearTimer()
    this.record({ type: d.type, message: d.message, handledAs: 'dismissed', at: this.now(), by })
    await this.respond(false).catch(() => undefined)
  }

  /** Dialogs answered since the last call (cleared on read), for the next action result. */
  drain(): DialogRecord[] {
    return this.records.splice(0)
  }

  /** Session ending: a dialog still held is dismissed so the page is not left frozen. */
  dispose(): void {
    if (this.disposed) return
    void this.dismissPending('stop')
    this.disposed = true
    this.waiters.clear()
  }

  private record(r: DialogRecord): void {
    this.records.push(r)
    if (this.records.length > 20) this.records.shift()
    this.history.push(r)
    if (this.history.length > 50) this.history.shift()
  }

  /** Every dialog this gate has answered (diagnostics; `drain` only returns what the next result should report). */
  get all(): readonly DialogRecord[] {
    return this.history
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }
}

export type DialogRace<T> = { done: true; value: T } | { done: false; dialog: HeldDialog }

/**
 * Runs `op` (a click, a key press) and returns early when it opens a held dialog: the operation that caused a confirm()
 * does not finish until the dialog is answered, so awaiting it would hang. The operation keeps running in the
 * background; its late result or error is swallowed (the caller reports the dialog instead).
 */
export async function raceDialog<T>(gate: DialogGate, op: () => Promise<T>): Promise<DialogRace<T>> {
  // A dialog already held means the page is frozen: do not start anything.
  if (gate.pending) return { done: false, dialog: gate.pending }
  const watcher = gate.watch()
  const running = op()
  running.catch(() => undefined)
  try {
    return await Promise.race([
      running.then((value): DialogRace<T> => ({ done: true, value })),
      watcher.promise.then((dialog): DialogRace<T> => ({ done: false, dialog })),
    ])
  } finally {
    watcher.cancel()
  }
}

/**
 * REGFIX-B: what a step's result says about dialogs that are ALREADY CLOSED (answered by this layer, by the hold timeout, or at Stop), as plain facts.
 * An alert() has no choice and was accepted at once: the model is told what the page said and that nothing is left to do. Without this the old wording
 * ("dialog(s) appeared ... Effect: dialog") read as an open dialog, and the model called handle_dialog again and again (the demo shop's "Product added").
 * Ported from browser-use 0.13 `browser/watchdogs/popups_watchdog.py` (+ `agent/prompts.py` "Auto-closed JavaScript dialogs": the message of a dialog the platform
 * closed is reported in the next state) and nanobrowser `core/controller.ts` (a dialog is "pending" only while it is open; `javascriptDialogClosed` clears it).
 * Not ported: browser-use's blanket accept of confirm / beforeunload (here a confirm is held and judged; only alert is accepted, as before).
 * The message is page text: it is JSON-quoted here, and the caller's result is enveloped as untrusted page text by the dispatcher; it never decides anything.
 * Dialogs the model itself answered with handle_dialog (`by: 'tool'`) were reported by that call and are not repeated.
 */
export function closedDialogSentences(records: ReadonlyArray<{ type: string; message: string; by?: DialogRecord['by']; handledAs?: DialogRecord['handledAs'] }>): string[] {
  const out: string[] = []
  for (const r of records) {
    if (r.by === 'tool') continue
    const said = r.message.trim() ? ` ${JSON.stringify(r.message.replace(/\s+/g, ' ').trim().slice(0, MESSAGE_MAX))}` : ''
    if (r.type === 'alert') out.push(`The page showed a message:${said || ' (empty)'}. It is closed; nothing more to do.`)
    else if (r.type === 'beforeunload') out.push(r.handledAs === 'accepted' ? 'The page asked whether to leave it; it only held what Acira had typed in this tab of its own, so Acira left it. Nothing to answer.' : 'The page asked whether to leave it; Acira chose to stay on the page. Nothing to answer.')
    else out.push(`A ${r.type} dialog${said ? ` (${said.trim()})` : ''} was ${r.by === 'timeout' ? 'not answered within 30 seconds and was dismissed' : 'dismissed when the task stopped'}; nothing was confirmed. Nothing is waiting now.`)
  }
  return out
}

/**
 * Plain words for a refusal while a dialog is held. Deliberately WITHOUT the dialog text: this goes into an error
 * message, which is not enveloped as untrusted page text (the opening call's result carried the text as data).
 */
export function describeHeld(d: Pick<HeldDialog, 'type'>): string {
  return `A ${d.type === 'prompt' ? 'prompt' : 'confirm'} dialog is open on this tab and has frozen the page. Call handle_dialog with action "accept" or "dismiss" (accepting needs the user's approval). It is dismissed automatically after 30 seconds.`
}
