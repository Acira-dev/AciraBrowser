// SPDX-License-Identifier: AGPL-3.0-only
// Turns what a hosted coding agent streams (ACP agent_message_chunk / agent_thought_chunk) into the SAME UI-message chunks Acira's own agent
// produces, so the chat shows it exactly like Acira's own work. What the agent writes is model output: it is scrubbed of registered secrets
// before it is shown or saved, capped in size, and it never carries any authority.
//
// Browser steps are NOT rendered from the agent's tool_call updates: Acira's own dispatcher already writes every step of the MCP calls to the work
// log (with verdicts, approvals and receipts), and a second, agent-written copy would only be the agent's word.

export interface ChunkSink {
  chunk(c: { type: string; [k: string]: unknown }): void
  save(message: { id: string; role: 'assistant'; parts: Array<Record<string, unknown>> }): void
}

export interface AnswerStreamOptions {
  messageId: string
  runId: string
  chatId: string
  scrub?: (text: string) => string
  maxChars: number
  /**
   * Secret-shape guard (secrets.ts). With it, the last HOLD characters of what the agent writes are held back until more text proves no secret straddles the
   * cut. A STRONG hit (private key, API key, .env secret) redacts the text, stops the stream and calls onSecret; weaker shapes are only redacted.
   */
  guard?: { inspect(text: string): { strong: boolean }; redact(text: string): string }
  onSecret?: () => void
}

/** Longer than any single non-PEM secret, so one that straddles a cut is complete in the held tail when the cut is made. */
const HOLD = 200

// ------------------------------------------------------------------------------------------------------------
// R101 W-ACP: the harness markup a coding agent's program wraps around a turn (Claude Code adds `<system-reminder>` blocks to the user's turn, command echoes, task notices)
// is the program's own plumbing. A model that has seen it can echo a piece of it (the founder's answer started with a stray `</system-reminder>` line). None of that
// family reaches the bubble, the saved message, the activity sentences or a title: whole blocks are dropped with their content, a stray tag alone is dropped.
// ------------------------------------------------------------------------------------------------------------

const MARKUP_NAME = '(?:system[-_]reminder|task[-_]notification|command[-_](?:name|message|args)|local[-_]command[-_](?:stdout|stderr|caveat)|user[-_]prompt[-_]submit[-_]hook|hook[-_]output|function_results|antml:[a-z_]+)'
const MARKUP_BLOCK = new RegExp(`<(${MARKUP_NAME})\\b[^>]*>[\\s\\S]*?</\\1\\s*>`, 'gi')
const MARKUP_TAG = new RegExp(`</?${MARKUP_NAME}\\b[^>]*>`, 'gi')
/** A held piece that could still turn into one of those tags: `<`, `</`, `<sys`, `</system-rem` ... (never longer than the longest tag we know). */
const MARKUP_PREFIX = /<\/?[A-Za-z:_-]{0,40}$/
const MARKUP_OPEN_ONLY = new RegExp(`<${MARKUP_NAME}\\b[^>]*>(?![\\s\\S]*</${MARKUP_NAME}\\s*>)[\\s\\S]*$`, 'i')

/** The text with every harness block and stray harness tag of that family removed (whole text; used for notes, sentences and titles). */
export function stripAgentMarkup(text: string): string {
  if (!text || !text.includes('<')) return text
  let t = text.replace(MARKUP_BLOCK, '')
  t = t.replace(MARKUP_OPEN_ONLY, '').replace(MARKUP_TAG, '')
  return t.length === text.length ? t : t.replace(/^\s+/, '')
}

/** Streaming form: text arrives in pieces, a tag may straddle two of them; a block that is still open holds its content back until it closes (and is dropped if it never does). */
class MarkupScrubber {
  private held = ''
  private begun = false

  /** The part of `piece` that is safe to show now. */
  feed(piece: string): string {
    let t = this.held + piece
    this.held = ''
    // a whole block (or a stray tag) in what we have
    t = t.replace(MARKUP_BLOCK, '').replace(MARKUP_TAG, (m) => (m.startsWith('</') ? '' : m))
    // an opening tag whose block is not closed yet: everything from it on waits
    const open = new RegExp(`<${MARKUP_NAME}\\b[^>]*>`, 'i').exec(t)
    if (open) {
      // (bounded: a block that never closes is dropped once it is longer than any reminder, it does not hold the rest of the answer back for ever)
      this.held = t.length - open.index > 30_000 ? '' : t.slice(open.index)
      t = t.slice(0, open.index)
      return this.out(t)
    }
    // the end of the piece might be the start of such a tag
    const pre = MARKUP_PREFIX.exec(t)
    if (pre && pre.index > t.length - 48) {
      this.held = t.slice(pre.index)
      t = t.slice(0, pre.index)
    }
    return this.out(t)
  }

  /** What is still held at the end: a half-written tag is plain text (kept) unless it is the start of a harness block (dropped). */
  end(): string {
    const rest = this.held
    this.held = ''
    if (!rest) return ''
    if (new RegExp(`^<${MARKUP_NAME}\\b`, 'i').test(rest)) return ''
    return this.out(stripAgentMarkup(rest))
  }

  private out(t: string): string {
    if (!t) return ''
    if (!this.begun) {
      // a stray tag at the very start leaves a blank line behind: the answer starts at its first word
      t = t.replace(/^\s+/, '')
      if (!t) return ''
      this.begun = true
    }
    return t
  }
}

type Open = { kind: 'text' | 'reasoning'; id: string }

