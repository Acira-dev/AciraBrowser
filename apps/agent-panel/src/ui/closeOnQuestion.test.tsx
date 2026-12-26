// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ASK7: a menu over the chat closes when a NEW question arrives in the open chat; focus goes back to the opener, never onto a button of the question; a question elsewhere or already open does not close it.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent, RunState } from '@contracts'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Popover } from './Popover'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const base = (seq: number, runId = 'r1', chatId = 'c1') => ({ runId, chatId, seq, at: 1000 + seq })
const state = (seq: number, s: RunState, runId = 'r1', chatId = 'c1'): RunEvent => ({ ...base(seq, runId, chatId), type: 'run.state', state: s })
const ask = (seq: number, id: string, runId = 'r1', chatId = 'c1'): RunEvent => ({ ...base(seq, runId, chatId), type: 'approval.requested', approval: { id, runId, workerId: 'w0', principal: { kind: 'agent', chatId }, profile: HOME, actionClass: 'purchase', tpl: 't', values: {}, origin: 'https://a.test', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false } as unknown as ApprovalRequest })

function Menu({ closeOnQuestion }: { closeOnQuestion: boolean }) {
  const [open, setOpen] = useState(false)
  const t = useRef<HTMLButtonElement>(null)
  return <><button ref={t} data-testid="trig" aria-expanded={open} onClick={() => setOpen(o => !o)}>Chats</button>
    <Popover open={open} onClose={() => setOpen(false)} triggerRef={t} side="bottom" label="Chats" closeOnQuestion={closeOnQuestion}><input data-testid="q" defaultValue="mouse" /><button data-testid="row">Row</button></Popover></>
}
const wait = () => act(async () => { await new Promise(r => setTimeout(r, 40)) })
const expanded = () => screen.getByTestId('trig').getAttribute('aria-expanded')

beforeEach(() => { resetRunsForTests(); appStore.set(s => ({ ...s, chatId: 'c1' })) })
afterEach(cleanup)

describe('ASK7 a menu never covers a question', () => {
  it('closes when a new question arrives in the open chat; focus goes to the opener', async () => {
    ingestEvents([state(1, 'running')])
    render(<Menu closeOnQuestion />)
    fireEvent.click(screen.getByTestId('trig')); await wait()
    expect(expanded()).toBe('true')
    act(() => ingestEvents([ask(2, 'a1')])); await wait()
    expect(expanded()).toBe('false')
    expect(document.activeElement).toBe(screen.getByTestId('trig'))
  })
  it('a question that was already open when the menu opened does not close it; the next new one does', async () => {
    ingestEvents([state(1, 'running'), ask(2, 'a1')])
    render(<Menu closeOnQuestion />)
    fireEvent.click(screen.getByTestId('trig')); await wait()
    expect(expanded()).toBe('true')
    act(() => ingestEvents([ask(3, 'a2')])); await wait()
    expect(expanded()).toBe('false')
  })
  it('a question in another chat does not close it', async () => {
    ingestEvents([state(1, 'running', 'r2', 'c2')])
    render(<Menu closeOnQuestion />)
    fireEvent.click(screen.getByTestId('trig')); await wait()
    act(() => ingestEvents([ask(2, 'a9', 'r2', 'c2')])); await wait()
    expect(expanded()).toBe('true')
  })
  it('a menu that did not ask for it (a menu inside a card) stays open', async () => {
    ingestEvents([state(1, 'running')])
    render(<Menu closeOnQuestion={false} />)
    fireEvent.click(screen.getByTestId('trig')); await wait()
    act(() => ingestEvents([ask(2, 'a1')])); await wait()
    expect(expanded()).toBe('true')
  })
})

// 14.10 (an earlier pass): the header's "More options" menu drops down over the chat too; a real window showed it left open over the question
describe('ASK7 the header menu', () => {
  it('closes when a new question arrives; focus goes back to its button', async () => {
    const { HeaderMore } = await import('../app/App')
    ingestEvents([state(1, 'running')])
    render(<HeaderMore expanded={false} onToggleExpand={() => undefined} />)
    const button = screen.getByRole('button', { name: /more options/i })
    fireEvent.click(button); await wait()
    expect(button.getAttribute('aria-expanded')).toBe('true')
    act(() => ingestEvents([ask(2, 'a1')])); await wait(); await wait()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button)
  })
})

// 14.10 (an earlier pass): on a Mac the header menu's key is Command, as the shortcuts sheet says (a real window showed "Ctrl /")
describe('the header menu names the Mac key', () => {
  it('says Cmd / on a Mac', async () => {
    const was = Object.getOwnPropertyDescriptor(navigator, 'platform')
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true })
    try {
      const { HeaderMore } = await import('../app/App')
      render(<HeaderMore expanded={false} onToggleExpand={() => undefined} />)
      expect(screen.getByRole('menuitem', { name: /keyboard shortcuts/i }).textContent).toMatch(/Cmd \//)
    } finally { if (was) Object.defineProperty(navigator, 'platform', was); else delete (navigator as { platform?: string }).platform }
  })
})
