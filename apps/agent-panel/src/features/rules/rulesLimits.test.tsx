// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// A saved site allow-list ("only use wikipedia.org") is a General Block on everything except those sites (R101 W-RULES C). It has no row among the kinds of action, so Settings > Rules lists it first, in
// its own words ("Only these sites: a.com, b.com"), never as "Everything: Block"; it has no Allow / Ask / Block to pick and its Remove goes through rules.delete (with the Undo toast).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resetRunsForTests } from '../../state/runs'
import { describeRule, describeRuleSentence, onlyWords } from './model'
import { RulesSettings } from './index'

const limit = { id: 'lim1', revision: 1, layer: 'user', scope: 'general', actionClass: '*', decision: 'block', allowOnly: ['https://a.com', 'https://b.com'], locked: false, source: 'user', createdAt: 1 }

let calls: Array<{ name: string; payload: any }>
beforeEach(() => {
  calls = []
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    if (name === 'rules.list') return { rules: [limit], defaults: [] }
    if (name === 'rules.delete') return { undo: 'u1' }
    return undefined
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests()
  appStore.set((s) => ({ ...s, toast: undefined }))
})
afterEach(() => setIpcForTests(undefined))

describe('a saved allow-list reads well wherever rules are listed', () => {
  it('in words: "Only these sites: a.com, b.com", never "Everything: Block"', () => {
    expect(onlyWords(['https://a.com', 'https://b.com'])).toBe('Only these sites: a.com, b.com')
    expect(describeRuleSentence(limit as never)).toBe('Only these sites: a.com, b.com')
    expect(describeRule(limit as never)).toBe('Only these sites: a.com, b.com')
  })

  it('Settings > Rules lists it first among the General rules, with no decision to pick, and Remove deletes it with an Undo', async () => {
    render(<RulesSettings />)
    const list = await screen.findByTestId('site-limits')
    const row = within(list).getByTestId('saved-rule-row')
    expect(row).toHaveTextContent('Only these sites: a.com, b.com')
    expect(row).not.toHaveTextContent('Everything')
    expect(within(row).queryByRole('radio')).toBeNull()
    expect(within(row).queryByRole('button', { name: /^Decision for/ })).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: /^Remove rule: Only these sites/ }))
    await waitFor(() => expect(calls.find((c) => c.name === 'rules.delete')?.payload).toEqual({ id: 'lim1' }))
    expect(appStore.get().toast?.text).toBe('Rule removed')
  })
})
