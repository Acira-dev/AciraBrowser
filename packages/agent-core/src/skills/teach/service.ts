// SPDX-License-Identifier: AGPL-3.0-only
// "Teach Acira": one recording session at a time. start -> the user shows the task in the current tab -> stop -> a draft the
// user reviews (steps, parameters, what the rules will do) -> save as a skill. Recorded values live only in this object's
// memory until the user saves; saving keeps a typed value only where the user chose to keep it as a default.

import { randomUUID } from 'node:crypto'
import type { BrowserHost, CdpTransport, ProfileInfo, TabInfo } from '../../contracts'
import type { Clock, Logger } from '../../mcp/ports'
import { systemClock } from '../../mcp/ports'
import type { SkillRow, SkillService } from '../service'
import { applyEdits, convertSteps, finalize, viewOf, type DraftModel } from './converter'
import { acquireObserverTransport } from './observer'
import { TeachRecorder, type TeachRecorderOptions } from './recorder'
import type { DraftEdits, SkillDraftView, StopReason } from './types'

/**
 * What teaching needs from the browser host (F's BrowserHost provides all of it). `setWorkingIndicator` is the VISIBLE in-page
 * indicator: recording never starts without it, and it is switched off whenever recording ends.
 */
export type TeachHost = Pick<BrowserHost, 'activeTab' | 'getTab' | 'acquireCdp' | 'listProfiles' | 'onTabClosed' | 'setWorkingIndicator'>

/** Shown on the page's own indicator (mode 'recording') while Acira watches. */
export const INDICATOR_LABEL = 'Acira is watching you teach'

export class TeachError extends Error {
  constructor(readonly code: 'no_tab' | 'not_web' | 'restricted' | 'busy' | 'no_indicator' | 'already_recording' | 'not_recording' | 'no_draft', message: string) {
    super(message)
  }
}

export type TeachState = 'idle' | 'recording' | 'review'

export interface TeachStatus {
  state: TeachState
  /** recording: steps so far (a count, never content). */
  steps?: number
  host?: string
  startedAt?: number
  /** review: the draft. */
  draft?: SkillDraftView
  /** Why the last recording ended, when it was not the user's Stop. */
  endedBecause?: StopReason
  /** idle after a stop that recorded nothing. */
  note?: string
}

export const DISCLOSURE =
  'Acira will watch this tab while you do the task once: the pages you visit, what you click, and the names of the fields you fill in. It never records passwords, card numbers or codes, and what you type is hidden unless you keep it. Nothing leaves your computer. You review everything before it is saved. It stops when you press Stop, close the tab, or after 10 minutes.'

export interface TeachDeps {
  host: TeachHost
  skills: Pick<SkillService, 'saveTaught'>
  clock?: Clock
  log?: Logger
  newId?: () => string
  /** Test seam. */
  recorderFactory?: (o: TeachRecorderOptions) => TeachRecorder
  trustSynthetic?: boolean
}

interface Session {
  tab: TabInfo
  recorder: TeachRecorder
  offClosed?: () => void
  endedBecause?: StopReason
  model?: DraftModel
  indicatorOn?: boolean
}

