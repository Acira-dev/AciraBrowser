// SPDX-License-Identifier: AGPL-3.0-only
// The words a question card asks (its title: "Pay Paper & Frame?", "Send this to Dana?"), told to main while the card is on screen, so the browser's "needs your OK" notice says the same
// words (src/components/AgentChatNotices.tsx). Only the card's own title, never anything else of the page or the model; gone again when the card is answered or leaves.
import { useEffect } from 'react'
import { ipc } from '../ipc/client'

const say = (chatId: string, text: string | null): void => { void ipc().invoke('shell.expand', { asking: { chatId, text } }).catch(() => undefined) }

export function useAskingReport(chatId: string | undefined, text: string | undefined): void {
  const words = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 160) : ''
  useEffect(() => {
    if (!chatId || !words) return
    say(chatId, words)
    return () => say(chatId, null)
  }, [chatId, words])
}
