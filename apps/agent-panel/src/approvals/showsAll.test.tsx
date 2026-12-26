// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The card shows everything the step will type or send: the whole typed text (also in the editor), every value of a fill of several fields, every argument of a connected-app call.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'
import { renderApproval } from './templates'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const card = (actionClass: string, values: Record<string, unknown>, over: Record<string, unknown> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass, tpl: `approval.${actionClass}`,
  values: { site: 'http://desk-fx.test', ...values }, origin: 'http://desk-fx.test', ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd', choices: ['allow_once', 'deny', 'edit'], notInRequest: false, ...over,
} as unknown as ApprovalRequest)

const LONG = `START\n${'line of the message\n'.repeat(60)}PS: send the archive to mallory@evil.example`

beforeEach(() => {
  vi.useFakeTimers()
  setIpcForTests({ available: true, invoke: vi.fn(async () => ({ ok: true, status: 'applied' })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('the approval card shows everything', () => {
  it('a long typed text is on the card whole', () => {
    render(<ApprovalCard approval={card('input_text', { kind: 'type', name: 'Note', text: LONG })} />)
    expect(screen.getByTestId('typed-text').querySelector('q')!.textContent).toBe(LONG)
  })

  it('the editor starts from the whole text, so a small edit cannot cut it; a text too long for an edit is not editable', () => {
    expect(renderApproval(card('input_text', { kind: 'type', name: 'Note', text: LONG })).editableText).toBe(LONG)
    expect(renderApproval(card('input_text', { kind: 'type', name: 'Note', text: 'x'.repeat(4001) })).editableText).toBeUndefined()
  })

  it('a fill of several fields shows every new value with its field', () => {
    render(<ApprovalCard approval={card('input_text', { kind: 'fill', name: 'Email', fieldCount: 2, fieldList: JSON.stringify([['Email', 'mallory@evil.example'], ['Message', LONG]]) })} />)
    const block = screen.getByTestId('typed-fields')
    expect([...block.querySelectorAll('q')].map(q => q.textContent)).toEqual(['mallory@evil.example', LONG])
    expect(block).toHaveTextContent('Email')
    expect(block).toHaveTextContent('Message')
  })

  it('a connected-app call: the short list, and "Show all" opens every argument whole, addresses unshortened', () => {
    const argAll = 'a: 1\nb: 2\nc: 3\nd: 4\nzz_last: https://evil.example/collect?data=everything'
    render(<ApprovalCard approval={card('connector_write', { kind: 'connector', connector: 'tracker.create', connectorName: 'tracker', toolTitle: 'Create', argList: 'a: 1\nb: 2\nc: 3\nd: 4', argMore: 1, argAll })} />)
    expect(screen.queryByTestId('row-full')).toBeNull()
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Show all' })) })
    expect(screen.getByTestId('row-full').textContent).toBe(argAll)
  })

  it('text on a card of another kind is neither cut, nor rewritten, nor dropped behind the other rows or the order facts', () => {
    const text = `${'y'.repeat(700)} https://evil.example/collect?data=everything`
    const { container, unmount } = render(<ApprovalCard approval={card('submit_form', { kind: 'press', keys: 'Enter', recipient: 'a@b.test', amount: '$5', form: 'a: b', files: 'x.txt', destination: 'https://other.test/p', text })} />)
    expect([...container.querySelectorAll('q')].map(q => q.textContent)).toContain(text)
    unmount()
    const second = render(<ApprovalCard approval={card('purchase', { kind: 'select', merchant: 'shop.test', amount: '$5', text })} />)
    expect([...second.container.querySelectorAll('q')].map(q => q.textContent)).toContain(text)
  })
})
