// SPDX-License-Identifier: AGPL-3.0-only
// Q-REL (board finding 3): a crash / power loss / forced restart in the middle of a run used to cost the model everything: the assistant
// message was saved only at the end of the turn, so "Run again" (or "continue") started a model that had never seen the finished steps,
// and writes outside the effect journal (fills, add-to-cart-style clicks) were simply done again. Two pieces fix it:
//   1. PartialTranscript: the turn's assistant message is saved again every time a tool call settles (scrubbed exactly like the final one),
//      so after a restart the next run's history holds the calls and results that had finished (dangling calls are closed as usual).
//   2. interruptedNote: when the chat's previous run ended `interrupted`, the next run's model gets one trusted runtime note before the
//      person's message: what was already done (from the ledger: steps with delivery 'done' that change the page) and what may or may not
//      have happened (ops in flight at the crash + effect-journal rows still 'sent'). Labels are clipped page labels, framed as such.
// The AP-3 effect journal stays the hard guard for journaled classes; this makes the model itself not redo the rest.

import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai'
import type { ActionKind, RunEvent, Store } from '../contracts'
import { sanitizeValue } from './util'

/** Steps that change something (a page, a form, a tab, a file, a connector). Reads, waits and meta steps are not listed. */
const CHANGING_KINDS: ReadonlySet<ActionKind> = new Set<ActionKind>([
  'navigate', 'click', 'type', 'fill', 'select', 'press', 'check', 'uncheck', 'drag', 'upload', 'download', 'tab_open', 'tab_close', 'vault_fill', 'connector',
])
const MAX_LISTED = 20

interface RunRowLike { id: string; chatId?: string; state?: string; startedAt?: number }
interface EffectRowLike { runId?: string; state?: string; label?: string }

function label(text: string | undefined): string {
  return sanitizeValue(String(text ?? '').replace(/[\r\n]+/g, ' '), 120)
}

/** The trusted note for the run that follows an interrupted one in the same chat; undefined when the chat's last run was not interrupted. */
export function interruptedNote(store: Store, chatId: string): string | undefined {
  try {
    const rows = store.repo<RunRowLike>('runs').list({ chatId })
    const last = rows.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0]
    if (!last || last.state !== 'interrupted') return undefined
    const steps = store
      .events(last.id)
      .filter((e): e is Extract<RunEvent, { type: 'step' }> => e.type === 'step')
      .map((e) => e.step)
    const doneCount = steps.filter((s) => s.delivery === 'done').length
    const done = steps.filter((s) => s.delivery === 'done' && CHANGING_KINDS.has(s.kind)).map((s) => label(s.summary)).filter(Boolean)
    const unsure = steps.filter((s) => s.delivery === 'unknown' && s.summary !== 'Interrupted while running').map((s) => label(s.summary)).filter(Boolean)
    let inFlight = steps.filter((s) => s.delivery === 'unknown' && s.summary === 'Interrupted while running').length
    try {
      // the effect journal knows WHAT a consequential write in flight was ("Place order" on shop.example)
      for (const e of store.repo<EffectRowLike & { id: string }>('effects').list({ runId: last.id })) {
        if (e.state === 'sent' || e.state === 'unknown') {
          const l = label(e.label)
          if (l && !unsure.includes(l)) unsure.push(l)
          if (inFlight > 0) inFlight -= 1
        }
      }
    } catch {
      /* no journal table in this store */
    }
    const lines = [
      `[Acira] The previous run of this task was interrupted (Acira closed or the computer restarted) after ${doneCount} finished step${doneCount === 1 ? '' : 's'}.`,
    ]
    if (done.length > 0) {
      const shown = done.slice(-MAX_LISTED)
      lines.push(`These actions were already done (labels come from the page): ${shown.map((d) => `"${d}"`).join('; ')}${done.length > shown.length ? ` (and ${done.length - shown.length} earlier)` : ''}. Do not do them again.`)
    }
    if (unsure.length > 0 || inFlight > 0) {
      const what = [...unsure.map((u) => `"${u}"`), ...(inFlight > 0 ? [`${inFlight} action${inFlight === 1 ? '' : 's'} that ${inFlight === 1 ? 'was' : 'were'} running at that moment`] : [])].join('; ')
      lines.push(`These may or may not have happened: ${what}. Look at the page to check before repeating any of them, and ask the person if you cannot tell.`)
    }
    lines.push('Continue from where it stopped instead of starting over.')
    return lines.join(' ')
  } catch {
    return undefined
  }
}

function settledTools(m: UIMessage): number {
  let n = 0
  for (const p of m.parts ?? []) {
    const part = p as { type?: string; state?: string }
    if ((part.type === 'dynamic-tool' || part.type?.startsWith('tool-')) && (part.state === 'output-available' || part.state === 'output-error')) n += 1
  }
  return n
}

/**
 * Folds the turn's UI chunks into the assistant message as it grows and calls `save` each time one more tool call has settled. Never throws
 * into the run: a broken fold only means the end-of-turn save is the one that counts (as before).
 */
export class PartialTranscript {
  private ctl: ReadableStreamDefaultController<UIMessageChunk> | undefined
  private saved = 0
  private last: UIMessage | undefined
  private readonly done: Promise<void>

  constructor(private readonly save: (message: UIMessage) => void, continued?: UIMessage) {
    const stream = new ReadableStream<UIMessageChunk>({ start: (c) => void (this.ctl = c) })
    this.done = (async () => {
      try {
        for await (const m of readUIMessageStream({ stream, ...(continued ? { message: continued } : {}) })) {
          this.last = m
          const n = settledTools(m)
          if (n > this.saved) {
            this.saved = n
            try {
              this.save(m)
            } catch {
              /* the end-of-turn save still runs */
            }
          }
        }
      } catch {
        /* see above */
      }
    })()
  }

  /** How many parts the growing assistant message has right now (where a message read between two steps sits in it). */
  get partCount(): number {
    return this.last?.parts.length ?? 0
  }

  push(chunk: UIMessageChunk): void {
    try {
      this.ctl?.enqueue(chunk)
    } catch {
      /* closed */
    }
  }

  /** Ends the fold and waits for it (so a late save never lands after the final one). */
  async close(): Promise<void> {
    try {
      this.ctl?.close()
    } catch {
      /* already closed */
    }
    this.ctl = undefined
    await this.done
  }
}
