// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L1 (hole 2 of "content stays on this computer"): what a CHAT holds. A task that was handed pages of a site that stays on this computer (a model on this computer
// read them, no OK for a cloud model exists) holds that content in its history, its notes and what its helpers wrote. That fact used to live in process memory only: after an
// app restart, a "continue" or a schedule that continues the chat, the new run knew nothing and could be handed to a cloud model together with the whole history.
// The fact is now stored with the chat (store table `content_held`, keyed by chat id) and read back whenever a run of that chat starts. It is a set of site keys, never page text.
// A fork of a chat copies it (the fork starts with the same history); deleting the chat deletes it. Never throws: a store that fails marks the chat as holding (fail closed).

import type { Store } from '../contracts'

export interface HeldRow {
  /** The chat's id. */
  id: string
  /** The registrable sites whose content the chat holds. */
  sites: string[]
  /** The gate could not tell what a local reader was handed: the chat counts as holding such content. */
  unknown: boolean
  at: number
}

export class HeldStore {
  constructor(
    private readonly store: Store,
    private readonly now: () => number,
    private readonly onError?: (where: string, error: unknown) => void,
  ) {}

  private repo() {
    return this.store.repo<HeldRow>('content_held')
  }

  /** The row, or undefined when the chat holds nothing. A store that fails answers "holds something unknown" (fail closed). */
  get(chatId: string): HeldRow | undefined {
    if (!chatId) return undefined
    try {
      return this.repo().get(chatId)
    } catch (error) {
      this.onError?.('content.held.get', error)
      return { id: chatId, sites: [], unknown: true, at: this.now() }
    }
  }

  put(chatId: string, sites: Iterable<string>, unknown: boolean): void {
    if (!chatId) return
    try {
      const list = [...new Set(sites)].filter(Boolean).slice(0, 200)
      if (list.length === 0 && !unknown) return
      this.repo().put({ id: chatId, sites: list, unknown, at: this.now() })
    } catch (error) {
      this.onError?.('content.held.put', error)
    }
  }

  remove(chatId: string): void {
    if (!chatId) return
    try {
      this.repo().delete(chatId)
    } catch (error) {
      this.onError?.('content.held.remove', error)
    }
  }

  /** A fork of a chat starts with the same history, so it holds the same content. */
  copy(fromChatId: string, toChatId: string): void {
    const row = this.get(fromChatId)
    if (row && toChatId) this.put(toChatId, row.sites, row.unknown)
  }
}
