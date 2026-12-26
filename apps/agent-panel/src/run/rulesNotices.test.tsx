// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// What a change to the plan says in the thread and the records (R101 W-RULES B/C): one quiet line per notice the core emits when a site is removed or the chat is limited (honest about the step that
// had already been sent), the "Open Rules" offer on words that sounded like a rule change but could not be read, a withdrawn question shown as "Withdrawn" (never as a "no"), and the same notices in
// Activity. The words are catalog messages (rn.*), so they follow the person's language.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { AnsweredRecord } from '../approvals/ApprovalCard'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { buildActivity } from './activity'
import { CHOICE_LABEL } from './labels'
import { noticeText, WorkLog } from './WorkLog'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const notice = (seq: number, tpl: string, values: Record<string, string | number | boolean>): RunEvent => ({ ...b(seq), type: 'notice', level: 'info', tpl, values } as RunEvent)
const ev = (seq: number, tpl: string, values: Record<string, string | number | boolean> = {}) => notice(seq, tpl, values) as Extract<RunEvent, { type: 'notice' }>
const approval: ApprovalRequest = { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.purchase', values: { name: 'Place order' }, origin: 'https://amazon.com', choices: ['allow_once', 'deny'], ruleIds: [], whyTpl: 'why.default.purchase', createdAt: 1000 } as unknown as ApprovalRequest

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: vi.fn(async () => ({ ok: true })) as never })
  resetRunsForTests()
  // RULED 14 Dec 2026 (founder: too much jargon, fold it): a live run's steps are folded by default; this file reads the rows of the person who chose "Expanded"
  appStore.set((s) => ({ ...s, rulesSheetChatId: undefined, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } }))
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('the notices of a change to the plan', () => {
  it('say what was closed, what was withdrawn, and (honestly) that one step had already been sent', () => {
    expect(noticeText(ev(2, 'notice.site_removed', { site: 'amazon.com', count: 1, closed: 1, withdrawn: 0 }))).toBe('You removed amazon.com. Acira closed its tab there.')
    expect(noticeText(ev(2, 'notice.site_removed', { site: 'amazon.com', count: 1, closed: 1, withdrawn: 2 }))).toBe('You removed amazon.com. Acira closed its tab there. 2 questions waiting on it were withdrawn.')
    expect(noticeText(ev(2, 'notice.site_removed', { site: 'amazon.com', count: 1, closed: 1, withdrawn: 1 }))).toContain('1 question waiting on it was withdrawn.')
    expect(noticeText(ev(2, 'notice.site_removed_sent', { site: 'amazon.com', count: 1, closed: 1, withdrawn: 0, sent: 'act' }))).toBe('You removed amazon.com. One step had already been sent and went through. Acira closed its tab and stopped everything else there.')
    expect(noticeText(ev(2, 'notice.site_removed_idle', { site: 'amazon.com', count: 1, closed: 0, withdrawn: 0 }))).toBe('You removed amazon.com. Acira will not use it in this chat.')
    expect(noticeText(ev(2, 'notice.sites_limited', { site: 'wikipedia.org', count: 1, closed: 1, withdrawn: 0 }))).toBe('Limited to wikipedia.org. Acira closed its tabs on other sites.')
    expect(noticeText(ev(2, 'notice.sites_limited_idle', { site: 'wikipedia.org', count: 1, closed: 0, withdrawn: 0 }))).toBe('Limited to wikipedia.org. Acira will not use any other site.')
  })

  it('names each site once even when the core listed two origins of it', () => {
    expect(noticeText(ev(2, 'notice.site_removed', { site: 'shop.test:8080, shop.test', count: 2, closed: 1, withdrawn: 0 }))).toBe('You removed shop.test. Acira closed its tab there.')
    expect(noticeText(ev(2, 'notice.site_removed', { site: 'a.com, b.com', count: 2, closed: 1, withdrawn: 0 }))).toBe('You removed a.com, b.com. Acira closed its tab there.')
  })

  it('never echoes markup or invisible characters from the host list, and caps the count it prints', () => {
    const text = noticeText(ev(2, 'notice.site_removed', { site: 'a.com‮<b>x</b>', count: 1, closed: 1, withdrawn: 500 }))
    expect(text).not.toContain('‮')
    expect(text).toContain('99 questions')
  })

  it('are quiet lines in the thread, the same anatomy as the other notices', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, notice(2, 'notice.site_removed', { site: 'amazon.com', count: 1, closed: 1, withdrawn: 0 }), notice(3, 'notice.sites_limited', { site: 'wikipedia.org', count: 1, closed: 1, withdrawn: 0 })])
    render(<WorkLog run={runsStore.get().runs.r1!} />)
    const rows = document.querySelectorAll('li.ap-step')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('You removed amazon.com. Acira closed its tab there.')
    expect(rows[0]).toHaveAttribute('data-tone', 'neutral')
    expect(rows[1]).toHaveTextContent('Limited to wikipedia.org.')
    expect(rows[0]!.querySelector('button')).toBeNull()
  })

  it('notice.rules_open is one quiet line with a small "Open Rules" that opens this chat\'s sheet', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, notice(2, 'notice.rules_open', {})])
    render(<WorkLog run={runsStore.get().runs.r1!} />)
    const row = document.querySelector('li[data-rules-open]')!
    expect(row).toHaveTextContent('That sounded like a change to your rules, but Acira could not read it.')
    fireEvent.click(screen.getByRole('button', { name: 'Open Rules' }))
    expect(appStore.get().rulesSheetChatId).toBe('c1')
  })

  it('show up in Activity as notices', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, notice(2, 'notice.site_removed_sent', { site: 'amazon.com', count: 1, closed: 1, withdrawn: 0, sent: 'act' }), notice(3, 'notice.rules_open', {})])
    const rows = buildActivity(runsStore.get().runs.r1!).filter((r) => r.kind === 'notice')
    expect(rows.map((r) => r.title)).toEqual([
      'You removed amazon.com. One step had already been sent and went through. Acira closed its tab and stopped everything else there.',
      'That sounded like a change to your rules, but Acira could not read it.',
    ])
    expect(rows.every((r) => r.filters.includes('notices') && r.tone === 'neutral')).toBe(true)
  })
})

