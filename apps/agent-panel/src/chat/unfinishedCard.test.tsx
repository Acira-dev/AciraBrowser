// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 final (QA P1 #3): the card of a run that stopped unfinished says "Press Resume" and its main button IS "Resume" (it used to offer "Try again" under a sentence that named another button);
// Resume picks the task up from where it stopped (the continue message), it does not start the task over.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ChatError, describeError, runErrorView, shortfallOf } from './ChatError'

const UNFINISHED = 'The model kept stopping before finishing the task (it said what it would do next, then did not do it). Nothing more was done. Press Resume to let it continue, or switch to another model.'

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never })
  resetRunsForTests()
  appStore.set((s) => ({ ...s, chatId: 'c1', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('the unfinished end', () => {
  it('describeError: the sentence that names Resume gets Resume as its main button, then Change model; "Try again" is not offered', () => {
    const v = describeError(UNFINISHED)
    expect(v.title).toBe('Acira didn’t finish')
    expect(v.text).toMatch(/Press Resume/)
    expect(v.actions.map((a) => a.label)).toEqual(['Resume', 'Change model'])
    expect(v.actions[0]).toMatchObject({ id: 'resume', primary: true })
  })

  it('the chat\'s error card shows Resume and it continues the task (onContinue), never the start-over retry', () => {
    const onRetry = vi.fn(), onContinue = vi.fn()
    render(<ChatError error={new Error(UNFINISHED)} onRetry={onRetry} onContinue={onContinue} />)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Change model/ })).toBeInTheDocument()
  })

  it('R101 RA-3: a task that opened fewer pages than the person asked for says so in plain words, names no button other than its own (Resume), and its answer stays visible (shortfallOf)', () => {
    const run = { state: 'error', steps: 1, stateReason: undefined, timeline: [{ kind: 'event', event: { type: 'notice', tpl: 'notice.run_failed', level: 'error', values: { reason: 'x', resumable: true, unfinished: true, shortfall: true, asked: 5, read: 1 } } }] } as never
    expect(shortfallOf(run)).toEqual({ asked: 5, read: 1 })
    const v = runErrorView(run)
    expect(v.text).toMatch(/You asked the agent to open 5, and it opened 1./)
    expect(v.text).not.toMatch(/Try again|Press/)
    expect(v.actions.map((a) => a.label)).toEqual(['Resume', 'Change model'])
    const plain = { state: 'error', steps: 1, timeline: [{ kind: 'event', event: { type: 'notice', tpl: 'notice.run_failed', level: 'error', values: { reason: 'x', resumable: true, unfinished: true } } }] } as never
    expect(shortfallOf(plain)).toBeUndefined()
  })

  it('any other failure keeps its own wording and its retry', () => {
    const onRetry = vi.fn(), onContinue = vi.fn()
    render(<ChatError error={new Error('503 service unavailable')} onRetry={onRetry} onContinue={onContinue} />)
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onContinue).not.toHaveBeenCalled()
  })
})
