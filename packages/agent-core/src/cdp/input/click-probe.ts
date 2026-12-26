// SPDX-License-Identifier: AGPL-3.0-only
// Did the click arrive? A hidden (background) Electron window sometimes swallows the FIRST CDP mouse event: Input.dispatchMouseEvent
// answers, the page never sees it, and the agent reports "Clicked" for something that did not happen (found by the real-Electron harness).
// The probe arms capture-phase listeners on the target's window BEFORE the click is dispatched (pointerdown / mousedown / click / mouseup
// / pointerup, trusted events only). After the dispatch it asks whether ANY of them fired:
//   landed  -> done (never dispatched again: a landed click must not be repeated, a second click could toggle / submit twice);
//   missed  -> the caller dispatches ONCE more (the caller keeps that bound), then asks again;
//   unknown -> the probe cannot be read any more (the click navigated or replaced the document, the node is gone, the page threw):
//              counts as landed, because the one thing worse than a lost click is a repeated one.
// Any trusted mouse event reaching the window counts (not "an event on the target"), so a click that a hit-tested overlay label forwards
// to its control is still "landed". The listeners remove themselves as soon as one fires.

import type { ProtocolApi } from '../protocol'

export type ProbeState = 'landed' | 'missed' | 'unknown'

const ARM_FN = `function(){
  try {
    var doc = this.ownerDocument, win = doc && doc.defaultView;
    if (!win) return false;
    var K = Symbol.for('acira.clickProbe');
    if (win[K] && win[K].off) { try { win[K].off(); } catch (e) {} }
    var types = ['pointerdown', 'mousedown', 'mouseup', 'pointerup', 'click'];
    var st = { landed: false };
    var h = function (e) { if (e && e.isTrusted) { st.landed = true; st.off(); } };
    st.off = function () { for (var i = 0; i < types.length; i++) { try { win.removeEventListener(types[i], h, true); } catch (e) {} } };
    for (var i = 0; i < types.length; i++) win.addEventListener(types[i], h, true);
    win[K] = st;
    return true;
  } catch (e) { return false; }
}`

// final: also remove the listeners (the last look); otherwise they stay armed for a possible second dispatch.
const READ_FN = `function(final){
  try {
    var win = this.ownerDocument && this.ownerDocument.defaultView;
    var st = win && win[Symbol.for('acira.clickProbe')];
    if (!st) return -1;
    var landed = !!st.landed;
    if (final || landed) { try { st.off(); } catch (e) {} }
    return landed ? 1 : 0;
  } catch (e) { return -1; }
}`

export interface ClickProbe {
  /** Waits up to `graceMs` for the click to be seen; 'missed' only after the whole grace passed without one. */
  read(graceMs: number, final: boolean): Promise<ProbeState>
  /** Removes the listeners (best effort, never throws). */
  dispose(): Promise<void>
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const LOOK_TIMEOUT_MS = 1_500

/** Arms the probe on the target's window. Undefined when it cannot be armed: the click then goes out exactly once, as before. */
export async function armClickProbe(session: ProtocolApi, backendNodeId: number): Promise<ClickProbe | undefined> {
  try {
    const node = await session.DOM.resolveNode({ backendNodeId, objectGroup: 'acira-click-probe' })
    const objectId = node?.object?.objectId as string | undefined
    if (!objectId) return undefined
    const armed = await session.Runtime.callFunctionOn({ functionDeclaration: ARM_FN, objectId, returnByValue: true })
    if (armed?.exceptionDetails || armed?.result?.value !== true) return undefined
    const look = async (final: boolean): Promise<ProbeState> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        // A click that opened confirm()/prompt() freezes the page: the read would hang until the dialog is answered. It is bounded
        // (and a frozen page means the click DID land), never an error.
        const answer = session.Runtime.callFunctionOn({ functionDeclaration: READ_FN, objectId, arguments: [{ value: final }], returnByValue: true })
        answer.catch(() => undefined)
        const r = await Promise.race([answer, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), LOOK_TIMEOUT_MS)))])
        if (!r || r.exceptionDetails) return 'unknown'
        const v = r.result?.value
        return v === 1 ? 'landed' : v === 0 ? 'missed' : 'unknown'
      } catch {
        // execution context destroyed (navigation) or the node is gone
        return 'unknown'
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
    return {
      async read(graceMs, final) {
        const deadline = Date.now() + graceMs
        let state = await look(false)
        while (state === 'missed' && Date.now() < deadline) {
          await wait(40)
          state = await look(false)
        }
        if (state === 'missed' && final) await look(true)
        return state
      },
      async dispose() {
        // Not awaited: on a frozen page (an open confirm()) the answer only comes when the dialog is answered, and the click result
        // must not wait for tidying up. The commands are queued in order; failures (gone page) are irrelevant.
        void session.Runtime.callFunctionOn({ functionDeclaration: READ_FN, objectId, arguments: [{ value: true }], returnByValue: true }).catch(() => undefined)
        void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-click-probe' }).catch(() => undefined)
      },
    }
  } catch {
    return undefined
  }
}

/** How long a missing event is waited for before the click counts as not delivered. Only paid when the click did NOT land. */
export const CLICK_GRACE_MS = 220
