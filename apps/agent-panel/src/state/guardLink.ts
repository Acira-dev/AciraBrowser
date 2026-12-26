// SPDX-License-Identifier: AGPL-3.0-only
// CARD1: is Acira's safety server away right now? ONE flag, from the shell's state-only push ({type:'guard-link', away}) and one read of the core's `guard.link` when a card that needs it appears. Nothing here polls:
// the look for the server is the core's (it runs only while the link is away) and the flag only changes the words of a "can't be reached" card; it never starts a task.
import { createStore, useStore } from './store'
import { ipc } from '../ipc/client'

/** `away: true` until something says otherwise: a card made by a refused start has always meant "away", so an unknown state keeps the card as it was. */
export const guardLinkStore = createStore<{ away: boolean }>({ away: true })

export const useGuardAway = (): boolean => useStore(guardLinkStore, s => s.away)

export function setGuardAway(away: boolean): void { guardLinkStore.set(prev => (prev.away === away ? prev : { away })) }

/** One read of the core's flag (after a panel reload, or when a card appears). A failed read changes nothing. */
export async function readGuardLink(): Promise<void> {
  try {
    const r = await ipc().invoke('guard.link') as { away?: unknown } | undefined
    if (r && typeof r.away === 'boolean') setGuardAway(r.away)
  } catch { /* the card keeps the words it has */ }
}
