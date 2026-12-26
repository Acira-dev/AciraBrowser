// SPDX-License-Identifier: AGPL-3.0-only
// The recording logic of "Teach by showing": limits, the step builder, and what to do when the tab goes away. It owns NO debugger
// access: everything that touches the page debugger lives in observer.ts (the single, documented, read-only exception). It sends
// no input, changes nothing in the page, and never sees a password / card / one-time-code value (page-script.ts, steps.ts).

import type { CdpTransport } from '../../contracts'
import { TeachObserver } from './observer'
import { StepBuilder } from './steps'
import { DEFAULT_LIMITS, type RecorderLimits, type RecordedStep, type StopReason } from './types'

export { TEACH_BINDING, TEACH_WORLD } from './observer'

export interface TeachRecorderOptions {
  transport: CdpTransport
  /** The page the user is on when recording starts. */
  startUrl: string
  now?: () => number
  limits?: Partial<RecorderLimits>
  /** Called after each new or updated step with a count only (never a value). */
  onActivity?: (info: { steps: number }) => void
  /** Called once when the recorder stops for a reason other than the caller's own `stop()`. */
  onStopped?: (reason: StopReason) => void
  /** TESTS ONLY (jsdom): accept synthetic events. */
  trustSynthetic?: boolean
}

export class TeachRecorder {
  private readonly now: () => number
  private readonly limits: RecorderLimits
  private readonly builder: StepBuilder
  private readonly observer: TeachObserver
  private timer?: ReturnType<typeof setTimeout>
  private active = false
  private stopped?: StopReason
  readonly startedAt: number

  constructor(private readonly o: TeachRecorderOptions) {
    this.now = o.now ?? Date.now
    this.limits = { ...DEFAULT_LIMITS, ...o.limits }
    this.startedAt = this.now()
    this.builder = new StepBuilder({ now: this.now, startedAt: this.startedAt, maxSteps: this.limits.maxSteps, startUrl: o.startUrl })
    this.observer = new TeachObserver(o.transport, { trustSynthetic: o.trustSynthetic })
  }

  get recording(): boolean {
    return this.active
  }

  get stopReason(): StopReason | undefined {
    return this.stopped
  }

  get stepCount(): number {
    return this.builder.steps.length
  }

  startUrl(): string {
    return this.builder.startPage()
  }

  /** A copy of the steps so far, WITH the values of non-sensitive fields (memory only; the caller must not log them). */
  steps(): RecordedStep[] {
    return structuredClone(this.builder.steps)
  }

  async start(): Promise<void> {
    if (this.active || this.stopped) throw new Error('already started')
    this.active = true
    try {
      await this.observer.attach({
        message: (payload) => this.after(this.builder.fromPage(payload)),
        navigated: (url, sameDocument) => this.after(this.builder.navigated(url, sameDocument)),
      })
      this.timer = setTimeout(() => void this.finish('time'), this.limits.maxMs)
      this.timer.unref?.()
    } catch (e) {
      await this.finish('error')
      throw e
    }
  }

  private after(step: RecordedStep | undefined): void {
    if (step) this.o.onActivity?.({ steps: this.builder.steps.length })
    if (this.builder.full) void this.finish('limit')
  }

  /** The user pressed Stop (or the tab closed / the debugger detached). Returns the steps. */
  async stop(reason: StopReason = 'user'): Promise<RecordedStep[]> {
    await this.finish(reason, true)
    return this.steps()
  }

  /** The tab went away under us. */
  async handleGone(reason: StopReason = 'tab_closed'): Promise<void> {
    await this.finish(reason)
  }

  private async finish(reason: StopReason, caller = false): Promise<void> {
    if (this.stopped) return
    this.stopped = reason
    this.active = false
    if (this.timer) clearTimeout(this.timer)
    // Undo what the observer installed (unless the page is gone) and release the debugger lease.
    await this.observer.detach(reason !== 'tab_closed' && reason !== 'detached')
    if (!caller) this.o.onStopped?.(reason)
  }
}
