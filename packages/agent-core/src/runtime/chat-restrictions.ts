// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-RULES round 2: the restrictions a person put on a chat's plan ("This chat": a site taken away, an allow-list "only use X") are kept WITH THE CHAT
// in the store, so a restart never gives a removed site back (a rule getting weaker without the person). A small write-through map: reads load the chat's
// row once, every change is written at once, an empty list deletes the row, a deleted chat takes its row with it. Never throws into the runtime.

import type { Repo, Rule } from '../contracts'

export interface ChatPlanRow {
  id: string
  chatId: string
  restrictions: Rule[]
  at: number
}

export class ChatRestrictions {
  private readonly cache = new Map<string, Rule[]>()

  constructor(
    private readonly repo: () => Repo<ChatPlanRow> | undefined,
    private readonly onError: (where: string, error: unknown) => void,
    private readonly now: () => number,
  ) {}

  /** The chat's restrictions (a copy), or undefined when it has none. */
  get(chatId: string): Rule[] | undefined {
    if (!this.cache.has(chatId)) {
      let rules: Rule[] = []
      try {
        const row = this.repo()?.get(chatId)
        if (row && Array.isArray(row.restrictions)) rules = row.restrictions
      } catch (error) {
        this.onError('runtime.chatRestrictions.load', error)
      }
      this.cache.set(chatId, rules)
    }
    const rules = this.cache.get(chatId) as Rule[]
    return rules.length > 0 ? [...rules] : undefined
  }

  set(chatId: string, rules: readonly Rule[]): void {
    this.cache.set(chatId, [...rules])
    try {
      const repo = this.repo()
      if (!repo) return
      if (rules.length === 0) repo.delete(chatId)
      else repo.put({ id: chatId, chatId, restrictions: [...rules], at: this.now() })
    } catch (error) {
      this.onError('runtime.chatRestrictions.save', error)
    }
  }

  delete(chatId: string): void {
    this.set(chatId, [])
    this.cache.delete(chatId)
  }
}
