// SPDX-License-Identifier: AGPL-3.0-only
// Stream G: Memory. Shapes of `memory.*` answers (packages/agent-core/src/memory/service.ts).
export interface MemoryItem {
  id: string
  text: string
  source: 'user' | 'agent'
  /** The text came from a web page (flagged by the content guard): saved only if the user insisted. */
  tainted: boolean
  createdAt: number
  pinned?: boolean
}

export interface MemoryProposal {
  id: string
  text: string
  tainted: boolean
  chatId: string
}

/** "Tidy memories": a proposal the person approves line by line (packages/agent-core/src/memory/tidy.ts). */
export type TidyAction =
  | { id: string; kind: 'merge'; from: Array<{ id: string; text: string }>; text: string; reason: string; tainted: boolean }
  | { id: string; kind: 'remove'; target: { id: string; text: string }; supersededBy: { id: string; text: string }; reason: string }

export interface TidyProposal {
  id: string
  actions: TidyAction[]
  modelUsed: boolean
  note?: string
}

export interface MemoryAnswer {
  memories: MemoryItem[]
  proposals: MemoryProposal[]
  disabledChats: string[]
  /** The nudge: many notes, or a while since the last tidy. Never starts anything. */
  tidySuggested?: boolean
  /** An open proposal (a reopened panel shows it again). */
  tidy?: TidyProposal
}

export function normalizeMemory(raw: unknown): MemoryAnswer {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const a = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
  const t = r.tidy && typeof r.tidy === 'object' ? (r.tidy as TidyProposal) : undefined
  return { memories: a<MemoryItem>(r.memories), proposals: a<MemoryProposal>(r.proposals), disabledChats: a<string>(r.disabledChats), tidySuggested: r.tidySuggested === true, ...(t && Array.isArray(t.actions) ? { tidy: t } : {}) }
}

export const MAX_LEN = 400
