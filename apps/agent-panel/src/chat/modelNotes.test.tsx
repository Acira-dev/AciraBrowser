// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// the founder, 26 Dec 2026, on the second message of a chat: "it gives like an error which says the model has changed and glitch, and then it continues". Nobody had changed anything. The line was drawn whenever what the
// chat works out as its AI moved (the settings arriving after the chat, a coding agent's status late for a moment, the chat's own choice read back) and whenever the name in an answer's receipt differed from the one before
// (the first answer of a coding agent does not know its model yet; a level or "unknown" counted as another model), and that one was pushed in above a message already on screen. Now: the person's own pick, or a message that
// really goes to another AI.
import { act, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, Receipt, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { noteSentWith, pickAgent, pickModel } from '../features/model/modelChoice'
import { setIpcForTests } from '../ipc/client'
import type { ProviderInfo } from '../ipc/types'
import { appStore, prefsOf, seedCare } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { Messages } from './Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const receipt = (provider: string): Receipt => ({ durationMs: 1000, steps: 0, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, leaves: { sites: [], pageRequests: 'not_measured', model: { provider, local: false, textItems: 1, textChars: 1, images: 0, imageBytes: 0 }, secrets: { toModel: 0, vaultToModel: 0, masked: 0, filledIntoSites: 0, crossProfileLeft: 0 } } } as unknown as Receipt)
const starts = (runId: string, at: number): RunEvent[] => [{ runId, chatId: 'c1', seq: 1, at, type: 'run.state', state: 'running' }]
const ends = (runId: string, model: string, at: number): RunEvent[] => [{ runId, chatId: 'c1', seq: 2, at: at + 10, type: 'receipt', receipt: receipt(model) }, { runId, chatId: 'c1', seq: 3, at: at + 20, type: 'run.state', state: 'done' }]
const over = (runId: string, model: string, at: number): RunEvent[] => [...starts(runId, at), ...ends(runId, model, at)]
const MSGS = [msg('u1', 'user', 'first'), msg('a1', 'assistant', 'One.'), msg('u2', 'user', 'second'), msg('a2', 'assistant', 'Two.')]
const ONE = MSGS.slice(0, 2)
const bind = () => runsStore.set(s => ({ ...s, runByMessage: { u1: 'r1', a1: 'r1', u2: 'r2', a2: 'r2' } }))
const show = (messages: UIMessage[]) => render(<Messages chatId="c1" messages={messages} streaming={false} onRunAgain={() => undefined} />)
const lines = (c: HTMLElement) => [...c.querySelectorAll('[data-testid="model-divider"]')].map(e => e.textContent)

const provider = (id: string, model: string): ProviderInfo => ({ id, kind: 'anthropic', model, label: id, hasKey: true } as unknown as ProviderInfo)
const SONNET = provider('p-sonnet', 'claude-sonnet-5-5'), OPUS = provider('p-opus', 'claude-opus-5-5')
const CLAUDE = { id: 'claude', name: 'Claude Code', models: [{ id: 'opus', name: 'Opus 5.5' }, { id: 'sonnet', name: 'Sonnet 5.5' }], currentModel: 'opus' }

const initial = appStore.get()
beforeEach(() => { setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never }); appStore.set(() => ({ ...initial, chatId: 'c1', providers: [SONNET, OPUS], providersLoaded: true, settings: {}, prefs: {} })) })
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined); appStore.set(() => initial) })

describe('nobody changed the AI: the thread says nothing', () => {
  it('the settings arrive after the chat (the default AI is known a moment later)', () => {
    ingestEvents(over('r1', 'anthropic/claude-opus-5-5', 1000)); bind()
    const { container } = show(ONE)
    act(() => appStore.set(s => ({ ...s, settingsLoaded: true, settings: { defaultProviderId: 'p-opus' } })))
    expect(lines(container)).toEqual([])
  })
  it('a chat\'s own choice is read back with the chat', () => {
    ingestEvents(over('r1', 'anthropic/claude-opus-5-5', 1000)); bind()
    const { container } = show(ONE)
    act(() => seedCare('c1', { posture: 'ask_first', providerId: 'p-opus' }))
    expect(lines(container)).toEqual([])
  })
  it('a coding agent\'s status is late or fails for a moment', () => {
    appStore.set(s => ({ ...s, codingAgent: CLAUDE }))
    ingestEvents(over('r1', 'Claude Code · Opus 5.5', 1000)); bind()
    const { container } = show(ONE)
    act(() => appStore.set(s => ({ ...s, codingAgent: undefined })))
    act(() => appStore.set(s => ({ ...s, codingAgent: CLAUDE })))
    expect(lines(container)).toEqual([])
  })
  it('the model the agent runs on anyway is picked by name', () => {
    appStore.set(s => ({ ...s, codingAgent: CLAUDE }))
    ingestEvents(over('r1', 'Claude Code · Opus 5.5', 1000)); bind()
    const { container } = show(ONE)
    act(() => pickAgent('c1', CLAUDE, 'opus'))
    expect(lines(container)).toEqual([])
  })
  it.each([
    ['the first answer did not know its model yet', 'Claude Code', 'Claude Code · Opus 5.5'],
    ['the second answer has a thinking level', 'Claude Code · Opus 5.5', 'Claude Code · Opus 5.5 · high'],
    ['Fast was switched on', 'Claude Code · Opus 5.5 · high', 'Claude Code · Opus 5.5 · high · fast'],
    ['a task stopped before it had a model', 'Claude Code · Opus 5.5', 'unknown/unknown'],
  ])('%s', (_why, first, second) => {
    ingestEvents([...over('r1', first, 1000), ...over('r2', second, 9000)]); bind()
    expect(lines(show(MSGS).container)).toEqual([])
  })
  it('and the message after one that never had a model is no change either', () => {
    ingestEvents([...over('r1', 'unknown/unknown', 1000), ...over('r2', 'Claude Code · Opus 5.5', 9000)]); bind()
    expect(lines(show(MSGS).container)).toEqual([])
  })
})

