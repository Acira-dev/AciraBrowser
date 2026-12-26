// SPDX-License-Identifier: AGPL-3.0-only
// PERF1 item 2 (RULED 10 Dec 2026 by the team): WHERE the device may reuse a verified, server-marked answer for an identical record (guard/remote-decision-client.ts). Only inside this scope: the
// page sentinel's decisions about the requests a page sends (runtime/trial-shell.ts resolveSentinel: the observed-egress judgement, the click-effect answer, the held-request decision; and the question
// model's answer for a held request, runtime/run-manager.ts askDecide). That is where one page sends the same content-free record dozens of times in one action (E2E2: 35 `request` calls with one
// body). Everything else (the agent's steps, the permit, the cases of a step, the learned answers) always asks the server, as before. The scope is carried by the async context, so a call keeps it
// across awaits; it cannot be set by a record or an answer.
import { AsyncLocalStorage } from 'node:async_hooks'

const scope = new AsyncLocalStorage<true>()

/** Run `fn` with reuse of marked answers allowed (the sentinel's page-request decisions). */
export function inReuseScope<T>(fn: () => T): T {
  return scope.run(true, fn)
}

/** True inside `inReuseScope`. */
export const reuseAllowed = (): boolean => scope.getStore() === true
