// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PRO-2 / PRO-1 / NEW-D in the panel: the acting account on badges and in the approval card, the mismatch question, and "an outside agent asks".
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, GrantRequest, ProfileRef } from '@contracts'
import { ApprovalCard } from '../../approvals/ApprovalCard'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ProfileBadge as UiBadge } from '../../ui/ProfileBadge'
import { AccountsSettings } from './AccountsSettings'
import { ConsentCard } from './ConsentCard'
import { ProfileBadge } from './ProfileBadge'

const home: ProfileRef = { profileId: 'p-a', label: 'A', name: 'Personal', home: true, emailMasked: 'tes...@gmail.com', color: '#4285f4' }
const work: ProfileRef = { profileId: 'p-b', label: 'B', name: 'Work', home: false, emailMasked: 'ran...@gmail.com', color: '#0f9d58' }
const request = (o: Partial<GrantRequest> = {}): GrantRequest => ({ requestId: 'grq-1', runId: 'r1', target: work, sites: ['https://mail.google.com'], ops: ['read'], flows: [], inUserRequest: false, source: 'agent', ...o })

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  invoke = vi.fn(async () => ({ ok: true, decision: 'allowed' }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => {
  vi.useRealTimers()
  setIpcForTests(undefined)
})
const arm = () => act(() => { vi.advanceTimersByTime(350) })

describe('badges name the acting account (PRO-2)', () => {
  it('shows the page’s account when it differs from the profile’s recorded one; always in the tooltip and aria label', () => {
    render(<ProfileBadge profile={{ ...home, actingAccount: 'ran...@gmail.com', accountsShared: true }} />)
    const acting = screen.getByTestId('acting-account')
    expect(acting).toHaveTextContent('ran...@gmail.com')
    expect(acting).toHaveAttribute('data-shared')
    expect(screen.getByLabelText(/Account: Personal \(tes\.\.\.@gmail\.com\), signed in as ran\.\.\.@gmail\.com/)).toBeInTheDocument()
  })
  it('adds nothing when the page acts as the profile’s own account, or when it is unknown', () => {
    const { rerender } = render(<ProfileBadge profile={{ ...home, actingAccount: 'tes...@gmail.com' }} />)
    expect(screen.queryByTestId('acting-account')).toBeNull()
    rerender(<ProfileBadge profile={home} />)
    expect(screen.queryByTestId('acting-account')).toBeNull()
  })
  it('the fallback badge used on every step carries it too', () => {
    const { container } = render(<UiBadge profile={{ ...home, actingAccount: 'eve...@other.test', accountsShared: true }} />)
    expect(container.querySelector('.ap-badge__acting')).toHaveTextContent('eve...@other.test')
  })
})

describe('approval card: "This page is signed in as X, you asked for Y"', () => {
  const approval = (o: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
    id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: { ...home, actingAccount: 'eve...@other.test' },
    actionClass: 'send_message', tpl: 'approval.send_message', values: { signedInAs: 'eve...@other.test', askedFor: 'me...@home.test', name: 'Send' }, origin: 'https://mail.test',
    ruleIds: ['account.mismatch'], whyTpl: 'approval.why.account_mismatch', digest: 'd', choices: ['allow_once', 'deny', 'deny_note'], notInRequest: false, ...o,
  })
  it('names both accounts, says Acira does not switch accounts itself, and keeps the badge on the acting account', () => {
    render(<ApprovalCard approval={approval()} />)
    const banner = screen.getByTestId('account-mismatch')
    expect(banner).toHaveTextContent('signed in as eve...@other.test')
    expect(banner).toHaveTextContent('you asked for me...@home.test')
    expect(banner).toHaveTextContent('does not switch accounts by itself')
    // FIX-4: the sentence is ONE box beside the icon (its bold addresses were flex items of their own: the real app drew it as a narrow column of words)
    expect([...banner.children].map((n) => n.tagName.toLowerCase())).toEqual(['svg', 'span'])
    expect(screen.getByTestId('acting-account')).toHaveTextContent('eve...@other.test')
  })
  it('FIX-4: an account that could not be read: says what was asked for and that Acira cannot tell, no "signed in as" half', () => {
    render(<ApprovalCard approval={approval({ whyTpl: 'approval.why.account_unread', ruleIds: ['account.unread'], values: { askedFor: 'bo...@multi.test', name: 'Send' } })} />)
    const note = screen.getByTestId('account-unread')
    expect(note).toHaveTextContent('You asked for bo...@multi.test')
    expect(note).toHaveTextContent('cannot tell which account this page is signed in as')
    expect(screen.queryByTestId('account-mismatch')).toBeNull()
  })
  it('an ordinary card has no mismatch banner', () => {
    render(<ApprovalCard approval={approval({ whyTpl: 'why.default.send_message', values: { name: 'Send' }, ruleIds: [] })} />)
    expect(screen.queryByTestId('account-mismatch')).toBeNull()
  })
})

