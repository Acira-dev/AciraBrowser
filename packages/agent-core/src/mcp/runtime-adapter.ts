// SPDX-License-Identifier: AGPL-3.0-only
// Maps R's real `AgentRuntime` (src/runtime) onto G's `RuntimePort`.
//
// Wiring (lead / F): create one `EventHub`, and make the runtime's emit sink fan out to it:
//   const hub = new EventHub()
//   createAgentRuntime({ ..., emit: (e) => { panelSend(e); hub.publish(e) } })
//   const port = createRuntimePort({ runtime, hub, pushToPanel: panelSend, ... })
// G reads approval.requested/resolved and run.state from the hub; it never touches the dispatcher directly:
// external calls go through the run handle's `dispatch` (R's gate).

import { randomUUID } from 'node:crypto'
import type { Posture, Rule, RunEvent } from '../contracts'
import type { AgentRuntime } from '../runtime/types'
import { TERMINAL_RUN_STATES, type NewRunEvent, type RuntimePort } from './ports'

export class EventHub {
  private readonly handlers = new Set<(e: RunEvent) => void>()

  subscribe(handler: (e: RunEvent) => void): () => void {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  publish(e: RunEvent): void {
    for (const h of [...this.handlers]) {
      try {
        h(e)
      } catch {
        /* a subscriber must not break event delivery */
      }
    }
  }
}

export interface RuntimePortDeps {
  runtime: Pick<AgentRuntime, 'startRun' | 'startExternalRun' | 'listRuns'> & Partial<Pick<AgentRuntime, 'runContext' | 'stop' | 'contentLabelsOf'>>
  hub: EventHub
  /** Same sink as the runtime's own emit (panel IPC). Used for run-less events (lease cards, missed schedules). */
  pushToPanel: (e: RunEvent) => void
  /**
   * R's ledger stamping for run-scoped events (seq/at, persisted, pushed). REQUEST to R: expose it on AgentRuntime as
   * `emitRunEvent(runId, payload)`. Until then run-scoped events from G are pushed unpersisted with a high seq.
   */
  emitRunEvent?: (runId: string, payload: unknown) => void
  appliedRules?: (runId: string) => Rule[] | undefined
  runSummary?: (runId: string) => { prompt: string; startUrl?: string; posture?: Posture } | undefined
  now?: () => number
}

export function createRuntimePort(deps: RuntimePortDeps): RuntimePort {
  const now = deps.now ?? Date.now
  let fallbackSeq = 1_000_000

  return {
    async startExternalRun(input) {
      // R101 W-ACP: the person's own coding agent is a run of Acira's own kind (principal `agent`, the chat's posture, the engine's task card); an outside app stays `mcp` under its lease
      const own = input.own && input.hosted?.chatId ? input.own : undefined
      const h = await deps.runtime.startExternalRun({
        principal: own ? { kind: 'agent', chatId: input.hosted!.chatId!, via: own.via } : { kind: 'mcp', pairingId: input.pairingId, client: input.client },
        title: input.title,
        ...(input.profileId ? { profileId: input.profileId } : {}),
        origins: input.origins,
        allowActions: own ? own.posture !== 'read_only' : input.allowActions,
        ...(own ? { posture: own.posture, own: true as const } : input.posture ? { posture: input.posture } : {}),
        ...(input.hosted ? { hosted: input.hosted } : {}),
      })
      const ac = new AbortController()
      const off = deps.hub.subscribe((e) => {
        if (e.runId === h.runId && e.type === 'run.state' && TERMINAL_RUN_STATES.has(e.state)) ac.abort()
      })
      return {
        runId: h.runId,
        chatId: h.chatId,
        signal: ac.signal,
        dispatch: (call) => h.dispatch(call),
        // I4: a hosted coding-agent run keeps ONE run (and one chat) across the lease grant, so it needs the in-place scoping; ordinary external runs are unchanged
        updateLease: (lease: { origins: string[]; allowActions: boolean }) => h.updateLease(lease), // MCP2: the run that carried the lease question BECOMES the session's run (one guard task per grant)
        ...(own && h.prepare ? { prepare: () => h.prepare!() } : {}),
        ...(own && h.describeModel ? { describeModel: (n: string) => h.describeModel!(n) } : {}),
        ...(h.stream ? { stream: h.stream } : {}),
        async end(reason) {
          off()
          try {
            await h.end(reason)
          } finally {
            ac.abort()
          }
        },
      }
    },

    async startRun(input) {
      // 14.12 clarity: a schedule's run may name the schedule's own chat (the scheduler checked it exists, is this profile's and is free)
      const chatId = input.principal?.kind === 'agent' ? input.principal.chatId : input.principal?.kind === 'schedule' && input.chatId ? input.chatId : `chat_${randomUUID()}`
      return deps.runtime.startRun({
        principal: input.principal ?? { kind: 'agent', chatId },
        prompt: input.prompt,
        chatId,
        ...(input.title ? { title: input.title } : {}),
        posture: input.posture,
        ...(input.profileId ? { profileId: input.profileId } : {}),
        ...(input.seedRules?.length ? { seedRules: input.seedRules } : {}),
        ...(input.startUrl ? { startUrl: input.startUrl } : {}),
        ...(input.typedWords ? { typedWords: input.typedWords } : {}), // SKILL2
        ...(input.typed === true ? { typed: true } : {}), // agent review 2 (U1, U2)
        ...(input.attendedSchedule && input.principal?.kind === 'agent' ? { attendedSchedule: input.attendedSchedule } : {}), // RULED 25 Dec 2026 (R1)
        ...(input.fromSkill === true ? { fromSkill: true as const } : {}), // B15 (CC-1): a skill's run is never the chat's own choice
      })
    },

    async startDelegatedRun(input) {
      const chatId = `chat_${randomUUID()}`
      return deps.runtime.startRun({
        principal: { kind: 'mcp', pairingId: input.pairingId, client: input.client },
        prompt: input.prompt,
        chatId,
        title: input.title,
        posture: input.allowActions ? 'ask_first' : 'read_only',
        ...(input.profileId ? { profileId: input.profileId } : {}),
        ...(input.startUrl ? { startUrl: input.startUrl } : {}),
        lease: { origins: input.origins, allowActions: input.allowActions },
      })
    },

    stopRun(runId) {
      deps.runtime.stop?.(runId, 'mcp')
    },

    emit(event: NewRunEvent) {
      if (event.runId && deps.emitRunEvent) {
        const { runId: _r, chatId: _c, ...payload } = event as Record<string, unknown>
        deps.emitRunEvent(event.runId, payload)
        return
      }
      const full = { ...event, seq: event.runId ? ++fallbackSeq : 0, at: now() } as RunEvent
      try {
        deps.pushToPanel(full)
      } finally {
        deps.hub.publish(full)
      }
    },

    onEvent: (h) => deps.hub.subscribe(h),
    chatIdOf: (runId) => deps.runtime.listRuns().find((r) => r.runId === runId)?.chatId,
    chatBusy: (chatId) => deps.runtime.listRuns().some((r) => r.chatId === chatId && !['done', 'error', 'stopped', 'interrupted'].includes(r.state)),
    isSuspicious: (runId) => deps.runtime.runContext?.(runId)?.suspicious === true,
    contentLabels: (runId, workerId) => deps.runtime.contentLabelsOf?.(runId, workerId) ?? [],
    appliedCard: deps.appliedRules ? (runId) => {
      const rules = deps.appliedRules!(runId)
      return rules ? { rules } : undefined
    } : undefined,
    runSummary: deps.runSummary,
  }
}
