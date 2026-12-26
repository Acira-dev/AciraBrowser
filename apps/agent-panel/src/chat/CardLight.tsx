// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-RULES A (the card light): the switch under the three modes, "Show me the plan first", for the message being typed. It is there only where the person can choose: under Ask first a task gets its
// plan anyway (a question does not: then the switch is there), and Read only has nothing to plan. The reading and its states are src/features/agent-choice/cardLight.tsx (shared with the New Tab box); this file wires them to the panel: the chat's
// per-message flag (cardForce.ts), which the send path (useAgentChat.submit) takes with the message. A hint, never authority: the core reads the same words again and wins.
import type { Posture } from '@contracts'
import { Item, Switch } from '@browser/features/agent-ui/Parts'
import { CARD_LIGHT_TIP, useCardLight, useClearWhenEmptied } from '@browser/features/agent-choice/cardLight'
import { tr } from '../ui/tr'
import { setCardForce, useCardForce } from './cardForce'

/** The flag goes when the words that had it are gone (the message box calls this: it is always there, the switch is not). */
export function useCardForceReset(chatId: string, draft: string): void {
  const forced = useCardForce(chatId)
  useClearWhenEmptied(draft, forced, () => setCardForce(chatId, false))
}

export function CardLight({ chatId, draft, posture, currentUrl }: { chatId: string; draft: string; posture: Posture; currentUrl?: string }) {
  const forced = useCardForce(chatId)
  const light = useCardLight(draft, posture, forced, currentUrl)
  // under Ask first an empty box has nothing to choose about yet (the mode's own line already says it shows a plan); words that would get none do
  if (!light.clickable || (light.state === 'dim' && !draft.trim())) return null
  return <Item className="ap-cardlight" role="menuitemcheckbox" aria-checked={light.card} data-state={light.state} title={tr(CARD_LIGHT_TIP[light.tip])} icon="list" note={tr("pn.keys.thisMessage")} trail={<Switch on={light.card} />} onClick={() => setCardForce(chatId, !forced)}>{tr("pn.keys.planFirst")}</Item>
}
