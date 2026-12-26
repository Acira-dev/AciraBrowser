// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// OFFICE-A cause 6: a question card always offers the answers its rule allows (the where-pages-go question had no "Allow once", and a task waited out the whole question time), and a held request the
// page made by itself is worded as what it is, never as "a button Acira can't identify".
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'
import { reasonText } from './reasons'
import { renderApproval } from './templates'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const req = (over: Partial<ApprovalRequest>): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'unknown', tpl: 'approval.content_site', values: { site: 'chase.com', model: 'gpt-6.1-sol', localAvailable: true }, origin: '', ruleIds: [],
  whyTpl: 'approval.why.content_site', digest: 'd', choices: ['always_site', 'allow_task', 'allow_once', 'deny'], notInRequest: false, ...over,
} as ApprovalRequest)

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  invoke = vi.fn(async () => ({ ok: true, status: 'applied' }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })
const arm = () => act(() => { vi.advanceTimersByTime(350) })

describe('the where-pages-go question can be answered once', () => {
  it('offers Allow once next to Allow for this site / Use a local model / Not now, each answering its own choice', async () => {
    const choices = (container: HTMLElement) => [...container.querySelectorAll('[data-choice]')].map((b) => b.getAttribute('data-choice'))
    const { container, unmount } = render(<ApprovalCard approval={req({})} />)
    arm()
    expect(choices(container).sort()).toEqual(['always_site', 'deny']) // the key answers with the picked one, Allow for this site first
    fireEvent.click(screen.getByTestId('scope-open'))
    fireEvent.click(screen.getByText('Allow once'))
    act(() => { vi.advanceTimersByTime(400) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow once' })) })
    expect(invoke).toHaveBeenLastCalledWith('approval.answer', { id: 'a1', choice: 'allow_once', via: 'panel' })
    unmount()
    render(<ApprovalCard approval={req({})} />)
    arm()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow for this site' })) })
    expect(invoke).toHaveBeenLastCalledWith('approval.answer', { id: 'a1', choice: 'always_site', via: 'panel' })
  })

  it('a card whose rule does not allow "once" does not show it (no button the core would refuse)', () => {
    render(<ApprovalCard approval={req({ choices: ['always_site', 'deny'] })} />)
    arm()
    expect(screen.queryByTestId('scope-open')).toBeNull()
    expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument()
  })
})

describe('a request the page made by itself is worded as what it is', () => {
  const held = (values: Record<string, string | number>) => ({ tpl: 'approval.egress_held', actionClass: 'unknown', values: { tool: 'egress_sentinel', kind: 'request', bytes: 0, reason: 'unseen_cross_site', ...values }, origin: 'https://mail.google.com' }) as never
  // LAND18 (merge of OFFICE-A and CARD5, both reworded this card): the wording is CARD5's ("Let <page> contact <host>?", the kind of request, the control just pressed); what OFFICE-A required stays:
  // the host is named, it is never "a button Acira can't identify", and it says that it is held.
  it('an image load names the host, not a button', () => {
    const r = renderApproval(held({ method: 'GET', host: 'lh3.googleusercontent.com' }))
    expect(r.title).toBe('Let this page contact lh3.googleusercontent.com?')
    expect(r.summary).toMatch(/sent a GET request to lh3\.googleusercontent\.com/)
    expect(r.summary).toMatch(/held until you decide/)
    expect(r.sendsTo).toBe('lh3.googleusercontent.com')
    expect(`${r.title} ${r.summary}`).not.toMatch(/button|identify/i)
  })
  it('a POST says it is a POST request to the host; a pressed control is named in the line, not made the title', () => {
    const post = renderApproval(held({ method: 'POST', host: 'api.example.test' }))
    expect(post.title).toBe('Let this page contact api.example.test?')
    expect(post.summary).toMatch(/sent a POST request to api\.example\.test/)
    const go = renderApproval(held({ method: 'POST', host: 'evil.test', label: 'Go' }))
    expect(go.title).toBe('Let this page contact evil.test?')
    expect(go.summary).toContain('after pressing “Go”')
    expect(`${post.title} ${post.summary} ${go.title} ${go.summary}`).not.toMatch(/button|identify/i)
  })
  it('OFFICE-A wording stays for the held request of an input\'s late effect (not the unidentified page request): "The page wants to send data to <host>"', () => {
    const late = renderApproval({ tpl: 'approval.egress_held', actionClass: 'submit_form', values: { tool: 'egress_sentinel', kind: 'request', bytes: 0, reason: 'effect_late', method: 'POST', host: 'api.example.test' }, origin: 'https://mail.google.com' } as never)
    expect(late.title).toBe('The page wants to send data to api.example.test')
    expect(late.title).not.toMatch(/contact/)
  })
  it('the reason line no longer calls a background request "a form"', () => {
    const line = reasonText('approval.why.sentinel.effect_late', 'submit_form')
    expect(line).toBe('The page sent a request by itself after Acira typed or chose something. It is held: nothing has left yet.')
    expect(line).not.toMatch(/form/)
  })
})
