// SPDX-License-Identifier: AGPL-3.0-only
// FLOW2: when the Agent button (or a reopened panel) brings a chat forward only because its task waits for the person, the chat SAYS so and offers "New chat" in plain sight; what is
// typed goes to the chat that is shown. The note goes away when another chat is shown or the task no longer waits.
import { newChat } from '../state/app'
import { createStore, useStore } from '../state/store'
import { isWaitingOnUser, runsOfChat, runsStore } from '../state/runs'
import { useSteppedBack } from '../ui/stepBack'
import { tr } from '../ui/tr'

const broughtForward = createStore<string | undefined>(undefined)
export function markBroughtForward(chatId: string): void { broughtForward.set(chatId) }

export function WaitingNote({ chatId }: { chatId: string }) {
  const marked = useStore(broughtForward, s => s)
  const waits = useStore(runsStore, s => runsOfChat(s, chatId).some(r => isWaitingOnUser(r)))
  const steppedBack = useSteppedBack()
  if (marked !== chatId || !waits) return null
  return (
    <div className="ap-needs ap-waitnote" inert={steppedBack} role="status" data-testid="waiting-note">
      <span className="ap-needs__text">{tr('pn.busy.waitingHere')}</span>
      <button type="button" className="ap-link-btn ap-waitnote__new" onClick={() => { broughtForward.set(undefined); newChat() }}>{tr('pn.busy.newChat')}</button>
    </div>
  )
}
