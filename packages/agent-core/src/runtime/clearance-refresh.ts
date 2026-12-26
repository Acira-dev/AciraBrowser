// SPDX-License-Identifier: AGPL-3.0-only
// CUT5 (item 2): the task clearance of a cut build follows the task's scope. A cut build reads the clearance from the task's permit (runtime/ask-gate.ts permitClearance); the uncut
// build recomputes it whenever the person's words, the task's scope sites or the connected apps change (a site added to the plan, a card answer that widens the scope). Here the device
// asks the SERVER for the updated clearance through the existing permit method: the same task (the call runs in the run's task context, so it is one `decide` on THIS task's
// connection: guard/remote-decision-client.ts `permit` with a task record; no new task is begun or charged), validated by the bounded installer (guard/task-permit.ts taskPermitVia:
// a malformed / failed answer is the strict permit and installs nothing; never wider than the device's own reading of the words). Only the clearance part (sites, flows) is taken
// over; the card, the plan, the limits and the identity of the permit stay those of the task's start. Until the answer arrives the old (narrower) clearance applies.
import type { ConnectedApp } from '../mcp/tool-family'
import type { DecisionClient } from '../guard'
import { runInTask } from '../guard/task-context'
import { taskPermitVia } from '../guard/task-permit'
import { taskRecordOf } from '../policy/permit-record'
import type { Run } from './run'

interface RefreshState {
  /** the scope the installed clearance was asked for */
  key: string
  /** the newest request sent (an older answer that comes back later is not installed) */
  seq: number
  pending?: Promise<void>
}

const states = new WeakMap<Run, RefreshState>()

/** When the uncut clearance is read again: ask-gate clearance's own stamp (the number of the person's messages, the size of the scope, the connected apps; the flow rows are applied on the device after). */
export function scopeKeyOf(run: Run, apps: readonly ConnectedApp[]): string {
  return `${run.userMessages.length}|${run.scopeOrigins.size}|${apps.map((a) => `${a.slug}${a.readOnly ? 'r' : ''}`).join(',')}`
}

export interface RefreshDeps {
  client: DecisionClient
  etld: (url: string) => string
  apps: readonly ConnectedApp[]
  timeoutMs: number
}

/**
 * Called by the cut build's clearance read (synchronous: it never waits). The first read of a run takes the start permit as covering the scope when every scope site is in it; a later
 * change of the scope asks again. Returns the pending request (AskGate.decide awaits it: an asynchronous decision uses the newest clearance) or undefined when nothing is asked.
 */
export function refreshClearance(run: Run, deps: RefreshDeps): Promise<void> | undefined {
  if (!run.permit || run.permit.failed === true || !run.isLive()) return undefined
  const key = scopeKeyOf(run, deps.apps)
  let st = states.get(run)
  if (!st) {
    // a start permit without the task's words (a limits-only permit: no card was prepared) carries no clearance at all: asked for at once, as the uncut build reads the words at once
    const have = new Set((Array.isArray(run.permit.sites) ? run.permit.sites : []).map((e) => (Array.isArray(e) ? String(e[0]) : '')))
    const covered = Array.isArray(run.permit.sites) && [...(run.intent?.sites ?? []), ...run.scopeOrigins].every((o) => have.has(deps.etld(o)) || have.has(o))
    states.set(run, (st = { key: covered ? key : '', seq: 0 }))
  }
  if (st.key === key) return st.pending
  st.key = key
  const seq = ++st.seq
  const state = st
  const mcp = run.principal.kind === 'mcp'
  const intent = run.intent
  // SKILL2: a skill's run reads only what the person typed for it (never the skill's own text, whose sites stay in the scope but are never cleared by the person's words)
  const typed = run.typedWords
  const messages = mcp ? [] : typed ? (typed.length > 0 ? [`Read ${typed.join(' ')}`] : []) : run.userMessages
  const sites = [...new Set([...(intent?.sites ?? []), ...run.scopeOrigins])]
  const p = (async () => {
    try {
      const collected = taskRecordOf(messages[messages.length - 1] ?? '', {
        messages,
        ...(typed ? {} : { intent: { ...(intent ?? { kind: 'act', confidence: 'low', actionClasses: [] }), kind: mcp ? 'read' : intent?.kind ?? 'act', sites } as never }),
        posture: run.posture,
        etld: deps.etld,
        apps: deps.apps,
        homeProfileId: run.home.profileId,
      })
      const fresh = await runInTask(run.id, () => taskPermitVia(deps.client, { intentKind: mcp ? 'read' : (intent?.kind ?? 'act'), posture: run.posture, principal: mcp ? 'mcp' : 'agent', task: collected.record }, deps.timeoutMs))
      // the bounded installer refused it (failed / malformed / away): nothing installed, the old clearance stays; a newer request or a finished run wins
      if (fresh.failed === true || seq !== state.seq || !run.isLive() || !run.permit || run.permit.failed === true) return
      run.permit = { ...run.permit, sites: fresh.sites ?? [], flows: fresh.flows ?? [] }
    } catch {
      /* the old clearance stays */
    } finally {
      if (state.seq === seq) state.pending = undefined
    }
  })()
  state.pending = p
  return p
}

/** The pending refresh of a run (AskGate.decide awaits it before it reads the clearance). */
export function pendingClearance(run: Run): Promise<void> | undefined {
  return states.get(run)?.pending
}
