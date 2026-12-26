// SPDX-License-Identifier: AGPL-3.0-only
/* Audit 99 D2 (F3): the address-suggestion list goes away AT ONCE when the agent takes over the New Tab box.
 *
 * The list is the native overlay (a separate view above the interface). Like every popup it leaves with the browser's own exit (composition.cjs MaterialHost.hide: it stays on screen for
 * the vapor exit, about 250 ms, at the place it had). On a normal Enter in the box that is right. On the agent hand-off the box glides away to the chat's composer in the same moment, so the
 * list's exit was left behind as a blurred copy floating over the empty page. For that one path main puts the host away at once: MaterialHost.hide() takes its immediate branch when the
 * layout it is given says reduced motion, and only that call sees the flag (the layout is put back as it was straight after, and the overlay is gone from it).
 *
 * Only the agent hand-off calls this (desktop/agent/panel.cjs openComposer, when the request comes from the New Tab box). A search or an address typed and sent, Esc, a blur, a click
 * elsewhere and every other close of the list keep the browser's own exit animation; nothing else in the browser reaches this function. */
function createSuggestionsHider({ getLayout, setLayout, placeHost, publishLayout, overlayId, emitBrowser }) {
  return function hideSuggestionsNow() {
    const before = getLayout(), current = before && before.overlay;
    if (!current || current.kind !== 'suggestions') return false; // any other popup (a menu, a card, a toast) is none of this hand-off's business
    setLayout({ ...before, overlay: undefined, reducedMotion: true });
    try { placeHost('overlay', undefined); } finally { setLayout({ ...before, overlay: undefined }); }
    publishLayout();
    const id = overlayId(current);
    if (id) emitBrowser({ type: 'overlay-dismissed', id });
    return true;
  };
}

module.exports = { createSuggestionsHider };