describe('the line never comes into a turn that is on screen', () => {
  it('a turn drawn while it worked keeps its shape when its answer names another AI', () => {
    ingestEvents([...over('r1', 'anthropic/claude-sonnet-5-5', 1000), ...starts('r2', 9000)]); bind()
    const { container } = show(MSGS)
    act(() => ingestEvents(ends('r2', 'anthropic/claude-opus-5-5', 9000)))
    expect(lines(container)).toEqual([])
  })
  it('a chat opened again tells it from the answers', () => {
    ingestEvents([...over('r1', 'anthropic/claude-sonnet-5-5', 1000), ...over('r2', 'anthropic/claude-opus-5-5', 9000)]); bind()
    expect(lines(show(MSGS).container)).toEqual(['Model changed to Opus 5.5'])
  })
  it('... and an agent on another model, without its level', () => {
    ingestEvents([...over('r1', 'Claude Code · Sonnet 5.5', 1000), ...over('r2', 'Claude Code · Opus 5.5 · high', 9000)]); bind()
    expect(lines(show(MSGS).container)).toEqual(['Model changed to Claude Code · Opus 5.5'])
  })
})

describe('the person\'s own pick is told once', () => {
  it('at once, under the last answer; another pick replaces the words; back to the AI that answered takes the line away', () => {
    ingestEvents(over('r1', 'anthropic/claude-sonnet-5-5', 1000)); bind()
    const { container } = show(ONE)
    act(() => pickModel('c1', OPUS, 'claude-opus-5-5'))
    expect(lines(container)).toHaveLength(1)
    expect(lines(container)[0]).toMatch(/^Model changed to .*Opus 5\.5/)
    act(() => pickModel('c1', OPUS, 'claude-haiku-5-5'))
    expect(lines(container)).toHaveLength(1)
    expect(lines(container)[0]).toMatch(/Haiku 5\.5/)
    act(() => pickModel('c1', SONNET, 'claude-sonnet-5-5'))
    expect(lines(container)).toEqual([])
  })
  it('a level alone is no other model', () => {
    ingestEvents(over('r1', 'anthropic/claude-sonnet-5-5', 1000)); bind()
    const { container } = show(ONE)
    act(() => pickModel('c1', SONNET, 'claude-sonnet-5-5', 'high'))
    expect(lines(container)).toEqual([])
  })
  it('before the first message there is nothing to tell', () => {
    const { container } = show([])
    act(() => pickModel('c1', OPUS, 'claude-opus-5-5'))
    expect(lines(container)).toEqual([])
  })
})

describe('a message that goes to another AI than the one before it', () => {
  const told = (id: string) => (prefsOf(appStore.get(), id).modelNotices ?? []).map(n => `${n.runId} ${n.label}`)
  const ran = (chatId: string, runId: string, at: number): RunEvent[] => over(runId, 'anthropic/claude-sonnet-5-5', at).map(e => ({ ...e, chatId }))
  it('the default was changed elsewhere: the line is there when the message goes, once', () => {
    noteSentWith('s1')
    ingestEvents(ran('s1', 'r11', 1000))
    appStore.set(s => ({ ...s, settings: { defaultProviderId: 'p-opus' } }))
    expect(told('s1')).toEqual([])
    noteSentWith('s1')
    expect(told('s1')).toHaveLength(1)
    expect(told('s1')[0]).toMatch(/^r11 .*Opus 5\.5/)
    ingestEvents(ran('s1', 'r12', 9000))
    noteSentWith('s1')
    expect(told('s1')).toHaveLength(1)
  })
  it('the same AI again says nothing, message after message', () => {
    for (const [i, r] of ['r21', 'r22', 'r23'].entries()) { noteSentWith('s2'); ingestEvents(ran('s2', r, 1000 * (i + 1))) }
    expect(told('s2')).toEqual([])
  })
  it('a pick told already is not told again by the message', () => {
    noteSentWith('s3'); ingestEvents(ran('s3', 'r31', 1000))
    pickModel('s3', OPUS, 'claude-opus-5-5')
    noteSentWith('s3')
    expect(told('s3')).toHaveLength(1)
  })
  it('a pick in the moment after Send never stands above that message: it is told with the next one', () => {
    noteSentWith('s4'); ingestEvents(ran('s4', 'r41', 1000))
    noteSentWith('s4') // out, its task has not started yet
    pickModel('s4', OPUS, 'claude-opus-5-5')
    expect(told('s4')).toEqual([])
    ingestEvents(ran('s4', 'r42', 9000))
    noteSentWith('s4')
    expect(told('s4')).toHaveLength(1)
    expect(told('s4')[0]).toMatch(/^r42 /)
  })
})
