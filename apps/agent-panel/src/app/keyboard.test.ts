// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunState } from '@contracts'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ESC_ARM_MS, ESC_SETTING_KEY, handleKeyDown, resetEscForTests } from './keyboard'

let invoke: ReturnType<typeof vi.fn>
const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { cancelable: true, ...init })
const esc = () => handleKeyDown(key({ key: 'Escape' }))
const run = (state: RunState) => ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state }])

beforeEach(() => {
  vi.useFakeTimers()
  resetEscForTests()
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests()
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', replayRunId: undefined, settings: {} }))
})
afterEach(() => { setIpcForTests(undefined); document.body.innerHTML = ''; resetEscForTests(); vi.useRealTimers() })

describe('keyboard map', () => {
  it('one Esc never stops a task: it arms, and the second Esc within 2 s stops it', () => {
    run('running')
    esc()
    expect(invoke).not.toHaveBeenCalled()
    esc()
    expect(invoke).toHaveBeenCalledWith('stop', { runId: 'r1', chatId: 'c1' })
  })

  it('a second Esc after the window has passed only arms again', () => {
    run('running')
    esc()
    vi.advanceTimersByTime(ESC_ARM_MS + 50)
    esc()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('a key held down is not a second press', () => {
    run('running')
    esc()
    handleKeyDown(key({ key: 'Escape', repeat: true }))
    expect(invoke).not.toHaveBeenCalled()
  })

  it('with a menu open, Esc closes only the menu: it neither arms nor stops', () => {
    run('running')
    document.body.innerHTML = '<button id="t" aria-haspopup="menu" aria-expanded="true"></button>'
    const closed = vi.fn()
    document.getElementById('t')!.addEventListener('click', closed)
    esc()
    expect(closed).toHaveBeenCalledTimes(1)
    document.body.innerHTML = ''
    esc() // the menu press did not arm: this is the FIRST press of the pair
    expect(invoke).not.toHaveBeenCalled()
  })

  it('a menu that does not close itself is still left alone: Esc is swallowed and the task keeps waiting', () => {
    run('awaiting_approval')
    document.body.innerHTML = '<div data-popover-open></div>'
    const e = key({ key: 'Escape' })
    handleKeyDown(e)
    esc()
    expect(e.defaultPrevented).toBe(true)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('in an inline editor Esc leaves the editor for the composer and does nothing else', () => {
    run('awaiting_approval')
    document.body.innerHTML = '<textarea class="ap-composer__input"></textarea><input id="edit" />'
    const edit = document.getElementById('edit') as HTMLInputElement
    edit.focus()
    const e = key({ key: 'Escape' })
    edit.dispatchEvent(e) // no listener here: dispatch only sets the target
    handleKeyDown(Object.defineProperty(key({ key: 'Escape' }), 'target', { value: edit }))
    expect(document.activeElement).toBe(document.querySelector('.ap-composer__input'))
    esc() // first press of the pair, not a stop
    expect(invoke).not.toHaveBeenCalled()
  })

  it('Esc never answers an approval, even with one pending', () => {
    run('awaiting_approval')
    esc(); esc()
    expect(invoke.mock.calls.map(c => c[0])).toEqual(['stop'])
  })

  it('Esc consumed by a popover (defaultPrevented) does nothing', () => {
    run('running')
    const e = key({ key: 'Escape' })
    e.preventDefault()
    handleKeyDown(e)
    esc() // still only the first press of the pair
    expect(invoke).not.toHaveBeenCalled()
  })

  it('the setting "Press once" stops on the first Esc; "Off" never stops', () => {
    run('running')
    appStore.set(s => ({ ...s, settings: { [ESC_SETTING_KEY]: 'once' } }))
    esc()
    expect(invoke).toHaveBeenCalledTimes(1)
    invoke.mockClear()
    appStore.set(s => ({ ...s, settings: { [ESC_SETTING_KEY]: 'off' } }))
    esc(); esc()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('with no task running, Esc closes the replay, then Settings', () => {
    appStore.set(s => ({ ...s, view: 'settings', replayRunId: 'r9' }))
    esc()
    expect(appStore.get().replayRunId).toBeUndefined()
    expect(appStore.get().view).toBe('settings')
    esc()
    expect(appStore.get().view).toBe('chat')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('an open replay closes first even while a task runs; the task is not stopped', () => {
    run('running')
    appStore.set(s => ({ ...s, replayRunId: 'r9' }))
    esc()
    expect(appStore.get().replayRunId).toBeUndefined()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('Esc while Stopping does not send a second stop', () => {
    run('stopping')
    esc(); esc()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('Mod+Shift+. stops every task at once', () => {
    handleKeyDown(key({ key: '>', code: 'Period', ctrlKey: true, shiftKey: true }))
    expect(invoke).toHaveBeenCalledWith('stopAll')
  })
})

describe('a card that asks (build 36)', () => {
  it('with a question card open, Esc never arms Stop and a second Esc never stops the task', () => {
    run('running')
    document.body.innerHTML = '<div class="ap-ask" data-asking=""><button id="b">Allow</button></div><textarea class="ap-composer__input"></textarea>'
    ;(document.getElementById('b') as HTMLElement).focus()
    esc(); esc(); esc()
    expect(invoke).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.querySelector('.ap-composer__input'))
  })
  it('the hand-over card (sign in, take over) asks too: Esc leaves its field and its keys, and never gives back and never stops', () => {
    run('running')
    document.body.innerHTML = '<div class="ap-ask" data-asking="" data-notice="handover"><div class="ac" tabindex="-1" id="card"><input id="n"><button id="b">Give back to agent</button></div></div><textarea class="ap-composer__input"></textarea>'
    const back = vi.fn(); document.getElementById('b')!.addEventListener('click', back)
    for (const id of ['n', 'b', 'card']) { document.getElementById(id)!.focus(); esc(); esc(); esc(); expect(document.activeElement).toBe(document.querySelector('.ap-composer__input')) }
    expect(back).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalled()
  })
  it('an error card asks nothing: the two-press stop works under it', () => {
    run('running')
    document.body.innerHTML = '<div class="ap-ask" data-asking="" data-notice="error"></div><textarea class="ap-composer__input"></textarea>'
    esc(); esc()
    expect(invoke).toHaveBeenCalledWith('stop', { runId: 'r1', chatId: 'c1' })
  })
  it('with no card open the two-press stop is as it was', () => {
    run('running')
    esc(); esc()
    expect(invoke).toHaveBeenCalledWith('stop', { runId: 'r1', chatId: 'c1' })
  })
})

describe('a pinned proposal is not a card that asks (redteam, build 36)', () => {
  it('a memory or schedule proposal keeps .ap-ask but not data-asking: the two-press stop works', () => {
    run('running')
    document.body.innerHTML = '<div class="ap-slot ap-ask"><button id="b">Save</button></div><textarea class="ap-composer__input"></textarea>'
    esc(); esc()
    expect(invoke).toHaveBeenCalledWith('stop', { runId: 'r1', chatId: 'c1' })
  })
})
