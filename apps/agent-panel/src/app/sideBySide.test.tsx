// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The header's side-by-side button comes and goes with the split and the page a run holds; it must keep the same hooks on every render (React #310).
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { SideBySide } from './App'

beforeEach(() => {
  setIpcForTests({ invoke: vi.fn(async () => true) as never })
  resetRunsForTests()
  seq = 0
  appStore.set(s => ({ ...s, chatId: 'c1', split: false, tabs: [] }))
})
afterEach(() => { setIpcForTests(undefined); resetRunsForTests() })

let seq = 0
const drive = (on: boolean) => {
  act(() => {
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: ++seq, at: seq, type: 'run.state', state: on ? 'running' : 'done' }])
    appStore.set(s => ({ ...s, tabs: on ? [{ tabId: 't1', profileId: 'p', url: 'https://shop.example/', title: 'Shop', visible: true, claim: { runId: 'r1', workerId: 'w0', mode: 'owned' } } as never] : [] }))
  })
}

describe('SideBySide', () => {
  it('shows nothing, then Show side by side while a run holds a web page, then Hide the page in a split, and back, without breaking its hooks', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(<SideBySide />)
    expect(screen.queryByRole('button')).toBeNull()
    drive(true)
    expect(screen.getByRole('button', { name: 'Show side by side' })).toBeInTheDocument()
    act(() => { appStore.set(s => ({ ...s, split: true })) })
    expect(screen.getByRole('button', { name: 'Hide the page' })).toHaveAttribute('aria-pressed', 'true')
    drive(false)
    expect(screen.getByRole('button', { name: 'Hide the page' })).toBeInTheDocument() // still split: the button stays
    act(() => { appStore.set(s => ({ ...s, split: false })) })
    expect(screen.queryByRole('button')).toBeNull()
    drive(true)
    expect(screen.getByRole('button', { name: 'Show side by side' })).toBeInTheDocument()
    expect(errors).not.toHaveBeenCalled() // React reports a changed hook count through console.error
    errors.mockRestore()
  })
})
