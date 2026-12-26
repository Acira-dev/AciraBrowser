// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2: what ConnectAI hands every view (data it loaded once, navigation, the host's callbacks). Internal to the component.
import { createContext, useContext, type ReactNode } from 'react'
import type { ConnectApi, ConnectOutcome, ConnectView, FoundItem, FoundReport, ProviderEntry } from './types'

export interface ConnectCtx {
  api: ConnectApi
  cols: 1 | 2
  brand: (size: number) => ReactNode
  /** The one scan (undefined: not scanned, no scan in this host, or nothing answered). */
  report: FoundReport | undefined
  scanning: boolean
  rescan: () => Promise<void>
  /** Undefined while loading. */
  providers: ProviderEntry[] | undefined
  found: FoundItem[]
  push: (view: ConnectView) => void
  pop: () => void
  /** Back to the root view (the ways, or the entry when the component started there). */
  home: () => void
  connected: (outcome: Extract<ConnectOutcome, { ok: true }>) => void
  done: () => void
  /** Whether this place comes back to the open sign-in after the opened tab took the front: from its start (a second try too) until it was refused and the reason is on screen. */
  keep: (on: boolean) => void
}

export const Ctx = createContext<ConnectCtx | null>(null)

export function useConnect(): ConnectCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('ConnectAI view rendered outside ConnectAI')
  return c
}

/** What "Ready to use" lists: coding agents Acira can run that are signed in (or whose login is unknown), local servers that answered with a model, keys in the environment Acira may use. */
export function foundItems(report: FoundReport | undefined): FoundItem[] {
  const items: FoundItem[] = []
  for (const a of report?.agents ?? []) if (a.supported && a.login !== 'signed_out' && !a.added) items.push({ type: 'agent', agent: a })
  for (const s of report?.servers ?? []) if (s.status === 'running' && !s.added && s.models.length > 0) items.push({ type: 'server', server: s })
  for (const k of report?.keys ?? []) if (k.usable && !k.added) items.push({ type: 'key', key: k })
  return items
}

/** Coding agents by the names people use (the scan names the program: "Codex CLI", "Hermes Agent"). */
const AGENT_NAMES: Record<string, string> = { codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini CLI' }

/** A coding agent as people name it ("Codex"), from its id; the program's own name ("Codex CLI") when the id is not one of those. */
export const agentDisplayName = (id: string, name: string): string => AGENT_NAMES[id] ?? name

export function foundName(item: FoundItem): string {
  return item.type === 'agent' ? agentDisplayName(item.agent.id, item.agent.name) : item.type === 'server' ? item.server.name : item.key.name
}

export function foundKey(item: FoundItem): string {
  return item.type === 'agent' ? `agent:${item.agent.id}` : item.type === 'server' ? `server:${item.server.id}` : `key:${item.key.id}`
}
