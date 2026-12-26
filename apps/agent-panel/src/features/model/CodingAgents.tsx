// SPDX-License-Identifier: AGPL-3.0-only
// Coding agents (I4; R101 UI-2: the list UI is the shared Connect component's Coding agent view, this file keeps the state hook and the words). Claude Code, Codex CLI and Gemini CLI that are already installed (and signed in with the person's own plan) can be the AI that runs
// browser tasks. Acira hosts the CLI over the Agent Client Protocol; the CLI keeps its own login (Acira never sees it) and reaches the browser only through Acira's own tools,
// under Acira's rules, approvals and Stop. Audit 99 SET-3 / MDLP-6: a coding agent is one more way to get an AI, so a ready one is a row of the AI list (with the same "Default"
// choice as every other row) and the rest are listed under "Add an AI > Coding agent" in plain words: what it needs, what Acira can and cannot do with it.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import { setCodingAgentFrom, useApp } from '../../state/app'
import { tr } from '../../ui/tr'
import { onConnectionsChanged } from './connectionsEvent'

type Status = 'ready' | 'not_installed' | 'needs_login' | 'needs_setup' | 'needs_node' | 'needs_update'

export interface CodingAgentRow {
  id: string
  name: string
  label: string
  installed: boolean
  version?: string
  /** Which copy of the program runs, and the other copies that do not (the newest is used): shown as plain information under the row. */
  path?: string
  otherCopies?: Array<{ path: string; version?: string }>
  login: 'signed_in' | 'signed_out' | 'unknown'
  plan?: string
  status: Status
  guidance: string
  installUrl: string
  loginCommand?: string
  selected: boolean
  /** `verified`: its own tools were inspected on this version; `limited`: they cannot be fully switched off, or this version was not checked. */
  isolation?: 'verified' | 'limited'
  isolationNote?: string
  /** R101 UI-13: for a `limited` agent, the same facts as `isolationNote` in three short lines (the core's ids and English). */
  isolationLines?: Array<{ sentence: string; say?: { id: string; p?: Record<string, string | number> } }>
  /** While `status` is `needs_setup`: what the one-click Set up does, in three short lines. */
  setupLines?: Array<{ sentence: string; say?: { id: string; p?: Record<string, string | number> } }>
  acknowledged?: boolean
  /** B9 / MDL-1: the models it offered the last time it opened a session. */
  models?: Array<{ id: string; name: string }>
}

export interface CodingAgentsView {
  agents: CodingAgentRow[]
  engine: string
  policy: { note: string }
  running: Array<{ runId: string; chatId: string; agent: string }>
  settingUp?: string
}

export const STATUS_TEXT: Record<Status, string> = {
  ready: tr("mm.state.ready"),
  not_installed: tr("setup.vpn.line.notInstalled"),
  needs_login: tr("pn.vault.bridgesmodel.signInNeeded"),
  needs_setup: tr('pn.model.CodingAgents.oneTimeSetup'),
  needs_node: tr("connect.agent.needsNode"),
  needs_update: tr("connect.agent.needsUpdate"),
}

/** What each program is, in the words a person uses (the core's own labels are developer words). */
const TITLE: Record<string, string> = {
  claude: tr("pn.model.CodingAgents.claudeCode"),
  codex: tr("pn.model.CodingAgents.codex"),
  gemini: tr("pn.model.CodingAgents.geminiCli"),
  opencode: 'opencode',
  hermes: tr("pn.model.CodingAgents.hermesAgent"),
}
export const agentTitle = (a: { id: string; name: string }): string => TITLE[a.id] ?? a.name
/** The name of an agent by its id alone (the chat's "needs your OK" card knows only the id). */
export const agentNameOf = (id: string): string => TITLE[id] ?? id

/** The one line under the name: what it needs, or what it is. A limited agent's isolation is the badge beside its name, not part of this line (R101 UI-13). */
export function agentWords(a: CodingAgentRow): string {
  if (a.status !== 'ready') return STATUS_TEXT[a.status]
  return tr("pn.model.CodingAgents.readyUsesYourOwnLogin")
}

function messageOf(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/^[a-z_]+:\s*/i, '').slice(0, 240) || tr("connect.err.generic")
}

export interface CodingAgentsApi {
  view: CodingAgentsView | undefined
  busy: string | undefined
  problem: string | undefined
  check(): Promise<void>
  choose(id: string, acknowledge?: boolean): Promise<void>
  setup(id: string): Promise<void>
}

/** The coding agents' state and actions, loaded once. The AI list and the "Add an AI" way read the same instance. */
export function useCodingAgents(): CodingAgentsApi {
  const [view, setView] = useState<CodingAgentsView | undefined>()
  const [busy, setBusy] = useState<string | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const mounted = useRef(true)

  const load = useCallback(async (refresh: boolean) => {
    try {
      const v = await ipc().invoke<CodingAgentsView>('acp.status', refresh ? { refresh: true } : {})
      if (v && Array.isArray(v.agents)) setCodingAgentFrom(v) // the composer / onboarding / New Tab follow what this screen shows (ACP-1)
      if (mounted.current && v && Array.isArray(v.agents)) setView(v)
    } catch (e) {
      if (mounted.current) setProblem(messageOf(e))
    }
  }, [])

  // R101 final (ACP-1): the engine also changes outside this hook's own calls: the Connect way's "Use", first-run setup, another view of the profile (connection-changes.cjs). The list read at
  // mount then still said "not chosen" and the Model page showed no row for the AI that was already running the tasks, under "Connect your AI to start". The shared store knows the engine
  // (setCodingAgentFrom), so a change of it reads the status again (the cheap read, no CLI scan).
  const engineNow = useApp(s => s.codingAgent?.id ?? '')
  useEffect(() => {
    mounted.current = true
    void load(false)
    return () => { mounted.current = false }
  }, [load, engineNow])
  useEffect(() => onConnectionsChanged(() => void load(false)), [load])

  const check = useCallback(async () => {
    setBusy('check'); setProblem(undefined)
    await load(true)
    if (mounted.current) setBusy(undefined)
  }, [load])

  const choose = useCallback(async (id: string, acknowledge = false) => {
    setProblem(undefined)
    try {
      const v = await ipc().invoke<CodingAgentsView>('acp.select', { id, ...(acknowledge ? { acknowledge: true } : {}) })
      if (v?.agents) setCodingAgentFrom(v)
      if (mounted.current && v?.agents) setView(v)
    } catch (e) {
      // the core wants the person's OK for a limited agent: say that in two words of ours, never the engine's long sentence (the confirm sheet is where it is given)
      if (mounted.current) setProblem(/(^|\W)needs_ack\b/.test(e instanceof Error ? e.message : String(e)) ? tr('acp.ack.title', { name: agentNameOf(id) }) : messageOf(e))
    }
  }, [])

  const setup = useCallback(async (id: string) => {
    setBusy(id); setProblem(undefined)
    try {
      const r = await ipc().invoke<{ ok: boolean; message?: string; status?: CodingAgentsView }>('acp.setup', { id })
      if (r?.status?.agents) setCodingAgentFrom(r.status)
      if (mounted.current) {
        if (r?.status?.agents) setView(r.status)
        if (r && r.ok === false) setProblem(r.message ?? tr("pn.model.CodingAgents.theConnectorCouldNotBe"))
      }
    } catch (e) {
      if (mounted.current) setProblem(messageOf(e))
    } finally {
      if (mounted.current) setBusy(undefined)
    }
  }, [])

  return { view, busy, problem, check, choose, setup }
}
