// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (the real-AI tester, live61, 24 s: "the plan card goes -283 while a new div arrives +295, one frame apart"): when a newer draft card replaces the open one, the old card becomes 'superseded' and draws nothing.
// The card kept a local copy of the card it was given and refreshed it in an effect, so the first committed frame still drew the OLD card (273 px) beside the new one (+295 px for one frame, then -283): the thread
// jumped away and back. The copy is now refreshed while rendering: not one committed frame draws the old card again.
import { act, render } from '@testing-library/react'
import { Profiler, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { PermissionCard } from './PermissionCard'

const plan = (state: Card['state'], over: Partial<Card> = {}): Card => ({ cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://amazon.com'], profiles: [], hiddenDefaults: 4, state, raisedBy: 'engine', rows: [], ...over } as unknown as Card)
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ available: true, invoke: vi.fn(async () => undefined) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as IpcClient)
  appStore.set(s => ({ ...s, chatId: 'c1' }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

/** What the card drew at every commit (the Profiler reports once per committed frame, after the DOM was changed). */
function frames(ui: (c: Card) => ReactElement, first: Card, next: Card): string[] {
  const seen: string[] = []
  const wrap = (c: Card) => <Profiler id="p" onRender={() => { seen.push(document.querySelector('section.ap-pc') ? 'card' : document.querySelector('[data-testid="card-applied"]') ? 'line' : 'nothing') }}>{ui(c)}</Profiler>
  const r = render(wrap(first))
  seen.length = 0
  act(() => { r.rerender(wrap(next)) })
  return seen
}

describe('DSNB13c: a card that is replaced is never drawn again in a committed frame', () => {
  it('draft -> superseded: not one frame draws the old card', () => {
    const seen = frames(c => <PermissionCard card={c} chatId="c1" interactive />, plan('draft'), plan('superseded'))
    expect(seen.length).toBeGreaterThan(0)
    expect(seen).not.toContain('card')
    expect(document.querySelector('section.ap-pc')).toBeNull()
  })

  it('draft -> applied: the first frame already is the one quiet line', () => {
    const seen = frames(c => <PermissionCard card={c} chatId="c1" interactive />, plan('draft'), plan('applied', { revision: 2 }))
    expect(seen).not.toContain('card')
    expect(seen[0]).toBe('line')
  })

  it('a newer revision of the same open card is drawn in the first frame (the new sites are not one frame late)', () => {
    const seen: string[] = []
    const wrap = (c: Card) => <Profiler id="p" onRender={() => { seen.push(document.querySelector('.au-plan')?.getAttribute('data-revision') ?? '-') }}><PermissionCard card={c} chatId="c1" interactive /></Profiler>
    const r = render(wrap(plan('draft')))
    seen.length = 0
    act(() => { r.rerender(wrap(plan('draft', { revision: 2, sites: ['https://amazon.com', 'https://target.com'] }))) })
    expect(seen).not.toContain('1')
    expect(seen[0]).toBe('2')
  })
})
