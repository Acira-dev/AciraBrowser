// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL53): the REAL order of events of the real-AI tester's run (live63: three helpers, 320 px; fixtures/live63Replay.json holds the chunk types, text-part ids, text LENGTHS and event kinds in the order and at the
// times the panel got them, no words) replayed through the panel's own pipe: the IPC transport, the ai SDK chat (its second `start` chunk makes a NEW message that starts with a copy of the first one's parts) and the thread.
// What the person saw on the old code: the list drawn twice (the first copy kept above, the copy of the second turn under it), the second one shrinking to one line and written again, the first one removed in the frame the task
// ended. Now: one answer node from the list's first word to the finished turn, never shorter on the way, and it moves under the work block without being drawn again.
import { act, cleanup, render } from '@testing-library/react'
import { Chat, useChat } from '@ai-sdk/react'
import type { UIMessage, UIMessageChunk } from 'ai'
import type { ProfileRef, RunEvent } from '@contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { initialSnapshot } from '../features/account/model'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import type { IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { setIpcForTests } from '../ipc/client'
import rows from './fixtures/live63Replay.json'
import { forgetPlacesForTests, Messages } from './Messages'
import { ChunkRouter, IpcChatTransport } from './transport'

type Row = { t: number; c?: string; e?: string; mid?: string; id?: string; n?: number; tc?: string; tool?: string; state?: string; w?: string; ws?: string; sk?: string; dl?: string }
const replay = rows as unknown as Row[]
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }

/** The words: the recording kept only lengths. The first text is a list of 14 lines; the second is the same list written again with one thing changed (the real one was three characters longer). */
const BASE = Array.from({ length: 20 }, (_, i) => `${i + 1}. Fernhill Coffee item ${i + 1}: twelve dollars ninety nine, free delivery over twenty dollars`).join('\n')
type Words = (id: string, length: number) => string
const rewritten: Words = (id, length) => (id === 't1' ? BASE.slice(0, length) : (BASE.slice(0, 120) + ' (updated)' + BASE.slice(120)).slice(0, length))
const identical: Words = (_id, length) => BASE.slice(0, length)
const OTHER = 'I could not open the second shop, so the table above is for two of the three shops only; ask me to try that one again later if you need it, and I will take another look at its delivery fees and the price of the larger bag as well. '
const different: Words = (id, length) => (id === 't1' ? BASE.slice(0, length) : OTHER.repeat(3).slice(0, length))

const noop = () => undefined
beforeEach(() => {
  resetRunsForTests(); resetGateForTests(); setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never } as never)
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', tabs: [] }))
  finishOnboarding(); forgetPlacesForTests()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetGateForTests(); setIpcForTests(undefined); setRegistryForTests(undefined) })

function Harness({ chat }: { chat: Chat<UIMessage> }) {
  const { messages, status } = useChat({ chat })
  return <Messages chatId="c1" messages={messages} streaming={status === 'streaming'} pending={false} onRunAgain={noop} />
}

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

interface Frame { t: number; bubbles: number; md: Element | null; len: number; below: boolean; over: boolean }

