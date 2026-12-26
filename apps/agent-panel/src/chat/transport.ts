// SPDX-License-Identifier: AGPL-3.0-only
// useChat transport over Electron IPC. Main streams AI SDK UI chunks as acira-agent:chunk {chatId, runId, seq, chunk};
// this turns them into a ReadableStream per run. The ChunkRouter buffers chunks that arrive before the stream is
// attached (send() resolves after the first chunks can already be in flight) and dedupes by seq so reattach is safe.
// One stream per run: it closes when the run reaches a terminal state (or on an abort/error chunk), not at the first
// `finish` chunk, because a queued message starts another turn inside the same run.
import type { ChatTransport, UIMessage, UIMessageChunk } from 'ai'
import type { IpcClient } from '../ipc/client'
import { normalizeSnapshot } from '../ipc/normalize'
import type { ChunkEnvelope, SendFile, SendRequest, SendResult } from '../ipc/types'
import { isTerminal, recordMessageRun, runsStore } from '../state/runs'
import { sendFileOf } from './attachments'

import { tr } from '../ui/tr'
import { fromOutsideAgent } from './outsideAgent'
import { runErrorText } from './runReason'
import { wasTypedSend } from './typedSends'
const MAX_BUFFERED_RUNS = 8
const TERMINAL_GRACE_MS = 400

export class ChunkRouter {
  private listeners = new Map<string, Set<(e: ChunkEnvelope) => void>>()
  private buffers = new Map<string, ChunkEnvelope[]>()
  private off: (() => void) | undefined

  attach(ipc: IpcClient): void {
    this.off?.()
    this.off = ipc.onChunk(e => this.push(e))
  }

  dispose(): void {
    this.off?.()
    this.off = undefined
  }

  push(e: ChunkEnvelope): void {
    let buf = this.buffers.get(e.runId)
    if (!buf) {
      buf = []
      this.buffers.set(e.runId, buf)
      if (this.buffers.size > MAX_BUFFERED_RUNS) {
        const oldest = this.buffers.keys().next().value as string
        if (!this.listeners.has(oldest)) this.buffers.delete(oldest)
      }
    }
    if (buf.some(x => x.seq === e.seq)) return
    buf.push(e)
    buf.sort((a, b) => a.seq - b.seq)
    for (const fn of [...(this.listeners.get(e.runId) ?? [])]) fn(e)
  }

  /** Subscribe from the start of the run's buffer. Returns unsubscribe. */
  subscribe(runId: string, fn: (e: ChunkEnvelope) => void): () => void {
    let set = this.listeners.get(runId)
    if (!set) this.listeners.set(runId, (set = new Set()))
    set.add(fn)
    for (const e of [...(this.buffers.get(runId) ?? [])]) fn(e)
    return () => {
      set!.delete(fn)
      if (set!.size === 0) this.listeners.delete(runId)
    }
  }

  /** Test helper / reattach: seed buffered chunks. */
  seed(envs: ChunkEnvelope[]): void {
    for (const e of envs) this.push(e)
  }
}

export interface SendContext {
  posture: SendRequest['posture']
  /** R101 W-RULES A (the card light): the person asked for a plan card for this message. */
  forceCard?: boolean
  /** PENCIL2: the run this edited task replaces (see SendRequest.replaces). */
  replaces?: string
  /** OPEN-2: the tray row this message was waiting as (see SendRequest.trayId). */
  trayId?: string
  /** Agent review: the words the composer said the person typed; the send carries SendRequest.typed only when it sends exactly these words (never the fact alone: another send cannot take it). */
  typedText?: string
  providerId?: string
  model?: string
  /** MODEL-MENU: the "Thinking" level picked in the model menu for that model (a plain word; the core checks it). */
  effort?: string
  attachments?: SendRequest['attachments']
  skillId?: string
  /** Borrow the page the user is on (the context chip). False when the user removed the chip. */
  attachActive?: boolean
  /** "Use selected text": the page text the person chose to include. */
  selection?: SendRequest['selection']
}

export interface TransportDeps {
  ipc: IpcClient
  router: ChunkRouter
  getSendContext(chatId: string): SendContext
}

/** The files on a user message (file parts the composer added) as the send payload. */
function filesOf(m: UIMessage | undefined): SendFile[] {
  const out: SendFile[] = []
  for (const p of m?.parts ?? []) {
    if (p.type !== 'file') continue
    const f = sendFileOf(p)
    if (f) out.push(f)
  }
  return out
}

function textOf(m: UIMessage): string {
  return m.parts.map(p => (p.type === 'text' ? p.text : '')).join('\n').trim()
}

export class IpcChatTransport implements ChatTransport<UIMessage> {
  /** Complete replay: the stream restarts from the first chunk of the run. */
  readonly resumeStreamIsReplay = true
  /** Runs whose chunk stream this transport has opened (anything else active in the chat was started elsewhere). */
  readonly attached = new Set<string>()

