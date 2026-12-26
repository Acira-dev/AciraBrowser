// SPDX-License-Identifier: AGPL-3.0-only
// CACHE1: the conversation id the ChatGPT-plan (Codex) backend caches by. The reference clients (pi-mono api/openai-codex-responses.ts, MIT) keep ONE value per conversation and send it as the session id,
// the x-client-request-id and the prompt_cache_key; without it only the shared system+tools prefix was ever served from the cache (real runs REAL34 / REAL36: 8-33 % of the input tokens).
// The id is RANDOM: one per chat for the lead (in memory, for the chat's lifetime), one per helper for the helper's lifetime. It is never derived from the account, the person, a chat text, a
// run id or the device, and it is never stored or sent anywhere but as that header and body field of the provider's own request.
import { randomUUID } from 'node:crypto'

/** The sign-in whose requests are cached by conversation. Any other provider is unchanged. */
const CODEX_SUBSCRIPTION = 'chatgpt-codex'

/** True only for the ChatGPT plan (the OpenAI API kind served through the `chatgpt-codex` subscription). */
export function usesConversationCache(provider: { kind?: string; subscription?: { id: string } } | undefined): boolean {
  return provider?.kind === 'openai' && provider.subscription?.id === CODEX_SUBSCRIPTION
}

/** A new random id: a conversation's cache id. */
export function newConversationCacheKey(): string {
  return randomUUID()
}

/**
 * One random id per chat, in memory. Past `cap` chats the oldest is forgotten (that chat simply gets a new id: a cache miss, never an error).
 * SPEED2: the chat remembers which PROVIDER its last lead run used (every run reports it, also one that gets no id); a run on another provider drops the chat's id, so a switch inside a chat
 * (and back) never continues an id across two providers. The account behind one provider is compared where the request is made (providers/subscriptions/fetch.ts).
 */
export class ConversationCacheKeys {
  private readonly byChat = new Map<string, { provider: string; key: string | undefined }>()
  constructor(private readonly cap = 256) {}

  /** The chat's id for a run on `providerId` (undefined when that run gets none: `wantsKey` false). */
  use(chatId: string, providerId: string, wantsKey: boolean): string | undefined {
    const known = this.byChat.get(chatId)
    const entry = known && known.provider === providerId ? known : { provider: providerId, key: undefined as string | undefined }
    if (wantsKey && !entry.key) entry.key = newConversationCacheKey()
    this.byChat.delete(chatId)
    this.byChat.set(chatId, entry)
    while (this.byChat.size > this.cap) {
      const oldest = this.byChat.keys().next().value
      if (oldest === undefined) break
      this.byChat.delete(oldest)
    }
    return wantsKey ? entry.key : undefined
  }

  keyFor(chatId: string, providerId = ''): string {
    return this.use(chatId, providerId, true) as string
  }

  /** A random id that belongs to no chat (a helper's). */
  fresh(): string {
    return newConversationCacheKey()
  }
}
