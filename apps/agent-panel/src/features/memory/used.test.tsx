// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity, PHASE 3 C3 (B3): an answer whose prompt carried saved notes says so in its row, "Used 1 saved note · Don't use here"; "1 saved note" opens Settings › Memory and
// "Don't use here" turns the chat's own memory switch off (the + menu's "Use memory"), after which the line says "Saved notes off in this chat · Use them". No count, no line.
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, Receipt, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { setIpcForTests } from '../../ipc/client'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { Messages } from '../../chat/Messages'

const b = (seq: number, at = 1000 + seq * 1000) => ({ runId: 'r1', chatId: 'c1', seq, at })
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const calls: Array<[string, unknown]> = []
const show = () => render(<Messages chatId="c1" messages={[msg('u1', 'user', 'Which seat should I pick?'), msg('a1', 'assistant', 'A window seat, as you like them.')]} streaming={false} onRunAgain={() => undefined} />)
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const receipt = (): Receipt => ({ durationMs: 4000, steps: 0, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 })
const answered = (extra: RunEvent[] = []): RunEvent[] => [{ ...b(1), type: 'run.state', state: 'running' }, ...extra, { ...b(4), type: 'receipt', receipt: receipt() }, { ...b(5), type: 'run.state', state: 'done' }]

beforeEach(() => {
  calls.length = 0
  setRegistryForTests(buildRegistry({})); resetRunsForTests()
  setIpcForTests({ invoke: (async (name: string, payload?: unknown) => { calls.push([name, payload]); return { ok: true } }) as never })
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('C3: Used 1 saved note', () => {
  it('a run whose prompt carried a note: the line, with its two ways', () => {
    ingestEvents(answered([{ ...b(2), type: 'memory.used', count: 1 } as RunEvent]))
    show()
    const line = screen.getByTestId('memory-used')
    expect(line.textContent).toBe('Used 1 saved note · Don’t use here')
    expect(screen.getByRole('button', { name: '1 saved note' })).toBeInTheDocument()
  })
  it('the count is the latest one (it only grows)', () => {
    ingestEvents(answered([{ ...b(2), type: 'memory.used', count: 1 } as RunEvent, { ...b(3), type: 'memory.used', count: 2 } as RunEvent]))
    show()
    expect(screen.getByTestId('memory-used').textContent).toMatch(/^Used 2 saved notes/)
  })
  it('"Don’t use here" turns this chat’s notes off, and the line says so, with the way back', async () => {
    ingestEvents(answered([{ ...b(2), type: 'memory.used', count: 1 } as RunEvent]))
    show()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Don’t use here' })) })
    expect(calls).toContainEqual(['memory.update', { chatId: 'c1', disabled: true }])
    expect(screen.getByTestId('memory-used').textContent).toBe('Saved notes off in this chat · Use them')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use them' })) })
    expect(calls).toContainEqual(['memory.update', { chatId: 'c1', disabled: false }])
    expect(screen.getByTestId('memory-used').textContent).toMatch(/^Used 1 saved note/)
  })
  it('"1 saved note" opens Settings › Memory', async () => {
    ingestEvents(answered([{ ...b(2), type: 'memory.used', count: 1 } as RunEvent]))
    show()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '1 saved note' })) })
    expect(calls).toContainEqual(['shell.expand', { openSettings: 'memory' }])
  })
  it('no saved note in the prompt: no line', () => {
    ingestEvents(answered())
    show()
    expect(screen.queryByTestId('memory-used')).toBeNull()
  })
})