  constructor(private deps: TransportDeps) {}

  async sendMessages(options: Parameters<ChatTransport<UIMessage>['sendMessages']>[0]): Promise<ReadableStream<UIMessageChunk>> {
    const { chatId, messages, abortSignal } = options
    const lastUser = [...messages].reverse().find(m => m.role === 'user')
    const text = lastUser ? textOf(lastUser) : ''
    if (abortSignal?.aborted) throw new DOMException('Aborted', 'AbortError')
    // the one way out of the panel (a retry resends the last message here too): words an outside agent wrote are never sent as the person's own
    if (fromOutsideAgent(lastUser)) throw new Error('outside_agent') // the error card words it (chat/ChatError.tsx describeError)
    const { typedText, ...ctx } = this.deps.getSendContext(chatId)
    const files = filesOf(lastUser)
    // agent review (17 Dec 2026): the typed fact goes out only with the very words it was given for, or on a retry of words that went out typed (a retry of pasted words stays pasted: chat/typedSends.ts)
    const typed = (typedText !== undefined && typedText === text) || (options.trigger === 'regenerate-message' && wasTypedSend(chatId, text))
    const res = await this.deps.ipc.invoke<SendResult>('send', { chatId, text, ...(files.length > 0 ? { files } : {}), ...ctx, ...(typed ? { typed: true as const } : {}) } satisfies SendRequest)
    return this.streamForRun(res.runId, abortSignal)
  }

  async reconnectToStream(options: Parameters<ChatTransport<UIMessage>['reconnectToStream']>[0]): Promise<ReadableStream<UIMessageChunk> | null> {
    const snap = normalizeSnapshot(await this.deps.ipc.invoke<unknown>('chats.get', { chatId: options.chatId, withBuffer: true }))?.snapshot
    if (!snap?.activeRunId) return null
    this.deps.router.seed(snap.buffered ?? [])
    return this.streamForRun(snap.activeRunId, options.abortSignal)
  }

  streamForRun(runId: string, abortSignal?: AbortSignal): ReadableStream<UIMessageChunk> {
    const { router } = this.deps
    this.attached.add(runId)
    let unsub: (() => void) | undefined
    let unwatch: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let last = 0
    let closed = false

    const cleanup = () => {
      closed = true
      unsub?.()
      unwatch?.()
      if (timer) clearTimeout(timer)
      abortSignal?.removeEventListener('abort', onAbort)
    }
    let controller!: ReadableStreamDefaultController<UIMessageChunk>
    const finish = (tail?: UIMessageChunk) => {
      if (closed) return
      cleanup()
      try {
        if (tail) controller.enqueue(tail)
        controller.close()
      } catch { /* already closed by the consumer */ }
    }
    // The SDK aborts the signal when a chat view is torn down (switching chats): that only ends this local stream.
    // Stopping the run is always an explicit user action (stopChat in useAgentChat.ts), never a side effect of a signal.
    const onAbort = () => finish({ type: 'abort' } as UIMessageChunk)

    return new ReadableStream<UIMessageChunk>({
      start(c) {
        controller = c
        if (abortSignal?.aborted) return onAbort()
        abortSignal?.addEventListener('abort', onAbort, { once: true })
        unsub = router.subscribe(runId, env => {
          if (closed || env.seq <= last) return
          last = env.seq
          let chunk = env.chunk
          if (chunk.type === 'start') {
            const meta = (chunk.messageMetadata && typeof chunk.messageMetadata === 'object' ? chunk.messageMetadata : {}) as Record<string, unknown>
            chunk = { ...chunk, messageMetadata: { ...meta, runId } }
            if (chunk.messageId) recordMessageRun(chunk.messageId, runId)
          }
          try { c.enqueue(chunk) } catch { return }
          // A run may hold several agent turns (queued messages), each with its own start/finish: the stream ends with the run.
          if (chunk.type === 'abort' || chunk.type === 'error') finish()
        })
        // A run that ends without a finish chunk (Stop, crash, interrupted) must still end the stream.
        const check = () => {
          if (closed) return
          const run = runsStore.get().runs[runId]
          if (!run || !isTerminal(run.state) || timer) return
          timer = setTimeout(() => {
            if (closed) return
            // the reason the core gave: on the run.state line, else (a task that could not start: "Sign in to ChatGPT (Codex) again in Settings > Model.") on its failure notice; only without any is the line generic
            if (run.state === 'error') { const latest = runsStore.get().runs[runId]; finish({ type: 'error', errorText: (latest ? runErrorText(latest) : '') || latest?.stateReason || tr("pn.announcer.theTaskEndedWithAn") } as UIMessageChunk) }
            else finish(run.state === 'done' ? undefined : ({ type: 'abort' } as UIMessageChunk))
          }, TERMINAL_GRACE_MS)
        }
        unwatch = runsStore.subscribe(check)
        check()
      },
      cancel() {
        cleanup()
      },
    })
  }
}
