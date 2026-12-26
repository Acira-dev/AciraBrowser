// SPDX-License-Identifier: AGPL-3.0-only
// R101 ENGINE5a (S4a): what a CHAT holds. The private-data state of the one data-leaving decision (quarantine/egress-decision.ts) lives as long as the conversation context that contains the private
// content: the model of a later run of the same chat still reads the earlier turns (the mail it read, the page it saw), so a new message of the person must not start a run that "holds nothing".
// The state is stored with the chat (store table `chat_privacy`, keyed by chat id, like content_held): the private SOURCES (kind + site, never text), the id / token pieces of private reads (capped), and
// the number of own-words requests the chat already made to sites it did not name. A fork copies it, a resume after a restart reads it, deleting the chat deletes it. It never resets while the chat
// lives (a new chat is the "really cleared" case). Never throws: a store that fails answers "holds something unknown" (fail closed).

import type { Store } from '../contracts'
import type { PrivateSource } from '../quarantine/egress-decision'

export interface ChatPrivacyRow {
  /** The chat's id. */
  id: string
  sources: PrivateSource[]
  /** id / token pieces of private reads (S3 provenance), capped */
  ids: string[]
  /** own-words requests (rule 6 ii) the chat made to sites that are neither named nor a search request */
  ownWordsRequests: number
  /**
   * EFF-U6 (D6 a): the addresses pages SHOWN to the runs of this chat (normalised, never text), the most recent ones, capped. The model of a later run still reads the earlier turns, so an address it read there and
   * follows as is (a product link, a result) is still a link the runtime read, not one the model composed. Without this a Continue / a follow-up of a chat that holds private data saw every such address as new
   * ("composed") and refused it. The same ledger the run keeps for its own reads (dispatcher noteSeenUrls); absent in an older row = none.
   */
  links?: string[]
  /** EFF-U8: false when every source of the chat is a web page nobody proved public but that showed no sign-in fact (the words may still be asked); absent in an older row = proven private. */
  provenPrivate?: boolean
  /**
   * PLAN-FIRST (19 Dec 2026): the hashes of the words of the chat's private reads (very common words left out; never a word), as little-endian 32-bit numbers in base64, at most MAX_WORDS. A later task's web
   * search is checked against them for distinctive words (policy/taint.ts heldSearchWords). Absent (an older row) or `wordsFull` (more than MAX_WORDS, or a task could not say) = the strict reading.
   */
  w64?: string
  wordsFull?: boolean
  at: number
}

/** A row as a run reads it: the word hashes decoded (`words`). */
export type ChatPrivacyRead = Omit<ChatPrivacyRow, 'w64'> & { words?: number[] }

/** PLAN-FIRST: the most word hashes a chat keeps (80 KB, about 107 KB as text). */
export const MAX_CHAT_WORDS = 20_000

function encodeWords(hashes: readonly number[]): string {
  const b = Buffer.alloc(hashes.length * 4)
  hashes.forEach((h, i) => b.writeUInt32LE(h >>> 0, i * 4))
  return b.toString('base64')
}

function decodeWords(s: string): number[] | undefined {
  try {
    const b = Buffer.from(s, 'base64')
    if (b.length % 4 !== 0) return undefined
    const out: number[] = []
    for (let i = 0; i < b.length; i += 4) out.push(b.readUInt32LE(i))
    return out
  } catch {
    return undefined
  }
}

const MAX_SOURCES = 64
const MAX_IDS = 400
const MAX_LINKS = 300
const MAX_LINK_CHARS = 600

export class ChatPrivacyStore {
  constructor(
    private readonly store: Store,
    private readonly now: () => number,
    private readonly onError?: (where: string, error: unknown) => void,
  ) {}

  private repo() {
    return this.store.repo<ChatPrivacyRow>('chat_privacy')
  }

  /** The row, or undefined when the chat holds nothing. A store that fails answers "holds something unknown" (fail closed). */
  get(chatId: string): ChatPrivacyRead | undefined {
    if (!chatId) return undefined
    try {
      const row = this.repo().get(chatId)
      if (!row) return undefined
      const { w64, ...rest } = row
      const words = typeof w64 === 'string' ? decodeWords(w64) : undefined
      return { ...rest, ...(words ? { words } : {}), ...(typeof w64 === 'string' && !words ? { wordsFull: true } : {}) }
    } catch (error) {
      this.onError?.('chat.privacy.get', error)
      return { id: chatId, sources: [{ kind: 'other', site: 'unknown' }], ids: [], ownWordsRequests: 0, at: this.now() }
    }
  }

  put(chatId: string, state: { holds: boolean; sources: readonly PrivateSource[]; ids: ReadonlySet<string>; ownWordsRequests: number; links?: Iterable<string>; provenPrivate?: boolean; words?: { hashes: readonly number[]; full: boolean } }): void {
    if (!chatId || (!state.holds && state.sources.length === 0)) return
    try {
      const links = state.links ? [...state.links].filter((l) => typeof l === 'string' && l.length <= MAX_LINK_CHARS).slice(-MAX_LINKS) : []
      this.repo().put({ id: chatId, sources: state.sources.slice(0, MAX_SOURCES).map((s) => ({ kind: s.kind, site: s.site })), ids: [...state.ids].slice(-MAX_IDS), ownWordsRequests: state.ownWordsRequests, ...(links.length > 0 ? { links } : {}), ...(typeof state.provenPrivate === 'boolean' ? { provenPrivate: state.provenPrivate } : {}), ...(state.words ? (state.words.full || state.words.hashes.length > MAX_CHAT_WORDS ? { wordsFull: true } : { w64: encodeWords(state.words.hashes) }) : {}), at: this.now() })
    } catch (error) {
      this.onError?.('chat.privacy.put', error)
    }
  }

  remove(chatId: string): void {
    if (!chatId) return
    try {
      this.repo().delete(chatId)
    } catch (error) {
      this.onError?.('chat.privacy.remove', error)
    }
  }

  /** A fork of a chat starts with the same history, so it holds the same private content. */
  copy(fromChatId: string, toChatId: string): void {
    if (!toChatId) return
    let row: ChatPrivacyRow | undefined
    try {
      row = this.repo().get(fromChatId)
    } catch (error) {
      this.onError?.('chat.privacy.get', error)
      row = { id: fromChatId, sources: [{ kind: 'other', site: 'unknown' }], ids: [], ownWordsRequests: 0, at: this.now() }
    }
    if (!row) return
    try {
      this.repo().put({ ...row, id: toChatId, at: this.now() })
    } catch (error) {
      this.onError?.('chat.privacy.copy', error)
    }
  }
}
