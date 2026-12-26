// SPDX-License-Identifier: AGPL-3.0-only
// Local adapter for RuntimePort, used by tests and by G's own demos until R's runtime is wired
// (`runtime-adapter.ts` is the real mapping). It does NOT execute tools: `dispatch` is whatever the caller passes
// (R's dispatcher at integration, a fake in tests). The default dispatch fails closed, so an unwired build can
// never reach a tool without the gate.

import { randomUUID } from 'node:crypto'
import type { RunEvent, Store, ToolResult } from '../contracts'
import type { NewRunEvent, RunHandle, RuntimePort, StartExternalRunInput, StartRunInput } from './ports'

export interface LocalDispatchCall {
  tool: string
  args: unknown
  runId: string
  workerId: string
  signal: AbortSignal
}

export interface LocalRuntimeOptions {
  store?: Store
  dispatch?: (call: LocalDispatchCall) => Promise<ToolResult>
  now?: () => number
  /** Emulates an R without `updateLease`: the gateway then replaces the run after the grant. */
  withoutUpdateLease?: boolean
  onStartRun?: (input: StartRunInput) => { runId: string; chatId: string } | Promise<{ runId: string; chatId: string }>
}

export interface LocalRuntime extends RuntimePort {
  events: RunEvent[]
  runs: Map<string, { handle: RunHandle; controller: AbortController; input: StartExternalRunInput; ended?: string }>
  /** Simulates Stop for a run (panel, phone, hotkey). */
  stop(runId: string): void
  /** Test hook: publish an event as if R emitted it (approval.requested etc.). */
  publish(e: NewRunEvent): RunEvent
}

export function createLocalRuntime(opts: LocalRuntimeOptions = {}): LocalRuntime {
  const now = opts.now ?? (() => Date.now())
  const handlers = new Set<(e: RunEvent) => void>()
  const seqs = new Map<string, number>()
  const events: RunEvent[] = []
  const runs: LocalRuntime['runs'] = new Map()
  const chats = new Map<string, string>()

  const publish = (e: NewRunEvent): RunEvent => {
    const seq = e.runId ? (seqs.get(e.runId) ?? 0) + 1 : 0
    if (e.runId) seqs.set(e.runId, seq)
    const full = { ...e, seq, at: now() } as RunEvent
    events.push(full)
    if (e.runId) {
      try {
        opts.store?.appendEvent(full)
      } catch {
        /* best effort in the adapter */
      }
    }
    for (const h of [...handlers]) h(full)
    return full
  }

  const failClosed = async (): Promise<ToolResult> => ({
    ok: false,
    delivery: 'not_sent',
    code: 'internal',
    message: 'The dispatcher is not wired in this build.',
    retryable: false,
  })

  return {
    events,
    runs,
    publish,
    emit: (e) => void publish(e),
    chatIdOf: (runId) => chats.get(runId),
    onEvent(h) {
      handlers.add(h)
      return () => handlers.delete(h)
    },
    async startExternalRun(input) {
      const controller = new AbortController()
      const runId = `run_${randomUUID()}`
      const chatId = `chat_${randomUUID()}`
      const handle: RunHandle = {
        runId,
        chatId,
        signal: controller.signal,
        dispatch: (c) => (opts.dispatch ?? failClosed)({ tool: c.tool, args: c.args, runId, workerId: 'root', signal: c.signal ?? controller.signal }),
        ...(opts.withoutUpdateLease
          ? {}
          : {
              async updateLease(lease: { origins: string[]; allowActions: boolean }) {
                const r = runs.get(runId)
                if (r) r.input = { ...r.input, origins: lease.origins, allowActions: lease.allowActions }
              },
            }),
        async end() {
          const r = runs.get(runId)
          if (r && !r.ended) {
            r.ended = 'ended'
            publish({ type: 'external.session', runId, chatId, pairingId: input.pairingId, client: input.client, state: 'ended' })
          }
        },
      }
      runs.set(runId, { handle, controller, input })
      chats.set(runId, chatId)
      publish({ type: 'external.session', runId, chatId, pairingId: input.pairingId, client: input.client, state: 'started' })
      return handle
    },
    async startRun(input) {
      const r = opts.onStartRun ? await opts.onStartRun(input) : { runId: `run_${randomUUID()}`, chatId: `chat_${randomUUID()}` }
      chats.set(r.runId, r.chatId)
      return r
    },
    stop(runId) {
      const r = runs.get(runId)
      if (!r) return
      r.controller.abort()
    },
  }
}
