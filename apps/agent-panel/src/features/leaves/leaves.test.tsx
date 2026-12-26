// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// "What leaves this computer": words made only from measured numbers; "not measured" / "unknown" where the agent cannot see.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { LeavesView, Receipt } from '@contracts'
import { LeavesReceipt } from './LeavesReceipt'
import { setLocale } from '@browser/i18n'
import { checkLine, formatBytes, leavesLine, leavesRows, normalizeSummary, summaryHeadline } from './model'

afterEach(cleanup)

it('what a safety check did is one sentence in the person\'s language, its count inside it', async () => {
  const q = { ruleId: 'B3', outcome: 'block' as const, count: 2 }
  expect([checkLine({ ...q, count: 1 }), checkLine(q), checkLine({ ...q, ruleId: 'B1' }), checkLine({ ...q, ruleId: 'Z9' })]).toEqual([
    'Blocked 1 time: text from a page was headed to a new site', 'Blocked 2 times: text from a page was headed to a new site', 'Blocked 2 times: a page tried to steer Acira', 'Blocked 2 times: a safety rule'])
  try {
    await setLocale('de'); expect(checkLine(q)).toBe('2-mal blockiert: Text von einer Seite sollte an eine neue Website gehen')
    await setLocale('ru'); expect(checkLine(q)).toBe('Заблокировано 2 раза: текст со страницы направлялся на новый сайт')
    await setLocale('ar'); expect(checkLine(q)).toMatch(/^حُظر مرتين: /)
  } finally { await setLocale('en') }
})

const leaves = (over: Partial<LeavesView> = {}): LeavesView => ({
  sites: [{ host: 'shop.test', actions: 3, typedBytes: 2048, urlBytes: 12, savedLogins: 1, savedCards: 0 }],
  pageRequests: 'not_measured',
  model: { provider: 'anthropic/claude', local: false, textItems: 4, textChars: 3000, images: 2, imageBytes: 4096 },
  secrets: { toModel: 0, vaultToModel: 0, masked: 2, filledIntoSites: 1, crossProfileLeft: 0 },
  quarantine: [{ ruleId: 'A6', outcome: 'allow', count: 2 }, { ruleId: 'B3', outcome: 'block', count: 1 }],
  ...over,
})
const receipt = (l?: LeavesView): Receipt => ({ durationMs: 1, steps: 1, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, ...(l ? { leaves: l } : {}) })

describe('model', () => {
  it('formatBytes', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(formatBytes(NaN)).toBe('0 B')
  })

  it('the one line says what was sent and that no secrets reached the AI', () => {
    const line = leavesLine(receipt(leaves()))!
    expect(line).toContain('Acira sent data to 1 site')
    expect(line).toContain('went to claude')
    expect(line).toContain('2 screenshots')
    expect(line).toContain('No secrets reached the AI')
  })

  it('a receipt from before the measurement claims nothing', () => {
    expect(leavesLine(receipt())).toBeNull()
    expect(leavesLine(undefined)).toBeNull()
  })

  it('a measured leak is said plainly', () => {
    expect(leavesLine(receipt(leaves({ secrets: { toModel: 2, vaultToModel: 1, masked: 0, filledIntoSites: 0, crossProfileLeft: 0 } })))).toContain('2 secrets reached the AI')
  })

  it('a local model and "no AI" and "no sites" are each said as they are', () => {
    expect(leavesLine(receipt(leaves({ model: { provider: 'ollama/llama', local: true, textItems: 1, textChars: 10, images: 0, imageBytes: 0 } })))).toContain('the AI ran on this computer')
    expect(leavesLine(receipt(leaves({ model: { provider: null, local: null, textItems: 0, textChars: 0, images: 0, imageBytes: 0 }, sites: [] })))).toMatch(/No site received anything from Acira · no AI was used/)
  })

  it('the rows list every site, the unmeasured page requests, and the rules that decided', () => {
    const rows = leavesRows(leaves())
    expect(rows[0]).toMatchObject({ label: 'shop.test', value: '3 actions, 2.0 KB typed, 12 B of address, 1 saved login' })
    expect(rows.find((r) => r.label.startsWith('Pages'))).toMatchObject({ value: 'not measured' })
    expect(rows.find((r) => r.label === 'Secrets that reached the AI')).toMatchObject({ value: '0' })
    expect(rows.find((r) => r.value === 'Cleared 2 times: a safety rule')).toBeTruthy()
    expect(rows.find((r) => r.value === 'Blocked 1 time: text from a page was headed to a new site')).toBeTruthy()
    expect(leavesRows(leaves({ model: { provider: 'x/y', local: null, textItems: 1, textChars: 1, images: 0, imageBytes: 0 } })).find((r) => r.label.startsWith('To the AI'))!.note).toMatch(/unknown/)
  })

  it('normalizeSummary accepts only a well-formed summary and the headline counts unmeasured runs as unknown', () => {
    expect(normalizeSummary(null)).toBeNull()
    expect(normalizeSummary({ runs: 3 })).toBeNull()
    const s = normalizeSummary({
      runs: { total: 3, measured: 2, unknown: 1 }, sites: [{ host: 'a.test', runs: 2, actions: 3, typedBytes: 0, urlBytes: 0, savedLogins: 0, savedCards: 0 }], models: [],
      secrets: { toModel: 0, vaultToModel: 0, masked: 0, filledIntoSites: 0, crossProfileLeft: 0 }, quarantine: [], pageRequests: 'not_measured', endpoints: [],
    })!
    expect(summaryHeadline(s)).toBe('Across 2 finished runs with measurements: 0 secrets reached the AI, 1 site received data from the agent. 1 older run was not measured, so its numbers are unknown.')
    expect(summaryHeadline({ ...s, runs: { total: 0, measured: 0, unknown: 0 } })).toMatch(/No finished runs yet/)
  })
})

describe('LeavesReceipt', () => {
  it('renders nothing for a receipt that was not measured', () => {
    const { container } = render(<LeavesReceipt receipt={receipt()} />)
    expect(container.textContent).toBe('')
  })

  it('shows the one line and expands to the rows', () => {
    render(<LeavesReceipt receipt={receipt(leaves())} />)
    expect(screen.getByTestId('leaves-receipt').textContent).toContain('What left this computer:')
    expect(screen.queryByText('shop.test')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Details/ }))
    expect(screen.getByText('shop.test')).toBeTruthy()
    expect(screen.getByText('not measured')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Hide/ }))
    expect(screen.queryByText('shop.test')).toBeNull()
  })
})
