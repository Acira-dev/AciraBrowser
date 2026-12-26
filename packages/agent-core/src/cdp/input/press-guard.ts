// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-A (gaps 2.1 / N3): the press must hit what was checked.
//
// Acira hit-tests the centre of the target, then sends mouseMoved + mousePressed + mouseReleased. A page can react to the pointer ARRIVING (pointerover / mousemove)
// by dropping a transparent "Delete account" / "Buy now" control over the checked button, so the press lands on something else (reproduced in Chromium:
// fixture tests/fixtures/agent-gaps/hover-swap.html). The check happened BEFORE; this guard happens AT the press.
//
// It arms capture-phase listeners on the target's window BEFORE the events are dispatched (like the click probe, click-probe.ts). For the first trusted pointerdown /
// mousedown it looks at the deepest element of the event's composed path:
//   ok     the target, a descendant of it (shadow roots included) or the label that controls it;
//   soft   (mode 'activating' only: typing into a field, where a transparent wrapper may take the focusing click) something that is not a button, link, summary or press role;
//   wrong  anything else.
// A wrong press is cancelled where it happens: preventDefault + stopImmediatePropagation on that event and on every later pointer / mouse / click event of the gesture, so
// the page's own handlers of the element that got in the way never run, and the caller refuses with `target_changed` (Playwright's hit-target interceptor does the same).
// Arm the click probe BEFORE this guard: both sit on the same window, in registration order, and the probe must see the event the guard then stops.
//
// Honest limits: a listener the page registered on the window before ours still runs first; a page that replaces EventTarget.prototype.addEventListener can keep the
// guard from arming (the arm then answers "not armed" and the caller still has the pre-press re-hit-test); a press that went to ANOTHER frame's document (a cross-origin
// iframe slid over the target) is not seen here, only by the pre-press re-hit-test.

import type { ProtocolApi } from '../protocol'

export type GuardMode = 'strict' | 'activating'
export interface PressGuardState {
  /** Presses seen on the target (or its label / descendants). */
  presses: number
  /** Presses that landed on something else (and were cancelled). */
  wrong: number
}
export interface PressGuard {
  /** What the guard saw (undefined when it cannot be read any more: the click navigated, the node is gone, the page froze). `final` also removes the listeners. */
  read(final?: boolean): Promise<PressGuardState | undefined>
  /** Removes the listeners (best effort, never throws, not awaited). */
  dispose(): void
}

const ARM_FN = `function(mode){
  try {
    var doc = this.ownerDocument, win = doc && doc.defaultView;
    if (!win) return false;
    var K = Symbol.for('acira.pressGuard');
    if (win[K] && win[K].off) { try { win[K].off(); } catch (e) {} }
    var target = this, strict = mode !== 'activating';
    var types = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu'];
    var st = { presses: 0, wrong: 0, seenDown: false };
    function pressy(n) {
      var tg = (n.tagName || '').toLowerCase();
      var rl = ((n.getAttribute && n.getAttribute('role')) || '').toLowerCase();
      return tg === 'button' || tg === 'a' || tg === 'area' || tg === 'summary' || rl === 'button' || rl === 'link' || rl === 'menuitem' || rl === 'tab' || (tg === 'input' && /^(submit|button|image|reset)$/i.test(String(n.type || '')));
    }
    function judge(t) {
      var act = false;
      for (var n = t; n; n = n.parentNode || n.host) {
        if (n === target) return 'ok';
        if (n.nodeType === 1 && pressy(n)) act = true;
      }
      var l = t && t.closest ? t.closest('label') : null;
      if (l && l.control === target) return 'ok';
      return (!strict && !act) ? 'soft' : 'wrong';
    }
    var h = function (e) {
      if (!e || !e.isTrusted) return;
      var p = e.composedPath ? e.composedPath() : null;
      var t = (p && p[0]) || e.target;
      var v = judge(t);
      if ((e.type === 'pointerdown' || e.type === 'mousedown') && !st.seenDown) {
        st.seenDown = true;
        if (v === 'wrong') st.wrong++; else st.presses++;
      }
      if (v === 'wrong' || st.wrong > 0) {
        try { e.preventDefault(); } catch (x) {}
        try { e.stopImmediatePropagation(); } catch (x) {}
      }
    };
    st.off = function () { for (var i = 0; i < types.length; i++) { try { win.removeEventListener(types[i], h, true); } catch (e) {} } };
    for (var i = 0; i < types.length; i++) win.addEventListener(types[i], h, { capture: true, passive: false });
    win[K] = st;
    return true;
  } catch (e) { return false; }
}`

const READ_FN = `function(final){
  try {
    var win = this.ownerDocument && this.ownerDocument.defaultView;
    var st = win && win[Symbol.for('acira.pressGuard')];
    if (!st) return null;
    if (final) { try { st.off(); } catch (e) {} }
    return { presses: st.presses | 0, wrong: st.wrong | 0 };
  } catch (e) { return null; }
}`

const LOOK_TIMEOUT_MS = 1_500

/** Arms the guard on the target's window. Undefined when it cannot be armed (a page that does not answer, a transport without page functions): the pre-press re-hit-test still runs. */
export async function armPressGuard(session: ProtocolApi, backendNodeId: number, mode: GuardMode): Promise<PressGuard | undefined> {
  try {
    const node = await session.DOM.resolveNode({ backendNodeId, objectGroup: 'acira-press-guard' })
    const objectId = node?.object?.objectId as string | undefined
    if (!objectId) return undefined
    const armed = await session.Runtime.callFunctionOn({ functionDeclaration: ARM_FN, objectId, arguments: [{ value: mode }], returnByValue: true })
    if (armed?.exceptionDetails || armed?.result?.value !== true) return undefined
    return {
      async read(final = false) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          // A click that opened confirm()/prompt() freezes the page: the read is bounded and then reads as "unknown".
          const answer = session.Runtime.callFunctionOn({ functionDeclaration: READ_FN, objectId, arguments: [{ value: final }], returnByValue: true })
          answer.catch(() => undefined)
          const r = await Promise.race([answer, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), LOOK_TIMEOUT_MS)))])
          const v = r?.result?.value as { presses?: unknown; wrong?: unknown } | null | undefined
          if (!v || typeof v.presses !== 'number' || typeof v.wrong !== 'number') return undefined
          return { presses: v.presses, wrong: v.wrong }
        } catch {
          return undefined
        } finally {
          if (timer) clearTimeout(timer)
        }
      },
      dispose() {
        void session.Runtime.callFunctionOn({ functionDeclaration: READ_FN, objectId, arguments: [{ value: true }], returnByValue: true }).catch(() => undefined)
        void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-press-guard' }).catch(() => undefined)
      },
    }
  } catch {
    return undefined
  }
}

/** The one sentence the model gets when the press was cancelled or never sent because the page changed what is under the pointer. */
export const PRESS_CHANGED_MESSAGE =
  'The page changed what was under the pointer after Acira checked the element, so the click was cancelled and nothing was pressed. Take a fresh snapshot and look at the page again before deciding.'
