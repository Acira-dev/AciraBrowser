// SPDX-License-Identifier: AGPL-3.0-only
/* The Settings slot's ask (AciraAgentSettings.tsx): an open Acira page in Settings asks main to place the agent view over its column, and asks again while main says no
 * (main says no while the window's tab in front is not this Settings tab yet). Pure: no React, no DOM, so tests/settings-slot-ask.test.ts drives it with a stand-in main.
 *
 * 14.10 (the founder's 14.9 Insider report: the Model page's rows drawn over About): main's "no" to a page's first ask can arrive after that page was left (Settings came
 * back on its Model page and went straight on to the page it was opened for). That late answer re-armed the retry of a page that no longer existed, which asked again with the
 * NEW page's column, and main, by then with Settings in front, placed the agent view over it. Now an ask that was stopped never sends again, whatever answer comes back, and
 * every ask carries its page's serial so main can drop one that comes from a page that has let go (desktop/settings-slot-order.cjs). */

/** One quick try every 100 ms for 3 s, then one every half second for a minute: right after the agent is switched on its view can take that long to start (HANDS-ON, 23 Nov). */
export const SLOT_RETRIES_QUICK = 30;
export const SLOT_RETRIES_SLOW = 120;

export type SlotRect = { x: number; y: number; width: number; height: number };
/** What the page asks for: its section, the title and lede the agent view draws (translated by the chrome), the row a search result named, the column. */
export type SlotWords = { section: string; title?: string; lede?: string; anchor?: string; rect: SlotRect };
/** An ask as sent: the page's serial with it. A release (`release: true`, no rect) says the page is gone. */
export type SlotMessage = (SlotWords & { serial: number }) | { release: true; serial: number };

/** Serials grow for the life of this interface page: a page opened later always has a larger one than every page before it (main resets its record when the interface reloads). */
let lastSerial = 0;

export interface SlotAskOptions {
  /** sends one message to main; resolves to main's answer (false: it did not take the slot) */
  send: (message: SlotMessage) => Promise<unknown>;
  /** what to ask for right now (measured when the ask is made) */
  words: () => SlotWords;
  /** the quiet "Starting…" line: on while main keeps refusing, off once it takes the slot or the page is left */
  waiting: (on: boolean) => void;
  /** timers (tests pass their own) */
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export interface SlotAsk {
  /** asks, unless the same thing was already asked */
  report: () => void;
  /** the page is left: no ask from it is ever sent again, and main is told */
  stop: () => void;
  readonly serial: number;
}

export function askForSlot({ send, words, waiting, setTimer = (run, ms) => setTimeout(run, ms), clearTimer = timer => clearTimeout(timer as ReturnType<typeof setTimeout>) }: SlotAskOptions): SlotAsk {
  const serial = ++lastSerial;
  let last = '', retries = 0, timer: unknown = null, stopped = false;
  const report = () => {
    if (stopped) return;
    const asked = words();
    const key = `${asked.section}:${asked.title ?? ''}:${asked.lede ?? ''}:${asked.anchor ?? ''}:${asked.rect.x},${asked.rect.y},${asked.rect.width},${asked.rect.height}`;
    if (key === last) return;
    last = key;
    // UX pass FA (U1-02): main answers false when it did not take the slot (the window's active tab was not this Settings tab yet, as when coming back from a chat tab). The same rect is then
    // asked for again a moment later; without this the dedupe above kept the agent view away for good (blank page; only another section brought it back).
    void send({ ...asked, serial }).then(accepted => {
      if (stopped) return; // the page was left while main was answering: its answer changes nothing and is never retried
      if (accepted !== false) { retries = 0; waiting(false); return; }
      if (retries >= 3) waiting(true);
      if (last === key && retries++ < SLOT_RETRIES_QUICK + SLOT_RETRIES_SLOW) { last = ''; if (timer !== null) clearTimer(timer); timer = setTimer(report, retries <= SLOT_RETRIES_QUICK ? 100 : 500); }
    }, () => undefined);
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
    waiting(false);
    void send({ release: true, serial }).catch(() => undefined);
  };
  return { report, stop, serial };
}
