// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT: the task hooks of a cut bundle that has no guard server (no address in the build configuration, or one that was refused). The device has no decision logic, so a task never starts
// there: `begin` refuses with the typed reason `no_server` (code `guard_no_server`) before anything exists. Never "no checks".
import { GuardTaskRefused, type GuardTaskHooks } from '../task-lifecycle'

/** True when there is no pinned ROOT key (KEY1: the keys the server's permits and answers are verified with are certified by a root; the certificates arrive with its first answer) (absent, throwing or empty): a cut bundle then starts no task either. */
export function cutKeysMissing(publicKeys: (() => readonly unknown[]) | undefined): boolean {
  try { return !publicKeys || publicKeys().length === 0 } catch { return true }
}

export function noServerTasks(): GuardTaskHooks {
  return {
    async begin(): Promise<void> { throw new GuardTaskRefused('no_server') },
    async end(): Promise<void> { /* nothing started */ },
    receiptOf: () => undefined,
    cancel: () => undefined,
  }
}
