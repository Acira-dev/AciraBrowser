// SPDX-License-Identifier: AGPL-3.0-only
// LIMUI1: the AI in use as the limits ring and the account menu need it: its usage key, the name the person knows it by, and (when it reports one) the sentence for its most constrained window.
import { useT } from '@browser/i18n'
import { constraint, staleText, useUsageReport, usageKeyOf, windowSentence } from '@browser/features/usage/usage'
import { appStore, useApp } from '../../state/app'
import { useStoreShallow } from '../../state/store'
import { chosenModel } from './modelChoice'
import { useAiIdentity } from './aiIdentity'

/** The connection key of the AI the chat uses (`p:<provider id>` / `a:<agent id>`, as the model menu names it), or undefined with no AI. */
export function useCurrentAiKey(chatId: string): string | undefined {
  const chosen = useStoreShallow(appStore, s => chosenModel(s, chatId))
  const codingAgent = useApp(s => s.codingAgent)
  if (chosen.kind === 'provider' && chosen.provider) return `p:${chosen.provider.id}`
  if (chosen.kind === 'agent' && codingAgent) return `a:${codingAgent.id}`
  return undefined
}

/** The current chat's AI: its name, and the sentence for its tightest limit ("5-hour limit: 62% used · resets 2:40 PM") when it reports one: `text` is '' otherwise (never a number we do not have). */
export function useCurrentAiLimit(): { name: string; text: string } {
  const t = useT()
  const chatId = useApp(s => s.chatId)
  const me = useAiIdentity(chatId)
  const key = useCurrentAiKey(chatId)
  const view = useUsageReport(usageKeyOf(key))?.view
  const w = constraint(view)
  const name = me.ai || me.title
  const text = view && w ? [windowSentence(t as never, w), staleText(t as never, view)].filter(Boolean).join(' · ') : ''
  return { name, text }
}
