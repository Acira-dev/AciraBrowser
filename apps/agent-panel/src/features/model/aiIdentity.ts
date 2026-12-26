// SPDX-License-Identifier: AGPL-3.0-only
// Premium pass (10 Dec, founder: Acira has no AI of its own; "you can connect Claude into Acira, or connect any of your agents"): the connected AI is the
// actor in every word of the panel. One place says who that is: its short name ("Claude", "ChatGPT", a coding agent's own name) for sentences such as
// "What should {ai} do?", and its full identity (connection, model, mark, level, state) for the start and the composer's chip.
import { pickWords, splitChipName } from '@browser/features/agent-choice/menu'
import type { MenuOther } from '@browser/features/agent-choice/menu'
import { appStore, useApp } from '../../state/app'
import { useStoreShallow } from '../../state/store'
import { tr, useTr } from '../../ui/tr'
import { chosenModel, connectionTitle, nameOfModel, shortModelName } from './modelChoice'
import { markOfAgent, markOfProvider } from './ProviderMark'

export interface AiIdentity {
  /** The short name for sentences: the connection's name without its notes ("ChatGPT (Codex) (your plan)" -> "ChatGPT"); '' with no AI. */
  ai: string
  /** The connection as the person named it ("ChatGPT (your plan)"). */
  title: string
  /** The model the next message goes out with ("GPT-6.2 Sol"). */
  model: string
  mark?: ReturnType<typeof markOfProvider>
  /** The thinking level in words ("Medium"), '' when the model has none or keeps its own. */
  level: string
  state: MenuOther['state'] | 'none'
}

/** "ChatGPT (Codex) (your plan)" -> "ChatGPT"; "Claude · Sonnet 4.5" -> "Claude". */
export function shortAiName(title: string): string {
  const head = title.split(' (')[0].split(' · ')[0].trim()
  return head || title.trim()
}

/** SMOOTH-LIST row 20: the KIND of a connection ("Any OpenAI-compatible address (with headers) (API key)", "Custom (OpenAI-compatible)") is not a name a person gave it; it never speaks as the AI. */
const KIND_LABEL = /^(any )?openai-compatible\b|^any openai-compatible address|^custom \(openai-compatible\)/i
export const isKindLabel = (name: string): boolean => KIND_LABEL.test(name.trim())
/** The name for a connection that only has a kind label: the address it talks to ("127.0.0.1"), else a plain "your AI". */
export function fallbackAiName(baseUrl: string | undefined, yourAi: string): string {
  try { const h = baseUrl ? new URL(baseUrl).hostname : ''; if (h) return h } catch { /* not an address */ }
  return yourAi
}

export function useAiIdentity(chatId: string): AiIdentity {
  const tr = useTr()
  const chosen = useStoreShallow(appStore, s => chosenModel(s, chatId))
  useApp(s => s.providers) // a connection renamed or signed out in Settings re-draws the name
  if (chosen.kind === 'provider' && chosen.provider) {
    const p = chosen.provider, title = connectionTitle(p), chip = splitChipName(shortModelName(chosen.label))
    const level = chosen.effort ? pickWords((id, params) => tr(id as never, params as never), chosen.effort) : ''
    const state: AiIdentity['state'] = p.subscription && p.subscription.status === 'expired' ? 'signedout' : 'ready'
    const named = shortAiName(chip.ai ?? title)
    const kindOnly = isKindLabel(named) || isKindLabel(title)
    const own = kindOnly ? fallbackAiName(p.baseUrl, tr('pn.ai.yourAi')) : ''
    return { ai: kindOnly ? own : named, title: kindOnly ? own : title, model: nameOfModel(p, chosen.modelId ?? p.model), mark: markOfProvider(p), level, state }
  }
  if (chosen.kind === 'agent' && chosen.agent) {
    const level = chosen.effort ? pickWords((id, params) => tr(id as never, params as never), chosen.effort) : ''
    return { ai: shortAiName(chosen.agent.name), title: chosen.agent.name, model: chosen.label, mark: markOfAgent(chosen.agent.name), level, state: 'ready' }
  }
  return { ai: '', title: '', model: '', level: '', state: 'none' }
}

/** The short name of the AI a chat uses (the current chat when none is given), from the store as it is now: for words written outside React (a toast). */
export function aiNameOf(s: ReturnType<typeof appStore.get>, chatId: string = s.chatId): string {
  const chosen = chosenModel(s, chatId)
  if (chosen.kind === 'provider' && chosen.provider) { const n = shortAiName(splitChipName(shortModelName(chosen.label)).ai ?? connectionTitle(chosen.provider)); return isKindLabel(n) ? fallbackAiName(chosen.provider.baseUrl, tr('pn.ai.yourAi')) : n }
  if (chosen.kind === 'agent' && chosen.agent) return shortAiName(chosen.agent.name)
  return ''
}
/** The short name of the AI a chat uses (the current chat when none is given). */
export function useAiName(chatId?: string): string {
  const current = useApp(s => s.chatId)
  return useAiIdentity(chatId ?? current).ai
}
