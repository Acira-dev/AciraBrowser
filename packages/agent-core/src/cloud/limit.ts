// SPDX-License-Identifier: AGPL-3.0-only
// PAY9: a call to Acira Cloud that is never answered ends by itself. Without this a server that went away left "Check again" without an answer for 45 seconds, and every later call waited behind it.
import { CloudError } from './errors'

/** An account call (plan, checkout, billing page, terms, sign-in). */
export const CALL_LIMIT_MS = 8_000
/** Deleting the account and the export: the server works with Stripe and with every table before it answers. Also the renewal of the sign-in: an answer that is lost after the server spent the old token would sign the person out, so
 *  it is waited for longer, in the background, while the call that needed it already ended at its own limit. */
export const LONG_CALL_LIMIT_MS = 30_000

/** Runs `work` for at most `ms`: then its signal is aborted and the call fails as "network", also when the network layer ignores the abort. */
export async function withLimit<T>(ms: number, work: (signal: AbortSignal) => Promise<T>, late: () => CloudError = () => new CloudError('network')): Promise<T> {
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let over = false
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => { over = true; reject(late()); stop.abort() }, ms) })
  try {
    return await Promise.race([work(stop.signal), limit])
  } catch (e) {
    throw over ? late() : e
  } finally {
    clearTimeout(timer)
  }
}
