// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 25 Dec 2026: while a question leaves the box its picture stands for half a second. It kept the question's role, so approvals/focus.ts took it for another question that waits and never gave the caret back to the message field
// after Allow or Block. With the real motion: the picture is there, it is no question, and the caret is in the field.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { installKeyboard, resetEscForTests, useEscArmed } from '../app/keyboard'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ErrorCard, describeError } from '../chat/ChatError'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { BoxCard } from './boxMove'
import { PendingApproval } from './PendingApproval'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
let seq = 0
const ev = (e: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq: ++seq, at: 1000 + seq * 10, ...e }) as RunEvent
const rects = Element.prototype.getClientRects, rect = Element.prototype.getBoundingClientRect
beforeEach(() => {
  seq = 0; resetRunsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, chatId: 'c1' }))
  setIpcForTests({ available: true, invoke: vi.fn(async () => ({ ok: true })) as never, onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  Object.defineProperty(navigator, 'userAgent', { value: 'a browser with paint', configurable: true }) // the movements stand still in a DOM without paint (moves())
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  Element.prototype.animate = function () { return { cancel() {}, finished: new Promise(() => undefined) } } as never
  Element.prototype.getAnimations = () => []
  Element.prototype.getClientRects = (() => [{}]) as never
  Element.prototype.getBoundingClientRect = (() => ({ left: 0, top: 400, width: 440, height: 300, right: 440, bottom: 700 })) as never
})
afterEach(() => {
  setIpcForTests(undefined); setRegistryForTests(undefined); Element.prototype.getClientRects = rects; Element.prototype.getBoundingClientRect = rect
  delete (Element.prototype as Partial<Element>).animate; delete (Element.prototype as Partial<Element>).getAnimations; delete (navigator as unknown as Record<string, unknown>).userAgent
})
const Box = ({ children }: { children?: React.ReactNode }) => <div className="app"><div className="au-box"><div className="au-box__in ap-ask">{children}<div className="ap-composer"><textarea className="ap-composer__input" /></div></div></div></div>
const picture = () => document.querySelector<HTMLElement>('.au-box > .au-gone')

it('after the answer the question goes as a picture that nobody takes for a question, and the caret is back in the message field', async () => {
  ingestEvents([ev({ type: 'run.state', state: 'awaiting_approval' }), ev({ type: 'approval.requested', approval: {
    id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'click', tpl: 'approval.click', values: { site: 'https://site.test' },
    origin: 'https://site.test', ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false } satisfies Partial<ApprovalRequest> })])
  render(<Box><PendingApproval chatId="c1" /></Box>)
  expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1)
  await act(async () => { ingestEvents([ev({ type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' })]); await Promise.resolve() })
  expect(picture()).not.toBeNull(); expect(picture()!.inert).toBe(true); expect(picture()!.style.position).toBe('absolute')
  expect(document.querySelector('[role="alertdialog"], [data-approval-id]')).toBeNull()
  await act(async () => { await new Promise(done => setTimeout(done, 20)) })
  expect(document.activeElement).toBe(document.querySelector('.ap-composer__input'))
})
it('an error that leaves is not read out again', async () => {
  const page = render(<Box><ErrorCard view={describeError('fetch failed')} onRetry={() => undefined} /></Box>)
  page.rerender(<Box />); await act(async () => { await Promise.resolve() })
  expect(picture()).not.toBeNull(); expect(document.querySelector('[role="alert"], [role="status"], [aria-live]')).toBeNull()
})

const wait = (ms: number) => act(async () => { await new Promise(done => setTimeout(done, ms)) })
const Armed = () => <i data-testid="armed">{String(useEscArmed())}</i>
// 25 Dec 2026 (security review CL-1): a question answered from its confirm step kept that step's mark on its picture; app/keyboard.ts took it for a card that asks, and the first Escape after the answer armed nothing.
it('a question answered from "Always allow ...?" leaves no mark of a card that asks: the first Escape after it arms Stop', async () => {
  resetEscForTests(); const off = installKeyboard()
  try {
    ingestEvents([ev({ type: 'run.state', state: 'awaiting_approval' }), ev({ type: 'approval.requested', approval: {
      id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.purchase', values: { label: 'Place order', amount: '$18.40', destination: 'Home' },
      origin: 'https://site.test', ruleIds: ['floor.purchase'], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny', 'always_site'], notInRequest: false } satisfies Partial<ApprovalRequest> })])
    render(<><Armed /><Box><PendingApproval chatId="c1" /></Box></>)
    await wait(400); fireEvent.click(screen.getByText('This time')); fireEvent.click(screen.getByText('Always here'))
    await wait(400); await act(async () => { fireEvent.click(screen.getByText('Pay $18.40')) })
    expect(screen.getByTestId('confirm-actions')).toBeInTheDocument()
    await act(async () => { ingestEvents([ev({ type: 'approval.resolved', id: 'a1', choice: 'always_site', via: 'panel' }), ev({ type: 'run.state', state: 'running' })]); await Promise.resolve() })
    expect(picture()).not.toBeNull()
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(screen.getByTestId('armed')).toHaveTextContent('true')
    expect(picture()).not.toBeNull(); expect(screen.queryByTestId('confirm-actions')).toBeNull()
  } finally { off(); resetEscForTests() }
})
it('the picture keeps the names its look hangs on (ui/styles.css and askCard.css hide parts of a question by them), and drops the mark of a plan being changed', async () => {
  const page = render(<Box><BoxCard kind="error" stands><div className="au-plan__view" data-changing="true"><p data-testid="q-approval-extra">Make a rule</p></div></BoxCard></Box>)
  page.rerender(<Box />); await act(async () => { await Promise.resolve() })
  expect(picture()!.querySelector('[data-testid="q-approval-extra"]')).not.toBeNull()
  expect(document.querySelector('[data-changing]')).toBeNull()
})
