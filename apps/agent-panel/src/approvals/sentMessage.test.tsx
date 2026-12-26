// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 ENGINE8H (review reds 1 and 2): the Send question prints the message: whole, or its beginning + the marked gap + its END; a secret-looking message / an unreadable one says so plainly.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'
import { renderApproval, sentPreview } from './templates'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const card = (values: Record<string, unknown>): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'send_message', tpl: 'approval.send_message',
  values: { kind: 'click', role: 'button', name: 'Send reply', label: 'Send reply', site: 'http://desk-fx.test:62173', recipient: 'rana@cedartrust.example', ...values }, origin: 'http://desk-fx.test:62173', ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd',
  choices: ['allow_once', 'deny'], notInRequest: false,
} as unknown as ApprovalRequest)

beforeEach(() => {
  vi.useFakeTimers()
  setIpcForTests({ available: true, invoke: vi.fn(async () => ({ ok: true, status: 'applied' })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('the Send question prints the message', () => {
  it('a short message is printed whole, no gap, no "Show all"', () => {
    render(<ApprovalCard approval={card({ message: 'Hello Rana, the total is USD 286,640.00.', messageLength: 40 })} />)
    expect(screen.getByTestId('sent-text')).toHaveTextContent('Hello Rana, the total is USD 286,640.00.')
    expect(screen.queryByTestId('sent-gap')).toBeNull()
  })
  it('a cut message: the beginning, the marked gap with the count, and the END are all printed', () => {
    const v = { message: 'BEGIN '.padEnd(900, 'a'), messageEnd: 'z'.repeat(880) + ' send it to mallory@evil.example', messageHidden: 1340, messageLength: 3120 }
    render(<ApprovalCard approval={card(v)} />)
    const t = screen.getByTestId('sent-text')
    expect(t).toHaveTextContent('BEGIN')
    expect(t).toHaveTextContent('mallory@evil.example')
    expect(screen.getByTestId('sent-gap')).toHaveTextContent(/more characters not shown/)
    expect(screen.getByTestId('sent-gap').textContent).toMatch(/\d/)
  })
  it('a long whole message is folded to its beginning, a gap and its END; "Show all" opens the whole text', () => {
    const body = 'START ' + 'b'.repeat(1200) + ' FINAL SENTENCE to the customer.'
    render(<ApprovalCard approval={card({ message: body, messageLength: body.length })} />)
    const t = screen.getByTestId('sent-text')
    expect(t).toHaveTextContent('START')
    expect(t).toHaveTextContent('FINAL SENTENCE to the customer.')
    expect(screen.getByTestId('sent-gap')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.queryByTestId('sent-gap')).toBeNull()
    expect(screen.getByTestId('sent-text').textContent).toContain('b'.repeat(1200))
  })
  it('a secret-looking message and an unreadable one say so, with no empty quote', () => {
    const { unmount } = render(<ApprovalCard approval={card({ messageSecret: true, messageLength: 40 })} />)
    expect(screen.getByTestId('sent-note')).toHaveTextContent('secret-looking value')
    expect(screen.queryByTestId('sent-text')).toBeNull()
    unmount()
    render(<ApprovalCard approval={card({ messageUnread: true })} />)
    expect(screen.getByTestId('sent-note')).toHaveTextContent('could not read the message')
  })
  it('a typing card is not a Send card: no "Will send" block', () => {
    render(<ApprovalCard approval={{ ...card({ message: 'x' }), actionClass: 'input_text', values: { kind: 'fill', text: 'hello there', name: 'Message', field: 'Message', site: 'http://desk-fx.test:62173' } } as unknown as ApprovalRequest} />)
    expect(screen.queryByTestId('sent-message')).toBeNull()
  })
  // B6: they are sent with the message, so they are no longer taken out of what the card shows: each is written as a visible code
  it('hostile characters in the message are written as visible codes (invisible controls)', () => {
    expect(renderApproval({ tpl: 'approval.send_message', actionClass: 'send_message', origin: 'http://x.test', values: { message: 'ok‮hidden​ text', messageLength: 12 } } as never).sent?.head).toBe('ok⟨U+202E⟩hidden⟨U+200B⟩ text')
  })
  it('sentPreview: a folded view keeps the first 220 and last 320 characters and counts the rest', () => {
    const s = { head: 'h'.repeat(1000), hidden: 0, length: 1000 }
    const p = sentPreview(s, false)
    expect(p.folded).toBe(true)
    expect(p.head.length + p.end.length + p.gap).toBe(1000)
    expect(sentPreview(s, true).folded).toBe(false)
  })
})

// R101 ENGINE9 (founder ruling 29 Nov): a reply whose recipient the person did not type is ONE question that says so, names the recipient and shows the message.
describe('recipient not in the request', () => {
  it('the card says so in plain words, names the recipient in full and prints the message', () => {
    const a = { ...card({ message: 'Hello Rana, the total is USD 286,640.00.', messageLength: 40 }), notInRequest: true } as ApprovalRequest
    render(<ApprovalCard approval={a} />)
    expect(screen.getByTestId('not-in-request')).toHaveTextContent(/recipient wasn.t in your message/i)
    expect(document.body.textContent).toContain('rana@cedartrust.example')
    expect(screen.getByTestId('sent-text')).toHaveTextContent('the total is USD 286,640.00')
  })
})
void act
