// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// C6 (agent UI pass): a failed answer never shows the channel's raw error on the card.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'

const req = (): ApprovalRequest => ({ id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, actionClass: 'click', tpl: 'approval.click', values: { label: 'Next' }, origin: 'https://shop.test', ruleIds: [], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false } as ApprovalRequest)
beforeEach(() => {
  vi.useFakeTimers()
  setIpcForTests({ available: true, invoke: (async () => { throw new Error('ECONNRESET: socket hang up at Object.<anonymous> (/app/core/ipc.js:88:13)') }) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests(); setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('C6: the card says a plain sentence when the answer could not be sent', () => {
  it('shows the card\'s own words, not the socket error', async () => {
    render(<ApprovalCard approval={req()} />)
    act(() => { vi.advanceTimersByTime(350) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })) })
    await act(async () => { await Promise.resolve() })
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Could not send your answer.')
    expect(alert.textContent).not.toMatch(/ECONNRESET|ipc\.js|socket/)
  })
})
