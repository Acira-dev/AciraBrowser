// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 3a: ONE action that stops everything the agent is doing and keeps it stopped until a person resumes. It is the existing Stop everywhere (every run, every helper, every
// pending question) plus what Stop alone does not do: the coding agents Acira hosts are killed, outside apps (MCP clients) lose their sessions, and from then on nothing starts: not a new
// message, not a schedule firing, not an outside app's task. The paused state is written down, so a restart does not undo it. Only a person resumes (the panel, the tray, Settings): the
// phone page can pause but not resume, and the organisation's policy (agent allowed = false) pauses it for good until that policy changes.
//
// Entry points (all the same call): the tray, a keyboard shortcut that works even while a page has focus, the agent's own menu, the phone page, a managed policy turning the agent off.

export type KillSource = 'tray' | 'shortcut' | 'panel' | 'menu' | 'phone' | 'managed' | 'settings' | 'api'
export interface KillState { paused: boolean; at?: number; source?: KillSource }
export interface KillReport { runsStopped: number; hostedStopped: number; externalDisconnected: number; alreadyPaused: boolean }

export interface KillSwitchDeps {
  now: () => number
  /** The paused state, kept across restarts (the settings table). */
  load?: () => KillState | undefined
  save?: (s: KillState) => void
  /** Stop everything of the agent's own: every run (lead, helpers, questions). Returns how many runs were running. */
  stopRuns: (reason: string) => number
  /** The coding agents Acira hosts: kill their processes now. Returns how many. */
  stopHosted?: () => number
  /** Outside apps connected through MCP: end their sessions and leases. Returns how many. */
  stopExternal?: () => number
  /** True when a managed policy forbids the agent: a person cannot resume past it. */
  managedForbids?: () => boolean
  log?: (message: string) => void
}

export interface KillSwitch {
  isPaused(): boolean
  state(): KillState
  /** Stops everything and pauses. Safe to call again (it stops whatever started since). */
  pause(source: KillSource): KillReport
  /** A person resumes. Refused (false) while an organisation's policy forbids the agent, or when it was not paused. */
  resume(source: Extract<KillSource, 'panel' | 'tray' | 'menu' | 'settings'>): boolean
  onChange(listener: (s: KillState) => void): () => void
}

const MAY_RESUME: ReadonlySet<string> = new Set(['panel', 'tray', 'menu', 'settings'])

export function createKillSwitch(deps: KillSwitchDeps): KillSwitch {
  const log = (m: string): void => { try { deps.log?.(m) } catch { /* a logger must not matter */ } }
  let state: KillState = (() => { try { const s = deps.load?.(); return s && s.paused ? { paused: true, ...(s.at !== undefined ? { at: s.at } : {}), ...(s.source ? { source: s.source } : {}) } : { paused: false } } catch { return { paused: false } } })()
  const listeners = new Set<(s: KillState) => void>()
  const set = (next: KillState): void => {
    state = next
    try { deps.save?.(next) } catch (e) { log(`kill switch: the paused state could not be saved (${e instanceof Error ? e.name : 'error'})`) }
    for (const l of [...listeners]) try { l(next) } catch { /* a listener never blocks the switch */ }
  }
  const attempt = (fn: (() => number) | undefined, what: string): number => { try { return fn?.() ?? 0 } catch (e) { log(`kill switch: ${what} failed (${e instanceof Error ? e.name : 'error'}); the rest still ran`); return 0 } }
  return {
    isPaused: () => state.paused || deps.managedForbids?.() === true,
    state: () => (state.paused || !deps.managedForbids?.() ? state : { paused: true, at: state.at ?? deps.now(), source: 'managed' }),
    pause(source) {
      const already = state.paused
      // paused FIRST: from this line nothing new starts, even something racing the stops below
      // an organisation's policy is not written down as a pause (isPaused() already follows the policy live): when the policy allows the agent again, nothing stays stuck
      if (!already && source !== 'managed') set({ paused: true, at: deps.now(), source })
      const runsStopped = attempt(() => deps.stopRuns(`kill:${source}`), 'stopping the runs')
      const hostedStopped = attempt(deps.stopHosted, 'stopping the coding agents')
      const externalDisconnected = attempt(deps.stopExternal, 'disconnecting outside apps')
      log(`kill switch (${source}): ${runsStopped} runs, ${hostedStopped} coding agents, ${externalDisconnected} outside apps stopped`)
      return { runsStopped, hostedStopped, externalDisconnected, alreadyPaused: already }
    },
    resume(source) {
      if (!MAY_RESUME.has(source) || !state.paused || deps.managedForbids?.() === true) return false // only a person at this computer resumes
      set({ paused: false })
      log(`kill switch: resumed from ${source}`)
      return true
    },
    onChange(l) { listeners.add(l); return () => listeners.delete(l) },
  }
}
