// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// C13 (agent UI pass): the last minute of a question says "1 min left" in the person's language, not in English.
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'

const req = (expiresAt: number): ApprovalRequest => ({ id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, actionClass: 'click', tpl: 'approval.click', values: { label: 'Next' }, origin: 'https://shop.test', ruleIds: [], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, expiresAt } as ApprovalRequest)
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-03T12:00:00'))
  setIpcForTests({ available: true, invoke: (async () => ({})) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests(); setRegistryForTests(buildRegistry({}))
})
afterEach(async () => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined); vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })

describe('C13: the last minute is a catalog sentence', () => {
  it('reads in German in the last minute and keeps the question title in German too', { timeout: 30000 }, async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('de')
    const { ApprovalCard } = await import('./ApprovalCard')
    const { container } = render(<ApprovalCard approval={req(Date.now() + 40_000)} />)
    act(() => { vi.advanceTimersByTime(350) })
    const kicker = container.querySelector('.ap-approval__asks') as HTMLElement
    expect(kicker.textContent).toMatch(/noch 1\s*Min/)
    expect(kicker.textContent).not.toMatch(/min left/)
    expect(kicker.getAttribute('title')).toMatch(/läuft am/)
    expect(kicker.getAttribute('title')).not.toMatch(/^Expires/)
  })
})
