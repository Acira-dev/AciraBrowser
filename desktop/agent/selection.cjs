'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The text the person has selected on the active page, for the panel's "Ask about this" (the shell `context` push gets a `selection` string).
// Rules: plain text only, at most 8000 characters, an empty string when nothing is selected, pushed only after it held still for one poll (about 300 ms),
// never read from a private, Tor or secured tab (the caller passes only tabs the agent may see), never from a password / card / one-time-code field,
// and never from a page that is not an ordinary web page.
//   cleanSelection(text) -> string                     (the post-processing every selection goes through)
//   SELECTION_SCRIPT                                    (evaluated in the page; returns a string, '' when there is nothing or it must not be read)
//   createSelectionWatcher({read, onChange, intervalMs}) -> {start(), stop(), reset(), value()}
const MAX_CHARS = 8000;
const POLL_MS = 300;

/** Plain text: no control characters (tabs and line breaks stay), runs of blank lines collapse, capped at MAX_CHARS. */
function cleanSelection(text) {
  if (typeof text !== 'string' || !text) return '';
  let value = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '').replace(/\r\n?/g, '\n');
  value = value.replace(/\n{3,}/g, '\n\n').trim();
  return value.length > MAX_CHARS ? value.slice(0, MAX_CHARS) : value;
}

// Runs in the page's own world with no arguments. Reads window.getSelection() only; the focused control (also inside shadow roots) decides whether the text may leave the page.
const SELECTION_SCRIPT = `(() => {
  try {
    let a = document.activeElement;
    for (let depth = 0; a && a.shadowRoot && a.shadowRoot.activeElement && depth < 8; depth++) a = a.shadowRoot.activeElement;
    const sensitive = el => {
      if (!el || el.nodeType !== 1) return false;
      const tag = String(el.tagName || '').toUpperCase();
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return false;
      const type = String(el.type || '').toLowerCase();
      const hint = String(el.getAttribute('autocomplete') || '').toLowerCase() + ' ' + String(el.name || '') + ' ' + String(el.id || '') + ' ' + String(el.getAttribute('aria-label') || '') + ' ' + String(el.placeholder || '');
      return type === 'password' || type === 'hidden' || /cc-|one-time-code|current-password|new-password|otp|passw|passcode|cvv|cvc|security.?code|card.?number|\\bpin\\b|ssn/i.test(hint);
    };
    if (sensitive(a)) return '';
    // text typed into an ordinary field is not part of window.getSelection() (it reports a collapsed range there): read the field's own selection
    if (a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && /^(text|search|url|tel|email|)$/.test(String(a.type || '').toLowerCase())))) {
      const from = a.selectionStart, to = a.selectionEnd;
      return typeof from === 'number' && typeof to === 'number' && to > from ? String(a.value).slice(from, to).slice(0, 8200) : '';
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return '';
    return String(selection.toString()).slice(0, 8200);
  } catch (error) { return ''; }
})()`;

function createSelectionWatcher({ read, onChange, intervalMs = POLL_MS, setInterval: setIntervalFn = setInterval, clearInterval: clearIntervalFn = clearInterval, log = () => {} }) {
  let timer = null, sent = '', pending = null, reading = false;
  async function tick() {
    if (reading) return;
    reading = true;
    try {
      let value = '';
      try { value = cleanSelection(await read()); } catch { value = ''; }
      if (value === sent) { pending = null; return; }
      // a value counts once it held still for one poll: dragging a selection does not push on every step
      if (pending === value) { sent = value; pending = null; try { onChange(value); } catch (error) { log('selection handler failed', error && error.message); } }
      else pending = value;
    } finally { reading = false; }
  }
  return {
    start() { if (!timer) { timer = setIntervalFn(tick, intervalMs); if (timer && timer.unref) timer.unref(); } },
    stop() { if (timer) { clearIntervalFn(timer); timer = null; } pending = null; },
    /** Forget what was sent (another tab became active): the next change is pushed at once, and the caller pushes the empty selection itself. */
    reset() { pending = null; if (sent !== '') sent = ''; },
    value: () => sent,
    tick,
  };
}

module.exports = { cleanSelection, createSelectionWatcher, SELECTION_SCRIPT, MAX_CHARS, POLL_MS };
