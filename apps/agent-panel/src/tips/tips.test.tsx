// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 14 Dec 2026 (founder: tips removed for now): the tips are off in the product (TIPS_ENABLED = false); these tests are about the tips themselves, so they switch them on with resetTipsForTests(true). tipsOff.test.tsx asserts that nothing shows by default.
// TIPS1: first-use tips, one at a time; never while a card waits for an answer; the seen-state persists; the words exist in 13 languages.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { setIpcForTests } from '../ipc/client'
import { guideStore } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Tip } from './Tip'
import { dismissTip, resetTipsForTests, tipKey } from './tips'

let invoke: ReturnType<typeof vi.fn>
let seq = 0
const ev = (e: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq: ++seq, at: 1000 + seq, ...e }) as RunEvent
const shown = (): string[] => Array.from(document.querySelectorAll('aside[data-tip]')).map(a => a.getAttribute('data-tip')!)

beforeEach(() => {
  seq = 0
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests(); resetTipsForTests(true)
  guideStore.set(g => ({ ...g, seen: [] }))
  try { localStorage.clear() } catch { /* none */ }
})
afterEach(() => { cleanup(); setIpcForTests(undefined) })

const Both = ({ taskA = 'r1', taskB = 'r1' }: { taskA?: string; taskB?: string }) => (
  <>
    <Tip id="stop" relevant task={taskA}>Stop words</Tip>
    <Tip id="helpers" relevant task={taskB}>Helper words</Tip>
  </>
)

describe('TIPS1: one at a time', () => {
  it('two controls become relevant together: ONE tip shows; the other waits, and in the same task never comes back to back', () => {
    render(<Both />)
    expect(shown()).toEqual(['stop'])
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(shown()).toEqual([]) // at most one tip per task: the helpers tip waits for another task
    expect(guideStore.get().seen).toContain(tipKey('stop'))
  })
  it('in the next task the waiting tip shows (one per task), and a different tip never shares the screen', () => {
    const first = render(<Both />)
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    first.unmount()
    render(<Both taskA="r2" taskB="r2" />)
    expect(shown()).toEqual(['helpers'])
  })
})

describe('TIPS1: never over a decision', () => {
  it('while a card waits for the person\'s answer the tip is not drawn; it comes back when the answer is in', () => {
    render(<Tip id="stop" relevant task="r1">Stop words</Tip>)
    expect(shown()).toEqual(['stop'])
    act(() => { ingestEvents([ev({ type: 'run.state', state: 'running' }), ev({ type: 'run.state', state: 'awaiting_approval' })]) })
    expect(shown()).toEqual([]) // hidden at once, not dismissed
    expect(guideStore.get().seen).not.toContain(tipKey('stop'))
    act(() => { ingestEvents([ev({ type: 'run.state', state: 'running' })]) })
    expect(shown()).toEqual(['stop'])
  })
  it('a tip is not drawn at all when the card is already open at the moment the control becomes relevant', () => {
    ingestEvents([ev({ type: 'run.state', state: 'running' }), ev({ type: 'run.state', state: 'awaiting_approval' })])
    render(<Tip id="takeover" relevant task="r1">Take over words</Tip>)
    expect(shown()).toEqual([])
  })
})

describe('TIPS1: dismissal and the seen-state', () => {
  it('Got it, using the control, and Esc each end it for good; the state is saved to this profile (main settings + local copy); a new mount never shows it again', () => {
    const view = render(<Tip id="stop" relevant task="r1">Stop words</Tip>)
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'coachSeen', value: ['tip:stop'] })
    expect(JSON.parse(localStorage.getItem('acira-agent-coach') ?? '[]')).toContain('tip:stop')
    view.unmount()
    resetTipsForTests(true)
    render(<Tip id="stop" relevant task="r9">Stop words</Tip>)
    expect(shown()).toEqual([])
    cleanup()
    render(<Tip id="credits" relevant task="r1">Credits words</Tip>)
    act(() => dismissTip('credits')) // what the control's own click calls
    expect(shown()).toEqual([])
    expect(guideStore.get().seen).toEqual(expect.arrayContaining(['tip:stop', 'tip:credits']))
  })
  it('Esc closes the tip but is NOT stopped: it still reaches whatever handles Esc (it is the task\'s Stop)', () => {
    render(<Tip id="helpers" relevant task="r1">Helper words</Tip>)
    const later = vi.fn()
    window.addEventListener('keydown', later) // bubble phase, after the tip's capture listener
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { window.dispatchEvent(e) })
    window.removeEventListener('keydown', later)
    expect(shown()).toEqual([])
    expect(later).toHaveBeenCalledTimes(1)
    expect(e.defaultPrevented).toBe(false)
    expect(guideStore.get().seen).toContain('tip:helpers')
  })
  it('the tip is a note (not a live region: it never speaks over the status line; it does not steal focus); "Got it" is a real button reachable with Tab', () => {
    render(<Tip id="stop" relevant task="r1">Stop words</Tip>)
    expect(screen.getByRole('note')).toHaveTextContent('Stop words')
    expect(document.activeElement).toBe(document.body)
    expect(screen.getByRole('button', { name: 'Got it' }).tabIndex).toBe(0)
  })
})

describe('TIPS1: words', () => {
  const root = resolve(process.cwd(), '../../src/i18n')
  const LANGS = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt-BR', 'ru', 'tr', 'zh-CN']
  const KEYS = ['pn.tips.gotIt', 'pn.tips.stop', 'pn.tips.takeOver', 'pn.tips.helpers', 'pn.tips.credits', 'pn.tips.label']
  it('all 13 languages have the five keys; short, plain, no exclamation marks, no placeholders', () => {
    for (const l of LANGS) {
      const cat = JSON.parse(readFileSync(resolve(root, `${l}.json`), 'utf8')) as Record<string, string>
      for (const k of KEYS) {
        expect(cat[k], `${l} ${k}`).toBeTruthy()
        expect(cat[k]!.length, `${l} ${k}`).toBeLessThan(110)
        expect(cat[k], `${l} ${k}`).not.toMatch(/[!！{}]/)
      }
    }
  })
})
