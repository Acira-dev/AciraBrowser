// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// B15: a chat's own choice (how careful, which model) is read back with the chat (chats.get care), so it survives a restart, a reload, a second window and the move from the side panel to the full page.
// Until it is read, a chat that already exists shows and sends the stricter of the default and Ask first, never the looser. A new chat follows the default.
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { pickEffort, pickModel } from '../features/model/modelChoice'
import { CARE_WAIT_MS, useCareWait } from './careWait'
import { normalizeSnapshot } from '../ipc/normalize'
import { forkPrefsOf } from '../chats/fork'
import { buildSendContext } from '../chat/useAgentChat'
import { appStore, defaultPrefs, newChatId, patchPrefs, prefsOf, rememberCare, seedCare, selectedProvider, stricterPosture } from './app'

// an old chat is any id this view did not make itself; a new chat is one from newChatId()
const set = (defaultPosture: string | undefined, _old: string[] = []) => appStore.set(s => ({ ...s, prefs: {}, settings: { ...s.settings, defaultPosture } }))
afterEach(() => { setIpcForTests(undefined); vi.useRealTimers(); appStore.set(s => ({ ...s, prefs: {}, chats: [], settings: {}, providers: [] })) })
const mockIpc = () => { const invoke = vi.fn(async () => ({ ok: true })); setIpcForTests({ invoke: invoke as never }); return invoke }
const posture = (id: string) => prefsOf(appStore.get(), id).posture

describe('which word a chat shows', () => {
  it('a new chat follows the default; an old chat that is not read yet is never looser than Ask first', () => {
    set('skip_confirmations', ['old'])
    const fresh = newChatId()
    expect(posture(fresh)).toBe('skip_confirmations')
    expect(posture('old')).toBe('ask_first')
    set('read_only', ['old'])
    expect(posture('old')).toBe('read_only') // the default is stricter: it stays
    expect(posture(newChatId())).toBe('read_only')
  })
  it('typing in an old chat before it is read does not make it looser (the entry is made from what it shows)', () => {
    set('skip_confirmations', ['old'])
    patchPrefs('old', { draft: 'hello' })
    expect(posture('old')).toBe('ask_first')
  })
  it('Read only survives a restart: the chat comes back with its own choice whatever the default is', () => {
    set('skip_confirmations', ['old'])
    seedCare('old', { posture: 'read_only', providerId: 'p1', modelId: 'm1', effort: 'high' })
    expect(prefsOf(appStore.get(), 'old')).toMatchObject({ posture: 'read_only', providerId: 'p1', modelId: 'm1', effort: 'high', cared: true })
  })
  it('the default changed to Act freely: an old chat stays Ask first (what it was sent with), a new chat follows the default', () => {
    set('skip_confirmations', ['old'])
    seedCare('old', { posture: 'ask_first' })
    expect(posture('old')).toBe('ask_first')
    expect(posture(newChatId())).toBe('skip_confirmations')
  })
  it('an old chat whose core has nothing keeps the stricter fallback', () => {
    set('skip_confirmations', ['old'])
    seedCare('old', undefined)
    expect(posture('old')).toBe('ask_first')
    expect(prefsOf(appStore.get(), 'old').cared).toBe(true)
  })
  it('a choice made here before the answer came wins; reading it again changes nothing', () => {
    set('ask_first', ['old'])
    patchPrefs('old', { posture: 'skip_confirmations', cared: true })
    seedCare('old', { posture: 'read_only' })
    expect(posture('old')).toBe('skip_confirmations')
  })
  it('the same chat in the side panel and in the full page (two views read the same care) shows the same word', () => {
    set('skip_confirmations', ['old'])
    const snap = normalizeSnapshot({ chat: { id: 'old', title: 'Old', updatedAt: 1, state: 'done' }, messages: [], events: [], care: { posture: 'read_only', modelId: 'm1' } })!.snapshot
    seedCare('old', snap.care)
    const side = posture('old')
    appStore.set(s => ({ ...s, prefs: {} })) // the other view starts from nothing
    seedCare('old', snap.care)
    expect(posture('old')).toBe(side)
    expect(side).toBe('read_only')
  })
  it('what is sent is what the chip shows, before and after the choice is read; a fork keeps what the parent shows', () => {
    set('skip_confirmations', ['old'])
    expect(buildSendContext('old').posture).toBe(posture('old'))
    seedCare('old', { posture: 'read_only' })
    expect(buildSendContext('old').posture).toBe('read_only')
    expect(forkPrefsOf('old')).toMatchObject({ posture: 'read_only' })
  })
  it('the core\'s answer is checked at the edge: a damaged posture is not taken, short text only', () => {
    const bad = normalizeSnapshot({ chat: { id: 'c', title: 'C', updatedAt: 1, state: 'done' }, messages: [], events: [], care: { posture: 'anything' } })!.snapshot
    expect(bad.care).toBeUndefined()
    const ok = normalizeSnapshot({ chat: { id: 'c', title: 'C', updatedAt: 1, state: 'done' }, messages: [], events: [], care: { posture: 'ask_first', modelId: 'x'.repeat(300) } })!.snapshot
    expect(ok.care).toEqual({ posture: 'ask_first' })
  })
  it('stricterPosture orders the three words', () => {
    expect(stricterPosture('skip_confirmations', 'ask_first')).toBe('ask_first')
    expect(stricterPosture('ask_first', 'read_only')).toBe('read_only')
    expect(stricterPosture('skip_confirmations', 'skip_confirmations')).toBe('skip_confirmations')
    expect(defaultPrefs().posture).toBeTruthy()
  })
})