describe('a withdrawn approval', () => {
  const withdrawn = () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'awaiting_approval' }, { ...b(2), type: 'approval.requested', approval }, { ...b(3), type: 'approval.resolved', id: 'a1', choice: 'withdrawn', via: 'rules' }])
    return runsStore.get().runs.r1!.approvals.a1!
  }

  it('is recorded as Withdrawn with its way ("rules"), not as an answer of the person', () => {
    const view = withdrawn()
    expect(view.resolved).toMatchObject({ choice: 'withdrawn', via: 'rules' })
    expect(CHOICE_LABEL.withdrawn).toBe('Withdrawn')
  })

  it('reads "Withdrawn" in the approval history, quietly (neither allowed nor denied)', () => {
    render(<AnsweredRecord approval={withdrawn()} />)
    const record = document.querySelector('[data-approval-record]')!
    expect(record).toHaveTextContent('Withdrawn')
    expect(record).toHaveTextContent('because you removed the site')
    expect(record).toHaveAttribute('data-tone', 'neutral')
  })

  it('is one neutral "Withdrawn" row in Activity, with why', () => {
    withdrawn()
    const row = buildActivity(runsStore.get().runs.r1!).find((r) => r.kind === 'approval')!
    expect(row.title).toMatch(/^Withdrawn: /)
    expect(row.tone).toBe('neutral')
    expect(row.filters).toEqual(['asked'])
    expect(row.why.join(' ')).toContain('Withdrawn when you removed the site')
  })
})
