// SPDX-License-Identifier: AGPL-3.0-only
// WIRE1: puts the pieces together for the composition (compose.ts): the decision client the runtime holds, the task lifecycle the run manager calls, and nothing at all when the guard is off.
// `createGuardWiring` returns null without a configured endpoint (nothing is constructed, nothing can be sent) and for `guard.mode` off.
import { createShadowLog, SHADOW_FILE } from './shadow-log'
import type { ShadowLog } from './shadow-log'
import { createModeDecisionClient } from './mode-decision-client'
import { LocalDecisionClient } from './local-decision-client'
import { RemoteDecisionClient } from './remote-decision-client'
import { createTaskLifecycle } from './task-lifecycle'
import { refreshSyncLimits, refreshSyncTables, setSyncAway } from './sync-tables'
import type { GuardMode, TaskLifecycleDeps } from './task-lifecycle'
import type { GuardNet } from './net'
import type { PublicKeyInfo } from './net/signed'
import type { DecisionClient } from './decision-client'
import { join } from 'node:path'
import { runInTask } from './task-context'
import { type AwayWiringEnv, createAwayRoute } from './away-wiring' // AWAY1
import type { AwayTable } from './away-table' // GUARD U9
import { AWAY_TABLE_DEV } from './away-table-data' // GUARD U9: the development build's built-in table (null in a cut build)
import { setAwayRulesSource } from './away-rules' // GUARD U9
import { unlessAbandoned } from './abandoned-call' // FIX12 (item 3)

export interface GuardWiringOptions {
  /** The connection layer (createGuardNet). Without an endpoint it is off and this returns null. */
  net: GuardNet
  /** `guard.mode`, read per call (the person may change it): off | shadow | enforce. */
  mode: () => GuardMode
  /** The profile's agent folder: `guard-shadow.jsonl` is written there. Absent = counted only. */
  agentDir?: string | null
}

export type GuardWiringEnv = Pick<TaskLifecycleDeps, 'account' | 'deviceLink' | 'emit' | 'runExists' | 'stopRun' | 'onSecondStep' | 'statsOff' | 'platform' | 'appVersion' | 'now' | 'monotonic' | 'log' | 'noticeRetry' | 'probeMs' | 'reconnectSchedule' | 'expiryCheckMs' | 'stepsOf' | 'orphanBudgetMs' | 'launchPassMs' | 'registerRetryMs' | 'awayShowMs'>

export function createGuardWiring(o: GuardWiringOptions, env: GuardWiringEnv & AwayWiringEnv & { reuseScopeOf?: (taskId: string | undefined) => string | undefined }) {
  if (!o.net.enabled) return null
  // KEY1: the keys a signature is checked against are the CERTIFIED keys of the net's chain (net/key-chain.ts), never a list handed in: the pinned roots certify, the server's chain arrives on its answers
  const keysOf = (): readonly PublicKeyInfo[] => o.net.keyChain.publicKeys()
  // AWAY1: the strict decisions while the server cannot be reached (enforce mode only). FIX7 (R4-04): a task out of away decisions is stopped by the lifecycle (declared next; only called later, by a decision)
  // GUARD U9: the away rules read ONLY the table of the signed-in account's grant (null = no valid grant: every changing step is refused); the development build falls back on its built-in table (a cut build and the export have none)
  const awayTable = (): AwayTable | null => lifecycle.awayTable() ?? AWAY_TABLE_DEV
  const away = createAwayRoute(o.net.link, { ...env, ...(env.awayOffer ? { offer: env.awayOffer } : {}), ceilingReached: (runId) => lifecycle.noteAwayCeiling(runId), table: awayTable, reopenFor: (taskId) => { try { lifecycle.connectionFor(taskId)?.reopen() } catch { /* only an attempt */ } } })
  setAwayRulesSource({ table: awayTable, away: () => o.net.link.state() === 'away' }) // the cut build's synchronous judges (guard/cut/step-decide.cut.ts) read the same table
  const lifecycle =createTaskLifecycle({ net: o.net, mode: o.mode, ...env, emit: away.emit }) // AWAY1: the status lines through the per-run filter
  const shadow: ShadowLog = createShadowLog({ file: o.agentDir ? join(o.agentDir, SHADOW_FILE) : null, ...(env.now ? { now: env.now } : {}) })
  const local = new LocalDecisionClient()
  const remote = new RemoteDecisionClient({
    connectionFor: (taskId) => lifecycle.connectionFor(taskId),
    link: o.net.link,
    fallback: local,
    onFailure: unlessAbandoned((taskId, reason) => lifecycle.noteFailure(taskId, reason)), // FIX12 (item 3): the late result of a call the away rules already decided changes nothing
    onAnswered: unlessAbandoned((taskId) => lifecycle.noteAnswered(taskId)), // WIRE5 (R3-04); FIX12 (item 3)
    appCall: (call, body) => lifecycle.appCall(call, body),
    // PERF1 item 2: every task connection checks its answers against these keys (task-lifecycle openTask), so a reuse mark rides only in a verified answer; the run's site set / clearance drops it
    answersSigned: () => keysOf().length > 0, // KEY1: the keys are the certified keys of the chain
    ...(env.reuseScopeOf ? { reuseScopeOf: env.reuseScopeOf } : {}),
    publicKeys: keysOf,
    permitOf: (taskId) => lifecycle.permitOf(taskId),
  })
  const decisions: DecisionClient = createModeDecisionClient({ mode: o.mode, local, remote, shadow, away: away.route })
  // PERF1 (RULED 10 Dec 2026 by the team): while the server is away the synchronous readers take the built-in (in a cut build the strict) tables, whatever verified table is installed
  setSyncAway(decisions, () => o.net.link.state() === 'away')
  // WIRE2: in enforce mode the server's tables and the limit numbers of the permit are asked for once a task holds its permit, and they are installed ONLY through the call-site wrappers (`tablesVia` /
  // `permitVia`, inside refreshSyncTables / refreshSyncLimits): a failed or invalid answer keeps what is held. Nothing here writes the synchronous tables.
  const tasks = {
    ...lifecycle,
    awayOf: away.awayOf, // AWAY1: what a run decided in away mode (typed counts), for the receipt
    async begin(i: Parameters<typeof lifecycle.begin>[0]): Promise<void> {
      await lifecycle.begin(i)
      if (o.mode() === 'enforce' && lifecycle.connectionFor(i.runId)) {
        // WIRE3: the limit numbers are the permit of THIS task (no guess of which one): the refresh runs in the task's own context
        runInTask(i.runId, () => { void refreshSyncLimits(decisions, undefined, undefined, decisions).catch(() => undefined) }) // FIX5 (item 4, 1e): into this wiring's own client state
        void refreshSyncTables(decisions, undefined, decisions).catch(() => undefined)
      }
    },
  }
  return { decisions, tasks, shadow, remote, dispose: () => lifecycle.dispose() }
}
export type GuardWiring = NonNullable<ReturnType<typeof createGuardWiring>>