describe('the choice is written to the chat and the chips wait for it', () => {
  it('an explicit change writes posture, AI, model and level to the chat (chats.setCare)', () => {
    const invoke = mockIpc()
    set('ask_first', ['old'])
    patchPrefs('old', { posture: 'read_only', cared: true, providerId: 'p1', modelId: 'm1', effort: 'high' })
    rememberCare('old')
    expect(invoke).toHaveBeenCalledWith('chats.setCare', { chatId: 'old', posture: 'read_only', providerId: 'p1', modelId: 'm1', effort: 'high' })
  })
  it('picking a model and a thinking level writes it too', () => {
    const invoke = mockIpc()
    set('ask_first', ['old'])
    pickModel('old', { id: 'p1', kind: 'anthropic', model: 'm0', hasKey: true } as never, 'm1', 'low')
    expect(invoke).toHaveBeenCalledWith('chats.setCare', expect.objectContaining({ chatId: 'old', providerId: 'p1', modelId: 'm1', effort: 'low' }))
    pickEffort('old', { provider: { id: 'p1' } }, 'high', 'm1')
    expect(invoke).toHaveBeenCalledWith('chats.setCare', expect.objectContaining({ providerId: 'p1', effort: 'high' }))
  })
  it('an AI that is gone is not taken, and the chat uses the person\'s own default, never the first in the list', () => {
    set('ask_first', ['old'])
    appStore.set(s => ({ ...s, providers: [{ id: 'dear', kind: 'anthropic', model: 'big', hasKey: true }, { id: 'mine', kind: 'anthropic', model: 'small', hasKey: true }] as never, settings: { ...s.settings, defaultProviderId: 'mine' } }))
    seedCare('old', { posture: 'ask_first', providerId: 'retired', modelId: 'x', effort: 'high' })
    expect(prefsOf(appStore.get(), 'old').providerId).toBeUndefined()
    expect(selectedProvider(appStore.get(), 'old')!.id).toBe('mine')
    patchPrefs('gone', { providerId: 'retired' })
    expect(selectedProvider(appStore.get(), 'gone')!.id).toBe('mine')
  })
  it('a saved Act freely comes back as Act freely', () => {
    set('ask_first', ['old'])
    seedCare('old', { posture: 'skip_confirmations' })
    expect(posture('old')).toBe('skip_confirmations')
  })
  it('the chips draw nothing for an old chat until its choice is read, fade in with it, and show the fallback after 300 ms without an answer; a new chat shows at once', () => {
    vi.useFakeTimers()
    set('ask_first', ['old'])
    const a = renderHook(() => useCareWait('old'))
    expect(a.result.current).toBe('wait')
    act(() => { seedCare('old', { posture: 'read_only' }) })
    expect(a.result.current).toBe('in')
    act(() => { vi.advanceTimersByTime(500) })
    expect(a.result.current).toBeUndefined()
    appStore.set(s => ({ ...s, prefs: {} }))
    const b = renderHook(() => useCareWait('old'))
    expect(b.result.current).toBe('wait')
    act(() => { vi.advanceTimersByTime(CARE_WAIT_MS + 5) })
    expect(b.result.current).toBe('in') // the fallback fades in
    act(() => { vi.advanceTimersByTime(500) })
    expect(b.result.current).toBeUndefined()
    expect(renderHook(() => useCareWait(newChatId())).result.current).toBeUndefined()
    // a chip that stays mounted while the person switches from one old chat to another: the first frame of the new chat waits, it does not inherit the last chat's "late"
    appStore.set(s => ({ ...s, prefs: {} }))
    const c = renderHook(({ id }) => useCareWait(id), { initialProps: { id: 'old-1' } })
    act(() => { vi.advanceTimersByTime(CARE_WAIT_MS + 5) })
    expect(c.result.current).toBe('in')
    c.rerender({ id: 'old-2' })
    expect(c.result.current).toBe('wait')
  })
})

describe('which chats are new', () => {
  it('only an id this view made is new; any other id is old whether the chat list has loaded or not: an unknown chat never shows a looser word', () => {
    set('skip_confirmations')
    appStore.set(s => ({ ...s, chats: [] })) // the list has not loaded
    expect(posture('somebody-elses-chat')).toBe('ask_first')
    expect(posture(newChatId())).toBe('skip_confirmations')
  })
})

describe('the fade-in of a chip whose word has arrived', () => {
  it('plays from nothing on the agent\'s curve and length, only while it moves, and is cancelled when the state changes', async () => {
    const motion = await import('@browser/features/agent-ui/motion')
    const { useCareFade } = await import('./careWait')
    const play = vi.fn(() => ({ cancel: vi.fn() }))
    const el = { animate: play } as unknown as HTMLElement
    vi.spyOn(motion, 'moves').mockReturnValue(true)
    const h = renderHook(({ care }) => useCareFade({ current: el }, care), { initialProps: { care: 'wait' as 'wait' | 'in' | undefined } })
    expect(play).not.toHaveBeenCalled()
    h.rerender({ care: 'in' })
    expect(play).toHaveBeenCalledWith([{ opacity: 0 }, { opacity: 1 }], expect.objectContaining({ easing: motion.EZ }))
    vi.spyOn(motion, 'moves').mockReturnValue(false)
    play.mockClear()
    h.rerender({ care: undefined }); h.rerender({ care: 'in' })
    expect(play).not.toHaveBeenCalled() // reduced motion / Off
    vi.restoreAllMocks()
  })
})