export class AnswerStream {
  private started = false
  private open?: Open
  private parts: Array<{ type: 'text' | 'reasoning'; text: string }> = []
  private seq = 0
  private chars = 0
  private done = false
  private tail = ''
  private tailKind?: 'text' | 'reasoning'
  private paragraphBreak = false
  private lastText = ''
  /** R101 W-ACP: the agent program's own harness markup never reaches what is shown or saved (one scrubber per kind: a tag may straddle two pieces). */
  private readonly markup = { text: new MarkupScrubber(), reasoning: new MarkupScrubber() }
  /** A secret shape was found: nothing more is shown. */
  blocked = false
  truncated = false

  constructor(
    private readonly sink: ChunkSink,
    private readonly o: AnswerStreamOptions,
  ) {}

  get hasText(): boolean {
    // (the guard holds the last HOLD characters back until the message ends: a short answer is still in the held tail, and is an answer)
    return this.parts.some((p) => p.type === 'text' && p.text.trim().length > 0) || (this.tailKind === 'text' && this.tail.trim().length > 0)
  }

  private begin(): void {
    if (this.started) return
    this.started = true
    this.sink.chunk({ type: 'start', messageId: this.o.messageId, messageMetadata: { runId: this.o.runId, chatId: this.o.chatId } })
    this.sink.chunk({ type: 'start-step' })
  }

  private closeOpen(): void {
    if (!this.open) return
    this.sink.chunk({ type: `${this.open.kind}-end`, id: this.open.id })
    this.open = undefined
  }

  /** Shows `raw` (the guarded, held-back path feeds this). */
  private emit(kind: 'text' | 'reasoning', raw: string): void {
    if (this.done || !raw) return
    let text = this.o.scrub ? this.o.scrub(raw) : raw
    if (this.chars >= this.o.maxChars) {
      this.truncated = true
      return
    }
    if (this.chars + text.length > this.o.maxChars) {
      text = text.slice(0, this.o.maxChars - this.chars)
      this.truncated = true
    }
    this.chars += text.length
    this.begin()
    if (!this.open || this.open.kind !== kind) {
      this.closeOpen()
      this.open = { kind, id: `${kind === 'text' ? 't' : 'r'}${++this.seq}` }
      this.sink.chunk({ type: `${kind}-start`, id: this.open.id })
      this.parts.push({ type: kind, text: '' })
    }
    this.parts[this.parts.length - 1]!.text += text
    this.sink.chunk({ type: `${kind}-delta`, id: this.open.id, delta: text })
  }

  private push(kind: 'text' | 'reasoning', raw: string): void {
    if (this.done || this.blocked || !raw) return
    const guard = this.o.guard
    if (!guard) return this.emit(kind, raw)
    if (this.tailKind && this.tailKind !== kind) this.drain()
    this.tailKind = kind
    this.tail += raw
    if (guard.inspect(this.tail).strong) {
      // what it was about to show carries a secret: show only the redacted form, then nothing more
      this.blocked = true
      const t = this.tail
      this.tail = ''
      this.emit(kind, guard.redact(t))
      this.o.onSecret?.()
      return
    }
    if (this.tail.length > HOLD) {
      const piece = this.tail.slice(0, this.tail.length - HOLD)
      this.tail = this.tail.slice(piece.length)
      this.emit(kind, guard.redact(piece))
    }
  }

  /** Shows what is still held back (end of the message, or the agent switched from thinking to writing). */
  private drain(): void {
    const guard = this.o.guard
    if (!guard || !this.tail || !this.tailKind || this.blocked) return
    const kind = this.tailKind
    const t = this.tail
    this.tail = ''
    this.tailKind = undefined
    if (guard.inspect(t).strong) {
      this.blocked = true
      this.emit(kind, guard.redact(t))
      this.o.onSecret?.()
      return
    }
    this.emit(kind, guard.redact(t))
  }

  /** The agent used a tool: what it writes next starts a new paragraph (its words before and after a step arrive as separate messages: "...to your cart." + "Done" must not read "cart.Done"). */
  breakParagraph(): void {
    this.paragraphBreak = true
  }

  text(t: string): void {
    let piece = this.markup.text.feed(t)
    if (piece && this.paragraphBreak) {
      this.paragraphBreak = false
      if (this.hasText && !/\s$/.test(this.lastText)) piece = '\n\n' + piece
    }
    if (piece) this.lastText = piece
    this.push('text', piece)
  }

  thought(t: string): void {
    this.push('reasoning', this.markup.reasoning.feed(t))
  }

  /** Close the message: finish chunks and the persisted copy. Safe to call twice. Returns the final answer text. */
  finish(): string {
    if (this.done) return this.answer()
    for (const kind of ['text', 'reasoning'] as const) this.push(kind, this.markup[kind].end())
    this.drain()
    this.done = true
    if (this.started) {
      this.closeOpen()
      this.sink.chunk({ type: 'finish-step' })
      this.sink.chunk({ type: 'finish' })
      this.sink.save({ id: this.o.messageId, role: 'assistant', parts: this.parts.filter((p) => p.text).map((p) => ({ type: p.type, text: p.text, state: 'done' })) })
    }
    return this.answer()
  }

  answer(): string {
    return this.parts
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('')
      .trim()
  }
}

/** The text of an ACP content block (only text blocks are shown; images, audio and resources from an agent are not rendered). */
export function textOfContent(content: unknown): string {
  if (!content || typeof content !== 'object') return ''
  const c = content as { type?: unknown; text?: unknown }
  return c.type === 'text' && typeof c.text === 'string' ? c.text : ''
}
