// SPDX-License-Identifier: AGPL-3.0-only
// WIRE2 / WIRE3: which agent task a decision belongs to. A decision record is content-free and carries no task id; the runtime runs a task's work inside `runInTask(run.id, ...)` and the remote client
// routes the call to THAT task's connection (the server counts its decisions against that task and checks them against that task's permit).
// WIRE3: this is the ONLY way a call without a named task is routed: there is no "the only open task", no "the newest". A call that runs in no task's context fails closed (see task-lifecycle.ts `pick`).
// The context is entered at every entry of a run's work (guard-free, one line each): the run's loop (run-manager `drive`), every tool call of every worker (dispatcher `dispatch`), the step decision of a
// page event (dispatcher `stepVerdict`, which names its run), the quarantine gate (dispatcher `gateDerived`). The entry always sets ITS run, even when the caller was in another task's context (a callback
// registered during run A and fired during run B), so a stale context cannot route a decision to the wrong task.
import { AsyncLocalStorage } from 'node:async_hooks'

const store = new AsyncLocalStorage<string>()
export const runInTask = <T>(taskId: string, fn: () => T): T => store.run(taskId, fn)
export const currentTask = (): string | undefined => store.getStore()