/** Plays the recording and returns what was on screen after each row. */
async function play(wordsOf: Words): Promise<{ frames: Frame[]; container: HTMLElement }> {
  const router = new ChunkRouter()
  const ipc = { available: true, invoke: (async () => ({ chatId: 'c1', runId: 'r1' })) as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as IpcClient
  const transport = new IpcChatTransport({ ipc, router, getSendContext: () => ({ posture: 'ask_first' }) })
  const chat = new Chat<UIMessage>({ transport })
  const { container } = render(<Harness chat={chat} />)
  void chat.sendMessage({ text: 'Compare the price of the bag at the three shops with three helpers and tell me the cheapest' })
  await settle()
  const sent = new Map<string, number>()
  let seq = 0, evSeq = 0
  const frames: Frame[] = []
  const profile = HOME
  for (const r of replay) {
    if (r.c) {
      const chunk: Record<string, unknown> = { type: r.c }
      if (r.c === 'start') chunk.messageId = r.mid
      else if (r.c === 'text-start' || r.c === 'text-end') chunk.id = r.id
      else if (r.c === 'text-delta') { const at = sent.get(r.id!) ?? 0; chunk.id = r.id; chunk.delta = wordsOf(r.id!, 100000).slice(at, at + r.n!); sent.set(r.id!, at + r.n!) }
      else if (r.c === 'tool-input-start') { chunk.toolCallId = r.tc; chunk.toolName = r.tool }
      else if (r.c === 'tool-input-available') { chunk.toolCallId = r.tc; chunk.toolName = r.tool; chunk.input = {} }
      else if (r.c === 'tool-output-available') { chunk.toolCallId = r.tc; chunk.output = {} }
      router.push({ chatId: 'c1', runId: 'r1', seq: ++seq, chunk: chunk as unknown as UIMessageChunk })
    } else if (r.e) {
      const base = { runId: 'r1', chatId: 'c1', seq: ++evSeq, at: 1000 + r.t }
      const ev = r.e === 'run.state' ? { ...base, type: 'run.state', state: r.state }
        : r.e === 'worker.state' ? { ...base, type: 'worker.state', workerId: r.w, label: 'Helper', profile, state: r.ws }
          : r.e === 'step' ? { ...base, type: 'step', step: { workerId: r.w, tool: r.tool, kind: r.sk, profile, summary: 'Did a step', delivery: r.dl, outcome: 'ok', timing: { startedAt: 1, endedAt: 2 } } }
            : { ...base, type: 'progress', items: [{ text: 'Open the shops', status: 'in_progress' }] }
      act(() => { ingestEvents([ev as unknown as RunEvent]) })
    }
    await settle()
    const bubbles = container.querySelectorAll('.ap-bubble--agent')
    const md = container.querySelector('.ap-bubble--agent .ap-md')
    frames.push({ t: r.t, bubbles: bubbles.length, md, len: md?.textContent?.length ?? 0, below: !!container.querySelector('.ap-run ~ .ap-bubble--agent'), over: r.e === 'run.state' && r.state === 'done' })
  }
  await act(async () => { await new Promise(res => setTimeout(res, 450)) }) // the stream closes a moment after the run ends
  return { frames, container }
}

/** The checks every variant has to pass: one bubble, one node, never shorter, and under the work block at the end. */
function oneNode(frames: Frame[]): void {
  const seen = frames.filter(f => f.md)
  expect(seen.length).toBeGreaterThan(100)
  // never two answer bubbles at once (the old thread drew the first list and the chat's copy of it)
  expect(Math.max(...frames.map(f => f.bubbles))).toBe(1)
  // one node: the first element that showed the list is the element of every later frame
  expect(seen.every(f => f.md === seen[0]!.md)).toBe(true)
  // never shorter while the run works
  const work = seen.filter(f => !f.below && f.len >= 30) // (the first characters of a list are not a measure: "1." is an empty item)
  for (let i = 1; i < work.length; i++) expect(work[i]!.len).toBeGreaterThanOrEqual(work[i - 1]!.len - 3) // (a half-written list marker is not drawn: up to three characters)
  expect(frames.at(-1)!.below).toBe(false) // 22 Dec 2026 (the drawing): the finished answer stays above the line of everything it did
}

describe('the real run of live63, replayed', () => {
  it('the list is one node from its first word to the finished turn, never shorter on the way, and never drawn twice', async () => {
    const { frames, container } = await play(rewritten)
    oneNode(frames)
    // and it ends under the work block, with the final text
    expect(container.querySelector('.ap-bubble--agent')!.textContent).toContain('(updated)')
    expect(container.querySelector('[data-testid="interim-note"]')).toBeNull() // the final text repeats the held one: nothing to put aside
  }, 60_000)

  it('the same list written again word for word is the same story', async () => {
    const { frames } = await play(identical)
    oneNode(frames)
  }, 60_000)

  it('a really different final text waits for the end: the list stays while the run works, then the final text takes its place and the list is a quiet note of the work block', async () => {
    const { frames, container } = await play(different)
    oneNode(frames)
    const work = frames.filter(f => f.md && !f.below)
    expect(work.at(-1)!.len).toBeGreaterThanOrEqual(400) // the list is still the whole text on the last frame of the work
    const bubble = container.querySelector('.ap-bubble--agent')!
    expect(bubble.textContent).toContain('I could not open the second shop')
    expect(bubble.textContent).not.toContain('Fernhill Coffee item 4:')
    act(() => { ([...container.querySelectorAll<HTMLElement>('.ap-log__toggle')].find(b => !b.classList.contains('ap-subs__head')))!.click() }) // the work block's own row, not the helpers'
    expect(container.querySelector('[data-testid="interim-note"]')?.textContent).toContain('Fernhill Coffee item 4:')
  }, 60_000)
})