function isWeb(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

export class TeachService {
  private readonly clock: Clock
  private session?: Session
  private idle: { note?: string; endedBecause?: StopReason } = {}

  constructor(private readonly deps: TeachDeps) {
    this.clock = deps.clock ?? systemClock
  }

  status(): TeachStatus {
    const s = this.session
    if (!s) return { state: 'idle', ...(this.idle.note ? { note: this.idle.note } : {}), ...(this.idle.endedBecause ? { endedBecause: this.idle.endedBecause } : {}) }
    if (s.model) return { state: 'review', draft: viewOf(s.model), ...(s.endedBecause ? { endedBecause: s.endedBecause } : {}) }
    return { state: 'recording', steps: s.recorder.stepCount, host: safeHost(s.tab.url), startedAt: s.recorder.startedAt }
  }

  /** Start recording the user's current tab (or `tabId`). */
  async start(tabId?: string): Promise<TeachStatus> {
    if (this.session) throw new TeachError('already_recording', this.session.model ? 'Finish or discard the draft you are reviewing first.' : 'Already recording.')
    const { host } = this.deps
    const tab = tabId ? await host.getTab(tabId) : await host.activeTab()
    if (!tab) throw new TeachError('no_tab', 'Open the page where you want to show the task, then try again.')
    if (!isWeb(tab.url)) throw new TeachError('not_web', 'Acira can only watch web pages (http or https), not browser pages or files.')
    let profiles: ProfileInfo[] = []
    try {
      profiles = await host.listProfiles()
    } catch {
      /* treated as unknown: fall through to the lease */
    }
    if (profiles.find((p) => p.profileId === tab.profileId)?.restricted) throw new TeachError('restricted', 'Acira does not record in private or secured windows.')
    const transport: CdpTransport | null = await acquireObserverTransport(host, tab.tabId)
    if (!transport) throw new TeachError('busy', 'Another tool (such as the developer tools) is using this page. Close it and try again.')
    // The visible indicator comes first: no indicator, no recording (the person must always be able to see that Acira is watching).
    try {
      await host.setWorkingIndicator(tab.tabId, { mode: 'recording', label: INDICATOR_LABEL })
    } catch {
      try {
        transport.release()
      } catch {
        /* ignore */
      }
      throw new TeachError('no_indicator', 'Acira could not show that it is watching this page, so it did not start. Try again.')
    }

    const make = this.deps.recorderFactory ?? ((o: TeachRecorderOptions) => new TeachRecorder(o))
    const session: Session = { tab, recorder: undefined as unknown as TeachRecorder, indicatorOn: true }
    const recorder = make({
      transport,
      startUrl: tab.url,
      now: () => this.clock.now(),
      trustSynthetic: this.deps.trustSynthetic,
      onStopped: (reason) => void this.autoStopped(session, reason),
    })
    session.recorder = recorder
    this.session = session
    this.idle = {}
    try {
      await recorder.start()
    } catch (e) {
      this.session = undefined
      this.indicatorOff(session)
      this.deps.log?.('warn', 'teach start failed', { error: e instanceof Error ? e.name : 'unknown' })
      throw new TeachError('busy', 'Acira could not start watching this page.')
    }
    session.offClosed = host.onTabClosed((id) => {
      if (id === tab.tabId) void recorder.handleGone('tab_closed')
    })
    return this.status()
  }

  /** The recorder ended without the user pressing Stop (tab closed, time or step limit): go to review with what we have. */
  private async autoStopped(session: Session, reason: StopReason): Promise<void> {
    if (this.session !== session || session.model) return
    session.endedBecause = reason
    this.toReview(session)
  }

  /** Switch the page indicator off (best effort; the tab may be gone). Once per session. */
  private indicatorOff(session: Session): void {
    if (!session.indicatorOn) return
    session.indicatorOn = false
    void Promise.resolve()
      .then(() => this.deps.host.setWorkingIndicator(session.tab.tabId, { mode: 'off' }))
      .catch(() => undefined)
  }

  private toReview(session: Session): void {
    session.offClosed?.()
    this.indicatorOff(session)
    const steps = session.recorder.steps()
    if (steps.length === 0) {
      this.session = undefined
      this.idle = { note: 'Nothing was recorded. Try again and click or type on the page while Acira is watching.', ...(session.endedBecause ? { endedBecause: session.endedBecause } : {}) }
      return
    }
    session.model = convertSteps(steps, { draftId: this.deps.newId?.() ?? `draft_${randomUUID()}`, startUrl: session.recorder.startUrl() || session.tab.url, today: new Date(this.clock.now()).toISOString().slice(0, 10) })
  }

  /** The user pressed Stop: turn what was recorded into a draft. */
  async stop(): Promise<TeachStatus> {
    const s = this.session
    if (!s || s.model) throw new TeachError('not_recording', 'Acira is not recording.')
    await s.recorder.stop('user')
    this.toReview(s)
    return this.status()
  }

  discard(): TeachStatus {
    const s = this.session
    if (s) {
      s.offClosed?.()
      this.indicatorOff(s)
      if (s.recorder.recording) void s.recorder.stop('user')
    }
    this.session = undefined
    this.idle = {}
    return this.status()
  }

  /** Explicit "Show" on a masked value: the only way a typed value reaches the panel. */
  reveal(stepId: string): string | undefined {
    const step = this.session?.model?.steps.find((x) => x.id === stepId)
    return step && !step.handoff ? step.value : undefined
  }

  /** Save the reviewed draft as a skill. */
  save(edits: DraftEdits = {}): SkillRow {
    const s = this.session
    if (!s?.model) throw new TeachError('no_draft', 'There is no draft to save.')
    const model = applyEdits(s.model, edits)
    const row = this.deps.skills.saveTaught(finalize(model))
    this.session = undefined
    this.idle = {}
    return row
  }

  dispose(): void {
    this.discard()
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}
