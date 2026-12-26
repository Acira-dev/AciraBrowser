// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ASK2 (RULED 12 Dec 2026, the team: wording only, decision unchanged): the held request after a press says what happened and what Allow / Deny mean; a site outside the plan that is a government site says so.
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'
import { renderWhy } from './templates'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const req = (over: Partial<ApprovalRequest>): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'unknown', tpl: 'approval.egress_held', origin: 'https://c2-eu.stats.test',
  values: { tool: 'egress_sentinel', kind: 'request', method: 'POST', host: 'c2-eu.stats.test', site: 'www.bbc.com', label: 'Search', reason: 'unseen_cross_site_unsafe' },
  whyTpl: 'approval.why.sentinel.unseen_cross_site_unsafe', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false,
  trial: { trialId: 't1', heldEffects: [{ method: 'POST', host: 'c2-eu.stats.test', site: 'cross_site', resourceType: 'fetch', bytes: 0 }] }, ...over,
} as unknown as ApprovalRequest)

beforeEach(() => {
  vi.useFakeTimers()
  setIpcForTests({ available: true, invoke: vi.fn(async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('ASK2 case 1: a held request after a press', () => {
  // RULED 12 Dec 2026 (the team): wording only, decision unchanged (ASK5 part A): the title is one clean sentence with the registrable site (the raw host is in Details); the buttons say what the question is
  // about (send / don't send, not press); the sentence names the very same words as the buttons.
  const withSite = (): ApprovalRequest => req({ values: { tool: 'egress_sentinel', kind: 'request', method: 'POST', host: 'c2-eu.stats.test', hostSite: 'stats.test', site: 'www.bbc.com', label: 'Search', reason: 'unseen_cross_site_unsafe' } })
  it('names the site, what the page tried, and the buttons\' own words; never "can\'t tell what this button does"', () => {
    const { container } = render(<ApprovalCard approval={withSite()} />)
    act(() => { vi.advanceTimersByTime(350) })
    const text = container.textContent ?? ''
    expect(container.querySelector('.ap-approval__headline')?.textContent).toMatch(/Let the page send something to stats\.test\?$/)
    expect(text).not.toMatch(/\?\s*on www\.bbc\.com|\?\?/)
    expect(text).toContain('After “Search” was pressed, the page tried to send something to stats.test that Acira could not check.')
    expect(text).toContain('“Send once” lets this one request go. “Don’t send” keeps it back; what you asked for may still work.')
    expect(text).not.toMatch(/can.t tell what this button does/)
    const buttons = [...container.querySelectorAll('button[data-choice]')].map((b) => b.textContent)
    expect(buttons).toEqual(expect.arrayContaining(['Don’t send', 'Send once']))
    expect(buttons).not.toContain('Press once')
    expect(buttons).not.toContain('Don’t press')
  })
  it('without the registrable site (an older record) it falls back to the host', () => {
    const { container } = render(<ApprovalCard approval={req({})} />)
    act(() => { vi.advanceTimersByTime(350) })
    expect(container.querySelector('.ap-approval__headline')?.textContent).toMatch(/Let the page send something to c2-eu\.stats\.test\?$/)
  })
  it('without a pressed control it still says what the page tried', () => {
    const { container } = render(<ApprovalCard approval={req({ values: { tool: 'egress_sentinel', kind: 'request', method: 'POST', host: 'c2-eu.stats.test', reason: 'unseen_cross_site' } })} />)
    act(() => { vi.advanceTimersByTime(350) })
    expect(container.textContent).toContain('The page tried to send something to c2-eu.stats.test that Acira could not check.')
  })
})

describe('ASK2 case 2: the reason line names the category', () => {
  const why = (siteCategory?: string) => renderWhy({ whyTpl: 'why.site_not_in_plan', actionClass: 'tab_open', values: siteCategory ? { siteCategory } : {} })
  it('government / health / finance / other sensitive', () => {
    expect(why('government')).toBe('This is a government site, and it is not in your plan.')
    expect(why('health')).toBe('This is a health site, and it is not in your plan.')
    expect(why('finance')).toBe('This is a banking or finance site, and it is not in your plan.')
    expect(why('sensitive')).toBe('This is a sensitive site, and it is not in your plan.')
  })
  it('no category: the existing sentence', () => expect(why()).toBe('This website is not in your plan.'))
})
