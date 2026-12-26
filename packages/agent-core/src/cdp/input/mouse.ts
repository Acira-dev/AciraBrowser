// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/input/mouse.ts, AGPL-3.0-or-later; modified for Acira.
import type { WriteGate } from '../errors'
import type { ProtocolApi } from '../protocol'

export type MouseButton = 'left' | 'middle' | 'right'

// Each dispatch group (click, drag, wheel) checks the gate once up front and is then allowed to
// finish: aborting between mousePressed and mouseReleased would leave the button held down.
//
// PERF (harness, Electron 44): on a background tab whose page contains a cross-origin iframe, an AWAITED lone
// mouseMoved or mouseWheel is only acknowledged after ~1 s (an input-ack timeout), while mousePressed/Released are
// acknowledged in ~1 ms and CDP preserves command order. So pointer groups are pipelined (all events sent
// back-to-back, one await at the end) and events whose ack is not needed for correctness (hover move, wheel) are
// bounded by `sendBounded` instead of awaited to completion.

type MouseParams = Record<string, unknown>

/**
 * Awaits `promise` for at most `waitMs`. A late ack/failure is swallowed (the event was queued in order and is
 * not actionable); a failure before the deadline still propagates.
 */
export async function sendBounded(
  promise: Promise<unknown>,
  waitMs: number,
): Promise<void> {
  promise.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const mouse = (session: ProtocolApi, params: MouseParams): Promise<unknown> =>
  session.Input.dispatchMouseEvent(params)

/** How long the pointer's arrival is waited for before the press: the ack comes after the page's own pointer handlers have run (a lone ack can lag ~1 s on a background tab with an out-of-process iframe). */
const MOVE_ACK_MS = 150

export async function dispatchClick(
  session: ProtocolApi,
  x: number,
  y: number,
  button: MouseButton,
  clickCount: number,
  modifiers: number,
  gate?: WriteGate,
  /**
   * R101 W-GAPS-A: re-check what is under the pointer AFTER it arrived and BEFORE the press (a page that swaps the target on pointerover / mousemove is seen here; the
   * press guard, press-guard.ts, covers the instant of the press itself). Throws to cancel the press. When given, the move is awaited (bounded) instead of pipelined.
   */
  beforePress?: () => Promise<void>,
): Promise<void> {
  gate?.()
  if (beforePress) {
    await sendBounded(mouse(session, { type: 'mouseMoved', x, y }), MOVE_ACK_MS)
    await beforePress()
    gate?.('check') // Stop wins over the press
    await Promise.all([
      mouse(session, { type: 'mousePressed', x, y, button, clickCount, modifiers }),
      mouse(session, { type: 'mouseReleased', x, y, button, clickCount, modifiers }),
    ])
    return
  }
  // Pipelined: move, press, release in one round trip.
  await Promise.all([
    mouse(session, { type: 'mouseMoved', x, y }),
    mouse(session, { type: 'mousePressed', x, y, button, clickCount, modifiers }),
    mouse(session, { type: 'mouseReleased', x, y, button, clickCount, modifiers }),
  ])
}

// The event is processed immediately; only its ack can lag (~1 s on a background tab with an out-of-process iframe).
const HOVER_ACK_MS = 1
const WHEEL_ACK_MS = 30

export async function dispatchHover(
  session: ProtocolApi,
  x: number,
  y: number,
  gate?: WriteGate,
): Promise<void> {
  gate?.()
  await sendBounded(mouse(session, { type: 'mouseMoved', x, y }), HOVER_ACK_MS)
}

export async function dispatchScroll(
  session: ProtocolApi,
  x: number,
  y: number,
  deltaX: number,
  deltaY: number,
  gate?: WriteGate,
): Promise<void> {
  gate?.()
  await sendBounded(
    mouse(session, { type: 'mouseWheel', x, y, deltaX, deltaY }),
    WHEEL_ACK_MS,
  )
}

export async function dispatchDrag(
  session: ProtocolApi,
  from: { x: number; y: number },
  to: { x: number; y: number },
  gate?: WriteGate,
): Promise<void> {
  gate?.()
  // Intermediate move so HTML5/pointer drag handlers see motion before the drop; all five events pipelined.
  await Promise.all([
    mouse(session, { type: 'mouseMoved', x: from.x, y: from.y }),
    mouse(session, { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 }),
    mouse(session, {
      type: 'mouseMoved',
      x: (from.x + to.x) / 2,
      y: (from.y + to.y) / 2,
      button: 'left',
      buttons: 1,
    }),
    mouse(session, { type: 'mouseMoved', x: to.x, y: to.y, button: 'left', buttons: 1 }),
    mouse(session, { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 }),
  ])
}
