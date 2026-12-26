// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FC (U3-16): "Change model" on an error card opens the model switcher right there; it does not leave the chat for Settings. A used-up limit and a refused key still say what to do.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { forgetChoices } from '../features/model/modelChoice'
import { describeError, ErrorCard } from './ChatError'

let calls: string[] = []
beforeEach(() => {
  calls = []
  setRegistryForTests(buildRegistry({}))
  forgetChoices()
  setIpcForTests({
    invoke: (async (name: string, payload?: any) => {
      calls.push(name)
      if (name === 'providers.models') return payload?.choices ? { providerId: payload.providerId, current: 'claude-sonnet-5-5', source: 'live', models: [{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }] } : []
      if (name === 'acp.status') return { agents: [], engine: '', policy: { note: '' }, running: [] }
      return undefined
    }) as never,
  })
  appStore.set(s => ({ ...s, chatId: 'c1', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, prefs: {}, settings: { defaultProviderId: 'p1' } }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('error card: Change model', () => {
  it('opens the model switcher in place and does not open Settings', async () => {
    render(<ErrorCard view={describeError('the model provider is limiting requests')} onRetry={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Change model' }))
    expect(await screen.findByRole('dialog', { name: 'Choose a model' })).toBeInTheDocument()
    expect(await screen.findByRole('menuitemradio', { name: 'Claude Opus 5.5' })).toBeInTheDocument()
    expect(calls).not.toContain('shell.expand')
  })

  it('picking a model there is for this chat, and the card keeps its other button', async () => {
    render(<ErrorCard view={describeError('the model provider is limiting requests')} onRetry={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Change model' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude Opus 5.5' }))
    expect(appStore.get().prefs.c1?.modelId).toBe('claude-opus-5-5')
    expect(screen.getByRole('button', { name: /Try again/ })).toBeInTheDocument()
  })

  it('every kind of failure names its next step', () => {
    for (const raw of ['Cannot connect to API: connect ECONNREFUSED 127.0.0.1:7777', 'the model provider is overloaded or down', '401 Unauthorized: invalid x-api-key', 'context_length_exceeded', 'insufficient_quota']) {
      const v = describeError(raw)
      expect(v.actions.length, raw).toBeGreaterThan(0)
      expect(v.text, raw).toMatch(/\b(try|switch|replace|start|add|wait|check)\b/i)
    }
  })
})
