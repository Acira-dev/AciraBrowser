// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, the team's limits for the composer's "typed" fact): retrying a typed message keeps it typed and retrying a pasted one keeps it pasted; an edit of a typed task on
// the plan card, typed in its field, keeps it typed; a paste in the field does not. One reading of "the person typed this edit" serves the composer and the field (typedInput.ts).
import type { UIMessage } from 'ai'
import { afterEach, describe, expect, it } from 'vitest'
import type { IpcClient } from '../ipc/client'
import { ChunkRouter, IpcChatTransport } from './transport'
import { typedEdit } from './typedInput'
import { forgetTypedSend, noteTypedSend, resetTypedSendsForTests, wasTypedSend } from './typedSends'
import { closeTitleEdit, openTitleEdit, patchTitleEdit, titleEditOf } from '../permissions/titleEdit'

afterEach(() => resetTypedSendsForTests())

function fakeIpc(): IpcClient & { calls: Array<[string, unknown]> } {
  const calls: Array<[string, unknown]> = []
  return {
    calls, available: true,
    invoke: (async (name: string, payload?: unknown) => { calls.push([name, payload]); return name === 'send' ? { runId: 'r1', chatId: 'c1' } : undefined }) as IpcClient['invoke'],
    onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined,
  }
}
const userMsg = (t: string): UIMessage => ({ id: 'u1', role: 'user', parts: [{ type: 'text', text: t }] }) as UIMessage
const LONG = 'look im trying to order pcbs from a few manufacturers and see if they deliver to lebanon and how much it would cost, '.repeat(8).trim()

async function retry(text: string): Promise<Record<string, unknown>> {
  return sendVia(text, {}, 'regenerate-message')
}
async function sendVia(text: string, ctx: Record<string, unknown>, trigger: 'submit-message' | 'regenerate-message'): Promise<Record<string, unknown>> {
  const ipc = fakeIpc()
  const t = new IpcChatTransport({ ipc, router: new ChunkRouter(), getSendContext: () => ({ posture: 'ask_first', ...ctx }) })
  const ctl = new AbortController()
  void t.sendMessages({ chatId: 'c1', messages: [userMsg(text)], abortSignal: ctl.signal, trigger, messageId: undefined } as never).catch(() => undefined)
  for (let i = 0; i < 50 && ipc.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
  ctl.abort()
  return ipc.calls.find(([n]) => n === 'send')![1] as Record<string, unknown>
}

describe('retry keeps what the message was', () => {
  it('a retry of words that went out typed is typed; a retry of pasted words is not', async () => {
    noteTypedSend('c1', LONG)
    expect(await retry(LONG)).toMatchObject({ text: LONG, typed: true })
    expect(await retry(`${LONG} and pasted`)).not.toHaveProperty('typed')
  })
  it('a retry of words that went out typed and were then sent again PASTED is not typed (the paste forgot them)', async () => {
    noteTypedSend('c1', LONG)
    forgetTypedSend('c1', LONG)
    expect(await retry(LONG)).not.toHaveProperty('typed')
  })
  it('the fact goes out only with the very words it was given for: another send in between cannot take it', async () => {
    expect(await sendVia(LONG, { typedText: LONG }, 'submit-message')).toMatchObject({ typed: true })
    const other = await sendVia('the old task, pasted', { typedText: LONG }, 'submit-message')
    expect(other).not.toHaveProperty('typed')
    expect(other).not.toHaveProperty('typedText')
  })
  it('the memory is per chat', () => {
    noteTypedSend('c1', LONG)
    expect(wasTypedSend('c2', LONG)).toBe(false)
  })
})

describe('the plan card edit field: typed only while every edit is typing', () => {
  afterEach(() => closeTitleEdit('r9'))
  it('opens typed (its words are the task\'s own); keystrokes and a deletion keep it; a paste or an insert larger than its data ends it', () => {
    openTitleEdit('r9', 'find shipping to lebanon', false)
    expect(titleEditOf('r9')!.typedOnly).toBe(true)
    const step = (next: string, ev: { inputType: string; data?: string }) => patchTitleEdit('r9', { draft: next, ...(typedEdit(titleEditOf('r9')!.draft, next, ev) ? {} : { typedOnly: false }) })
    step('find shipping to lebanon ', { inputType: 'insertText', data: ' ' })
    step('find shipping to lebanon f', { inputType: 'insertText', data: 'f' })
    step('find shipping to lebanon ', { inputType: 'deleteContentBackward' })
    expect(titleEditOf('r9')!.typedOnly).toBe(true)
    step('find shipping to lebanon for these: 4411 C8734 STM32', { inputType: 'insertFromPaste', data: 'for these: 4411 C8734 STM32' })
    expect(titleEditOf('r9')!.typedOnly).toBe(false)
  })
  it('an insert larger than its own data is not typing', () => {
    expect(typedEdit('find ', 'find shipping to lebanon', { inputType: 'insertText', data: 's' })).toBe(false)
    expect(typedEdit('find ', 'find s', { inputType: 'insertText', data: 's' })).toBe(true)
  })
})

describe('dictation (the system speech input arrives as typing) counts as typed', () => {
  it('a dictated sentence is one insert of its own words', () => {
    const before = 'compare shipping '
    const spoken = 'to Lebanon for a four layer board'
    expect(typedEdit(before, before + spoken, { inputType: 'insertText', data: spoken })).toBe(true)
  })
})