describe('account access card: an outside agent asks (NEW-D)', () => {
  it('says who asks, offers only "when this task ends" and always answers with a task grant', async () => {
    render(<ConsentCard request={request()} home={home} requestedBy={{ kind: 'mcp', client: 'Claude Desktop' }} />)
    expect(screen.getByRole('alertdialog')).toHaveAttribute('data-requested-by', 'mcp')
    expect(screen.getByText(/Claude Desktop \(an outside agent\) asks\. This is not from you\./)).toBeInTheDocument()
    expect(screen.queryByText('Not in your request')).toBeNull()
    const select = screen.getByRole('button', { name: /^When access ends:/ })
    expect(select).toBeDisabled()
    expect(select).toHaveAttribute('data-value', 'task')
    arm()
    fireEvent.click(screen.getByRole('button', { name: 'Allow for this task' }))
    await act(async () => { await Promise.resolve() })
    const call = invoke.mock.calls.find((c) => c[0] === 'grants.answer')!
    expect(call[1]).toMatchObject({ requestId: 'grq-1', allow: true, edits: { expiry: 'task' } })
  })
  it('the person’s own chat card keeps the expiry choices and the "Not in your request" banner logic', () => {
    render(<ConsentCard request={request({ inUserRequest: true })} home={home} />)
    expect(screen.getByRole('alertdialog')).not.toHaveAttribute('data-requested-by')
    fireEvent.click(screen.getByRole('button', { name: /^When access ends:/ }))
    expect(screen.getAllByRole('option')).toHaveLength(3)
  })
  it('a scheduled run is named as such', () => {
    render(<ConsentCard request={request()} home={home} requestedBy={{ kind: 'schedule', scheduleId: 's1' }} />)
    expect(screen.getByText(/A scheduled task asks\./)).toBeInTheDocument()
  })
})

describe('Settings > Account access shows the accounts Acira has seen signed in (PRO-1)', () => {
  it('lists the detected accounts next to a profile with no recorded address', async () => {
    invoke.mockImplementation(async (name: string) => (name === 'grants.list' ? { pending: [], grants: [], profiles: [
      { profileId: 'p-b', name: 'Work', isActive: false, detectedMasked: ['ril...@gmail.com'] },
      { profileId: 'p-a', name: 'Personal', email: 'test123@gmail.com', isActive: true, detectedMasked: ['oth...@gmail.com'] },
      { profileId: 'p-c', name: 'Spare', isActive: false },
    ], multiAccount: [] } : { ok: true }))
    render(<AccountsSettings />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    const lines = screen.getAllByTestId('detected-accounts').map((n) => n.textContent)
    expect(lines).toEqual(['signed in: ril...@gmail.com', 'also signed in: oth...@gmail.com'])
    expect(screen.getByText('no account seen yet')).toBeInTheDocument()
  })
})
