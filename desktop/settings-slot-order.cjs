// SPDX-License-Identifier: AGPL-3.0-only
'use strict';
/* The Settings slot's order, one per window (main.cjs acira:agentic-settings). Each open Acira page in Settings asks for the agent view with its own serial, larger than every
 * earlier page's of this window's interface (src/features/settings/settingsSlotAsk.ts), and says when it lets go (a release with the same serial). 14.10: an ask from a page
 * that has let go, or that a newer page has replaced, is dropped here, before the agent's panel sees it: the agent view is never placed for a page that is no longer on screen,
 * and the panel's held ask (panel.cjs slotWait) can never be revived by one. Messages without a serial (main's own release) are judged as before. Pure. */
function createSettingsSlotOrder() {
  let newest = 0, released = 0;
  return {
    /** 'stale' (drop it, answer no), or 'pass' (hand it to the panel). A release with a serial lets go only for the page that holds the slot or a newer one. */
    judge(message) {
      const serial = message && typeof message === 'object' && Number.isSafeInteger(message.serial) && message.serial > 0 ? message.serial : 0;
      if (!serial) return 'pass';
      if (message.release === true || !message.rect) {
        if (serial < newest) return 'stale';
        newest = serial; released = Math.max(released, serial);
        return 'pass';
      }
      if (serial < newest || serial <= released) return 'stale';
      newest = serial;
      return 'pass';
    },
    /** The interface reloaded: its serials start again from 1. */
    reset() { newest = 0; released = 0; },
  };
}
module.exports = { createSettingsSlotOrder };
