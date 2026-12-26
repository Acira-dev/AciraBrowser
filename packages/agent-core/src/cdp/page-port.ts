// SPDX-License-Identifier: AGPL-3.0-or-later
// Replaces BrowserOS PageManager (fork-only Browser.* domain) for the ported observer/input/navigation code.
// Written for Acira; the surrounding interface shape follows BrowserOS packages/browser-core/src/core/pages.ts.

import type { ProtocolApi } from './protocol'

export interface PageSessionHandle {
  /** Root (page-level) CDP session for the tab. */
  session: ProtocolApi
  /** Always '' for the page's own session; OOPIF sessions are resolved through FrameRegistry. */
  sessionId: string
  url: string
}

/**
 * CLICKMARK (founder, 10 Dec: "you rarely see what exactly he's clicking on"): what the agent is about to act on, for the browser's own pointer overlay. `box` is the
 * element's box in the session's viewport CSS px (the same read that gave the press point); 'end' says the typing into the last 'type' target is over.
 */
export interface TargetMark {
  kind: 'click' | 'type' | 'select' | 'end'
  box?: { x: number; y: number; width: number; height: number }
}

/** What the observer / input / navigation layers need from "their" page. One instance per tab. */
export interface PagePort {
  /** Resolves the live root session, reacquiring the lease if the debugger was detached. */
  getSession(): Promise<PageSessionHandle>
  /** Best-effort current URL of the tab from the host (used only when Page.getFrameTree fails). */
  currentUrl(): Promise<string | undefined>
  /** CLICKMARK: shows the person where the agent acts (decoration only: synchronous, never throws, never waited for). Marks on another session than the page's own (an out-of-process frame) are dropped. */
  showTarget?(session: ProtocolApi, mark: TargetMark): void
}
