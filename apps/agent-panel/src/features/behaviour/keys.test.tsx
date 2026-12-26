// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Acira > Behaviour keys (audit 99 SET-1): one definition (behaviour-keys.json) shared with the main process, typed here; a stored value that a row
// does not offer reads as the default; a row flipped in one agent view reaches the others without a restart.
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore, loadSettings } from '../../state/app'
import { BEHAVIOUR_DEFAULTS, BEHAVIOUR_KEYS, behaviourChoices, behaviourFrom, normalizeBehaviour, type BehaviourKey } from './keys'
import { getBehaviour, setBehaviour, useBehaviour } from './useBehaviour'

// the compile-time list of keys (BehaviourValues): the runtime list read from the JSON must be exactly this
const TYPED: Record<BehaviourKey, true> = {
  'behaviour.detectIntent': true, 'behaviour.questionsGoTo': true, 'behaviour.unsureGoesTo': true, 'behaviour.trySuggestions': true, skipRuleReviewWhenCovered: true, defaultPosture: true,
  'behaviour.layout': true, 'behaviour.pageQuestionsOpenIn': true, 'behaviour.quickAskOpens': true, 'behaviour.chatsInSidebar': true, 'behaviour.recentChats': true,
  'behaviour.pagesAfterTask': true, 'behaviour.sidePanelAutoOpen': true, 'behaviour.sidePanelKeepOpen': true, 'behaviour.sidePanelWidth': true,
  'behaviour.glow': true, 'behaviour.controlledBar': true, 'behaviour.pointer': true, 'behaviour.holdInput': true, 'behaviour.switchOnTakeOver': true,
  'behaviour.notifyNeedsMe': true, 'behaviour.notifyFinished': true, 'behaviour.sound': true, 'behaviour.flashTaskbar': true,
  'behaviour.stepsExpanded': true, 'behaviour.textSize': true, 'behaviour.escStops': true, 'behaviour.showToolbarButton': true, 'behaviour.runInBackground': true,
}

afterEach(() => { setIpcForTests(undefined); appStore.set(s => ({ ...s, settings: {} })) })

describe('Behaviour keys', () => {
  it('the typed list and the shared JSON agree', () => {
    expect([...BEHAVIOUR_KEYS].sort()).toEqual(Object.keys(TYPED).sort())
  })

  it('every row has a default the row offers, and the audit defaults hold', () => {
    for (const key of BEHAVIOUR_KEYS) expect(behaviourChoices(key) as readonly unknown[], key).toContain(BEHAVIOUR_DEFAULTS[key])
    expect(BEHAVIOUR_DEFAULTS['behaviour.detectIntent']).toBe(true)
    expect(BEHAVIOUR_DEFAULTS['behaviour.questionsGoTo']).toBe('ask')
    expect(BEHAVIOUR_DEFAULTS['behaviour.layout']).toBe('oneTab')
    expect(BEHAVIOUR_DEFAULTS['behaviour.recentChats']).toBe(5)
    expect(BEHAVIOUR_DEFAULTS['behaviour.escStops']).toBe('twice')
    expect(BEHAVIOUR_DEFAULTS['behaviour.sidePanelAutoOpen']).toBe(true)
  })

  it('a stored value the row does not offer reads as the default', () => {
    expect(normalizeBehaviour('behaviour.glow', 'subtle')).toBe('subtle')
    expect(normalizeBehaviour('behaviour.glow', 'blinding')).toBe('full')
    expect(normalizeBehaviour('behaviour.pointer', 'no')).toBe(true)
    expect(normalizeBehaviour('behaviour.recentChats', 7)).toBe(5)
    expect(behaviourFrom({ 'behaviour.glow': 'off' }, 'behaviour.glow')).toBe('off')
    expect(behaviourFrom({}, 'behaviour.glow')).toBe('full')
  })
})

describe('useBehaviour / setBehaviour', () => {
  it('loadSettings reads every row once, and a row follows the stored value', async () => {
    const invoke = vi.fn(async (name: string, payload?: unknown) => {
      const key = (payload as { key?: string } | undefined)?.key
      return name === 'settings.get' ? (key === 'behaviour.glow' ? 'off' : null) : { ok: true }
    })
    setIpcForTests({ invoke: invoke as never })
    function Probe() { const glow = useBehaviour('behaviour.glow'); const esc = useBehaviour('behaviour.escStops'); return <p data-testid="p">{glow}/{esc}</p> }
    render(<Probe />)
    expect(screen.getByTestId('p').textContent).toBe('full/twice')
    await act(async () => { await loadSettings() })
    expect(screen.getByTestId('p').textContent).toBe('off/twice')
    for (const key of BEHAVIOUR_KEYS) expect(invoke).toHaveBeenCalledWith('settings.get', { key })
  })

  it('setBehaviour stores a valid value (and the view shows it at once) and refuses one the row does not offer', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    setIpcForTests({ invoke: invoke as never })
    function Probe() { return <p data-testid="p">{String(useBehaviour('behaviour.sound'))}</p> }
    render(<Probe />)
    expect(screen.getByTestId('p').textContent).toBe('false')
    await act(async () => { await setBehaviour('behaviour.sound', true) })
    expect(screen.getByTestId('p').textContent).toBe('true')
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'behaviour.sound', value: true })
    expect(getBehaviour('behaviour.sound')).toBe(true)
    invoke.mockClear()
    await setBehaviour('behaviour.glow', 'blinding' as never)
    expect(invoke).not.toHaveBeenCalled()
    expect(getBehaviour('behaviour.glow')).toBe('full')
  })

  it('a row flipped in another agent view arrives on the channel', async () => {
    setIpcForTests({ invoke: (async (name: string) => (name === 'settings.get' ? null : { ok: true })) as never })
    function Probe() { return <p data-testid="p">{useBehaviour('behaviour.stepsExpanded')}</p> }
    render(<Probe />)
    await act(async () => { await loadSettings() })
    expect(screen.getByTestId('p').textContent).toBe('expanded')
    const other = new BroadcastChannel('acira-behaviour')
    other.postMessage({ key: 'behaviour.stepsExpanded', value: 'collapsed' })
    await waitFor(() => expect(screen.getByTestId('p').textContent).toBe('collapsed'))
    other.postMessage({ key: 'behaviour.stepsExpanded', value: 'sideways' }) // a value the row does not offer: the default
    await waitFor(() => expect(screen.getByTestId('p').textContent).toBe('expanded'))
    other.postMessage({ key: 'localOnly', value: true }) // not a behaviour row: ignored
    other.postMessage({ key: 'behaviour.stepsExpanded', value: 'collapsed' })
    await waitFor(() => expect(screen.getByTestId('p').textContent).toBe('collapsed'))
    other.close()
    expect(appStore.get().settings.localOnly).toBeUndefined()
  })
})

describe('what a row does in the view itself', () => {
  it('Text size is on the document (the answer text scales by CSS) and follows the row', async () => {
    const { installBehaviourEffects } = await import('./effects')
    setIpcForTests({ invoke: (async () => ({ ok: true })) as never })
    installBehaviourEffects()
    expect(document.documentElement.dataset.textSize).toBe('standard')
    await act(async () => { await setBehaviour('behaviour.textSize', 'large') })
    expect(document.documentElement.dataset.textSize).toBe('large')
    await act(async () => { await setBehaviour('behaviour.textSize', 'small') })
    expect(document.documentElement.dataset.textSize).toBe('small')
  })
})
