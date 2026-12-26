// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// CARD-V1 (RULED 15 Dec 2026, founder): the approval card reads as ONE sentence (what the agent wants to do and where), the picture and the buttons; the reason and the engine's own words fold under "Details" (closed by
// default, keyboard reachable). What the person DECIDES on is never folded: the amount, the destination, the text that will be typed or sent, the account, the warnings. Presentation only: no fact is added or removed.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const req = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.purchase',
  values: { label: 'Place order', amount: '$18.40', destination: 'Home' }, origin: 'https://bluebottle.com', frameSeq: 2, box: { x: 10, y: 10, width: 50, height: 20 },
  ruleIds: ['floor.purchase'], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny', 'allow_task', 'deny_note'], notInRequest: false, agentSays: 'Ready to order.', ...over,
})
beforeEach(() => {
  vi.useFakeTimers()
  setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })
const arm = () => act(() => { vi.advanceTimersByTime(350) })
const whyKey = () => screen.getByTestId('approval-details-toggle')
const body = () => screen.queryByTestId('approval-details-body')

describe('the approval card\'s "Why am I asked?"', () => {
  it('POS: closed by default; the reason, the engine\'s words and the page-never-instructs note are inside it, and it opens from a keyboard-reachable key with a way back', () => {
    render(<ApprovalCard approval={req()} />)
    arm()
    expect(body()).toBeNull()
    expect(whyKey().tagName).toBe('BUTTON')
    expect(whyKey().textContent).toBe('Why am I asked?')
    fireEvent.click(whyKey())
    expect(body()!.contains(screen.getByTestId('approval-why'))).toBe(true)
    expect(body()!.contains(screen.getByTestId('never-in-page'))).toBe(true)
    expect(body()!.textContent).toContain('Ready to order.')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(body()).toBeNull()
    expect(screen.getByRole('button', { name: /^Pay/ })).toBeInTheDocument() // the same card, the same keys
  })

  it('POS: what the person DECIDES on is visible at the first look: the sentence (verb, object, amount, site), the order, the rows, the keys; none of it is behind the press', () => {
    render(<ApprovalCard approval={req()} />)
    arm()
    const title = document.querySelector('.ap-approval__title')!.textContent ?? ''
    expect(title).toContain('Pay ')
    const card = screen.getByRole('alertdialog')
    expect(card.textContent).toContain('$18.40')
    expect(card.textContent).toContain('bluebottle.com')
    for (const choice of ['allow_once', 'deny']) expect(card.querySelector(`button[data-choice="${choice}"]`), choice).toBeTruthy()
    fireEvent.click(whyKey())
    expect(body()!.textContent ?? '').not.toContain('$18.40')
  })

  it('POS: the text that will be typed is the decision: shown at the first look, pressed to be edited', () => {
    render(<ApprovalCard approval={req({ actionClass: 'input_text', tpl: 'approval.input_text', choices: ['allow_once', 'deny', 'edit'], values: { text: 'ship it to Sam at the new address', field: 'Notes' } as never })} />)
    arm()
    const typed = screen.getByTestId('typed-text')
    expect(typed.textContent).toContain('ship it to Sam at the new address')
    fireEvent.click(typed.querySelector('button.ac-quote')!)
    expect((screen.getByLabelText('Text Acira will use') as HTMLTextAreaElement).value).toBe('ship it to Sam at the new address')
  })

  it('NEG: a card with a warning keeps it at the first look (changed since the answer, a repeat, hidden characters)', () => {
    render(<ApprovalCard approval={req({ changedSinceApproval: 'the total changed from $18.40 to $19.40' } as never)} />)
    arm()
    const warning = screen.getByTestId('changed-since')
    expect(warning.textContent).toContain('$19.40')
    fireEvent.click(whyKey())
    expect(body()!.contains(warning)).toBe(false)
  })
})
