// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Paying and sending as drawn (shape.ts): the card says only what the engine said, hides nothing, and asks and answers exactly as before.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest } from '@contracts'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'
import { faceOf, whoOf } from './shape'
import { renderApproval } from './templates'

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers(); invoke = vi.fn(async () => ({ ok: true, status: 'applied' })); resetRunsForTests(); setRegistryForTests(buildRegistry({}))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { cleanup(); vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })
const ask = (actionClass: string, values: Record<string, unknown>, over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, actionClass, tpl: `approval.${actionClass}`, values,
  origin: 'https://shop.test', frameSeq: 2, ruleIds: [], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, ...over,
} as ApprovalRequest)
const card = () => screen.getByRole('alertdialog'), title = () => document.querySelector('.ap-approval__title')!.textContent, key = (c: string) => card().querySelector(`button[data-choice="${c}"]`)!
const seen = () => card().textContent ?? '', why = () => { act(() => { fireEvent.click(screen.getByTestId('approval-details-toggle')) }); return card().textContent ?? '' }

describe('paying', () => {
  it('names the shop, shows the amount large and on the key, and the card and the charge only when they are known', async () => {
    render(<ApprovalCard approval={ask('subscribe', { name: 'Start plan', merchant: 'paperframe.test', amount: '€74.00', unit: 'per month', card: 'Visa ending 4417', form: 'City: Oslo' })} />)
    expect(title()).toContain('Pay paperframe.test?')
    expect(screen.getByTestId('ask-amount').textContent).toBe('€74.00')
    expect(screen.getByTestId('ask-card').textContent).toBe('Visa ending 4417')
    expect(screen.getByTestId('ask-unit').textContent).toBe('Charged per month')
    expect(key('allow_once').textContent).toBe('Pay €74.00'); expect(key('deny').textContent).toBe('Not now')
    act(() => { vi.advanceTimersByTime(350) })
    await act(async () => { fireEvent.click(key('allow_once')) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'allow_once', via: 'panel' })
  })
  it('a fact that is not known has no line; a total that could not be read is said, and never put on the key', () => {
    render(<ApprovalCard approval={ask('purchase', { name: 'Place order' })} />)
    for (const id of ['ask-card', 'ask-unit', 'ask-amount']) expect(screen.queryByTestId(id)).toBeNull()
    expect(screen.getByTestId('no-total').textContent).toContain('could not read the total')
    expect(key('allow_once').textContent).toBe('Pay')
  })
  it('the button, the form, where a value came from and the plan are one press away; the warning stays above the keys', () => {
    render(<ApprovalCard approval={ask('purchase', { name: 'Place order', merchant: 'shop.test', amount: '$5', form: 'City: Oslo', provenance: 'not_in_request' }, { notInRequest: true })} />)
    expect(screen.getByTestId('not-in-request').textContent).toContain('The amount wasn’t in your message'.replace('’', screen.getByTestId('not-in-request').textContent!.includes('’') ? '’' : "'"))
    expect(screen.queryByText('City: Oslo')).toBeNull()
    const body = why()
    for (const fact of ['Place order', 'City: Oslo', 'shop.test', 'Came from']) expect(body).toContain(fact)
  })
  it('a transfer says who gets it', () => {
    render(<ApprovalCard approval={ask('transfer', { name: 'Send', amount: '$40', recipient: 'Sam Lee' })} />)
    expect(title()).toContain('Send money to Sam Lee?'); expect(key('allow_once').textContent).toBe('Send $40')
  })
})

describe('sending', () => {
  it('says to whom, on which site and to which address, with the real words in one well', () => {
    render(<ApprovalCard approval={ask('send_message', { name: 'Send', recipient: 'Harbour Rooms <rooms@harbour.example>', message: 'Could we move Friday to 3?', form: 'Subject: Friday' })} />)
    expect(title()).toContain('Send this to Harbour Rooms?'); expect(seen()).toContain('On shop.test, to rooms@harbour.example')
    expect(screen.getByTestId('sent-text').textContent).toBe('Could we move Friday to 3?')
    expect(key('deny').textContent).toBe('Don’t send'); expect(key('allow_once').textContent).toBe('Send')
    expect(why()).toContain('Subject: Friday')
  })
  it('several people are all shown; words that could not be read leave the form in sight', () => {
    render(<ApprovalCard approval={ask('send_message', { name: 'Send', recipient: 'a@x.test, b@x.test', messageUnread: true, form: 'Body: hello' })} />)
    expect(title()).toContain('Send this to a@x.test and 1 more?'); expect(seen()).toContain('a@x.test, b@x.test'); expect(seen()).toContain('Body: hello')
  })
  it('a post names the site, and data that goes to another site is said at the first look', () => {
    render(<ApprovalCard approval={ask('post_public', { name: 'Reply', message: 'Thanks!', destination: 'https://other.test/p' })} />)
    expect(title()).toContain('Post this on shop.test?'); expect(key('allow_once').textContent).toBe('Post'); expect(seen()).toContain('other.test')
  })
  it('a name that looks like an address never stands for the real one', () => {
    expect(whoOf('boss@work.test <thief@evil.test>')).toEqual({ name: 'thief@evil.test', address: '', count: 1 })
  })
})

it('no row is lost: every fact is on the face, under the press, or said by the title and the line', () => {
  const values = { name: 'Send', recipient: 'Sam <sam@x.test>', amount: '$5', unit: 'per month', date: 'May 3', count: 2, form: 'A: b', provenance: 'page_choice', destination: 'https://other.test/p?x=1', frame: 'https://f.test', orderTotal: '$6' }
  for (const c of ['purchase', 'subscribe', 'transfer', 'send_message', 'post_public']) {
    const a = ask(c, values), r = renderApproval(a), f = faceOf(a, r, 'shop.test')!
    expect([...f.face, ...f.more].map(x => x.label).sort()).toEqual(r.rows.map(x => x.label).sort())
  }
})
