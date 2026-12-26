// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/screenshot-queue.ts, AGPL-3.0-or-later; modified for Acira.
import type { ProtocolApi } from './protocol'

const screenshotCaptureQueues = new WeakMap<ProtocolApi, Promise<void>>()

/** Serializes captures because annotation overlay DOM is page-global while screenshots are in flight. */
export async function runExclusiveScreenshotCapture<T>(
  pageSession: ProtocolApi,
  task: () => Promise<T>,
): Promise<T> {
  const previous = screenshotCaptureQueues.get(pageSession) ?? Promise.resolve()
  let releaseCurrent = () => {}
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve
  })
  const tail = previous.catch(() => {}).then(() => current)
  screenshotCaptureQueues.set(pageSession, tail)

  await previous.catch(() => {})
  try {
    return await task()
  } finally {
    releaseCurrent()
    if (screenshotCaptureQueues.get(pageSession) === tail) {
      screenshotCaptureQueues.delete(pageSession)
    }
  }
}
