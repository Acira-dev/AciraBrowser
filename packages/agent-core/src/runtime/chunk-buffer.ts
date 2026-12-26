// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS apps/server/src/api/services/conversation-runs.ts @ a7e536e (idea: per-run chunk buffer,
// multiple subscribers, a view is not an owner of the run). Rewritten for Acira (Acira).
// A run's UI-message chunks are numbered with a seq so a panel that closed and reopened can reattach and replay
// from the last seq it saw. Closing the panel never stops a run; only an explicit Stop does.

import type { UIMessageChunk } from 'ai'

export interface ChunkEnvelope {
  chatId: string
  runId: string
  seq: number
  chunk: UIMessageChunk
}

export interface ChunkStreamEnd {
  chatId: string
  runId: string
  /** Final seq of the stream. */
  seq: number
  reason: 'finished' | 'stopped' | 'error'
}

const MAX_CHUNKS_PER_RUN = 50_000

export class ChunkBuffer {
  private chunks: ChunkEnvelope[] = []
  private readonly subscribers = new Set<(e: ChunkEnvelope) => void>()
  private nextSeq = 1
  private ended?: ChunkStreamEnd
  private dropped = 0

  constructor(
    readonly chatId: string,
    readonly runId: string,
    private readonly push?: (e: ChunkEnvelope) => void,
  ) {}

  append(chunk: UIMessageChunk): ChunkEnvelope {
    const envelope: ChunkEnvelope = { chatId: this.chatId, runId: this.runId, seq: this.nextSeq++, chunk }
    this.chunks.push(envelope)
    if (this.chunks.length > MAX_CHUNKS_PER_RUN) {
      const over = this.chunks.length - MAX_CHUNKS_PER_RUN
      this.chunks.splice(0, over)
      this.dropped += over
    }
    try {
      this.push?.(envelope)
    } catch {
      // the panel push must never break the run
    }
    for (const sub of this.subscribers) {
      try {
        sub(envelope)
      } catch {
        // one bad subscriber must not starve the others
      }
    }
    return envelope
  }

  /** Replays everything after `afterSeq` (0 = from the start), then streams live chunks. Returns unsubscribe. */
  subscribe(handler: (e: ChunkEnvelope) => void, afterSeq = 0): () => void {
    for (const e of this.chunks) if (e.seq > afterSeq) handler(e)
    if (this.ended) return () => undefined
    this.subscribers.add(handler)
    return () => this.subscribers.delete(handler)
  }

  since(afterSeq: number): ChunkEnvelope[] {
    return this.chunks.filter((e) => e.seq > afterSeq)
  }

  end(reason: ChunkStreamEnd['reason']): ChunkStreamEnd {
    this.ended ??= { chatId: this.chatId, runId: this.runId, seq: this.nextSeq - 1, reason }
    this.subscribers.clear()
    return this.ended
  }

  get isEnded(): boolean {
    return !!this.ended
  }

  get lastSeq(): number {
    return this.nextSeq - 1
  }

  /** Chunks dropped from the head because of the cap (a reattach after that cannot rebuild the message). */
  get droppedCount(): number {
    return this.dropped
  }
}

/** Keeps the latest buffer per chat (the active run, or the last one so a reopened panel sees the answer). */
export class ChunkHub {
  private readonly byChat = new Map<string, ChunkBuffer>()
  private readonly byRun = new Map<string, ChunkBuffer>()

  constructor(private readonly push?: (e: ChunkEnvelope) => void) {}

  open(chatId: string, runId: string): ChunkBuffer {
    const buf = new ChunkBuffer(chatId, runId, this.push)
    this.byChat.set(chatId, buf)
    this.byRun.set(runId, buf)
    // bound memory: forget the oldest finished buffers that are no longer a chat's latest
    if (this.byRun.size > 40) {
      for (const [id, b] of this.byRun) {
        if (this.byRun.size <= 40) break
        if (b.isEnded && this.byChat.get(b.chatId) !== b) this.byRun.delete(id)
      }
    }
    return buf
  }

  forChat(chatId: string): ChunkBuffer | undefined {
    return this.byChat.get(chatId)
  }

  forRun(runId: string): ChunkBuffer | undefined {
    return this.byRun.get(runId)
  }

  /** Free the buffers of a deleted chat. */
  dropChat(chatId: string): void {
    const buf = this.byChat.get(chatId)
    this.byChat.delete(chatId)
    if (buf) this.byRun.delete(buf.runId)
  }
}
