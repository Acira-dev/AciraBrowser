// SPDX-License-Identifier: AGPL-3.0-or-later
// EXEC5a item 1: an act step that opens a list says so. A click or typing on a dropdown-like control is watched from before the step (cdp/list-watch.ts: the NEW elements that
// appeared); after the step the result carries "A list opened next to it: N options: ..." so the model sees lists the snapshot never shows (select2, react-select, Kendo, jQuery UI,
// hand-made ul / li menus). A combobox input that opened nothing gets ONE ArrowDown (the key the widget's own users press), as the originals do
// (Skyvern handler.py 9986-10004 and 11465-11481: press ArrowDown when no new element appeared). No new way to act: the key goes through the same trusted input path and gate as the
// step itself, only for a target the approved facts describe as a combobox, and everything read is read-only.

import type { PageSession } from '../cdp/page-sessions'
import type { WriteGate } from '../cdp/errors'
import { ListWatch, describeList, type ListReading } from '../cdp/list-watch'
import { isNotAChoice } from './option-match'
import type { TargetFacts } from '../contracts'

const READ_WITHIN_MS = 900

export interface ListNote {
  text: string
  data: { listOpened: { options: number; texts: string[]; picker: boolean } }
}

export class ActLists {
  private reading: ListReading | undefined
  private probed = false
  private constructor(
    private readonly watch: ListWatch,
    private readonly page: PageSession,
    private readonly ref: string,
    private readonly combobox: boolean,
  ) {}

  /** Undefined when the step cannot open a list (no single target) or the page cannot be watched. */
  static async begin(page: PageSession, args: { kind: string; ref?: string; fields?: unknown }, target: TargetFacts | undefined): Promise<ActLists | undefined> {
    if (!args.ref || args.fields) return undefined
    if (!['click', 'type', 'fill', 'press', 'focus'].includes(args.kind)) return undefined
    if (target && (target.isPaymentField || target.isCredentialField || target.isOtpField)) return undefined // the options of a card / account / code chooser are not read out
    if (target && ((target.tagName === 'input' && ['checkbox', 'radio'].includes(target.inputType ?? '')) || target.role === 'checkbox' || target.role === 'radio' || target.role === 'switch')) return undefined
    try {
      const r = await page.observer.resolveRef(args.ref)
      const watch = await ListWatch.begin(r.session, { backendNodeId: r.backendNodeId })
      return watch ? new ActLists(watch, page, args.ref, target?.role === 'combobox') : undefined
    } catch {
      return undefined
    }
  }

  /** After a click / focus on a combobox that opened nothing: one ArrowDown through the same trusted path and gate. Never throws. */
  async probe(kind: string, gate: WriteGate): Promise<void> {
    if (this.probed || !this.combobox || (kind !== 'click' && kind !== 'focus')) return
    this.probed = true
    try {
      await new Promise((resolve) => setTimeout(resolve, 120))
      if (await this.watch.read()) return
      gate('check')
      await this.page.input.press('ArrowDown', this.ref, { gate })
    } catch {
      /* the key is a convenience: the step itself already happened */
    }
  }

  /** The note for the result, or undefined when nothing opened. */
  async finish(scrub?: (text: string) => string): Promise<ListNote | undefined> {
    try {
      this.reading = await this.watch.readStable(READ_WITHIN_MS, (t) => !isNotAChoice(t))
      const r = this.reading
      if (!r) return undefined
      const text = describeList(r, (t) => !isNotAChoice(t), scrub)
      if (!text) return undefined
      const choices = r.texts.filter((t) => !isNotAChoice(t))
      const clean = (t: string): string => {
        const s = scrub ? scrub(t) : t
        return s !== t || /\d(?:[ -]?\d){12,18}/.test(s) ? '(text hidden)' : s
      }
      return { text, data: { listOpened: { options: choices.length + r.moreRows, texts: choices.slice(0, 40).map(clean), picker: r.picker } } }
    } catch {
      return undefined
    }
  }

  dispose(): void {
    this.watch.dispose()
  }
}
