// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DL3 (the team ruling, 12 Dec 2026): a plan card never says "asks before downloading files" when the engine will not ask. Under Ask first the default download row is lifted by the engine for an ordinary file of a
// site on the plan (policy/step-decide.ts), so the line says what happens; a download rule the plan or the person SET still reads "asks before downloading files".
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardRow, PermissionCard as Card, Rule } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { PermissionCard } from './PermissionCard'

const rule = (over: Partial<Rule>): Rule => ({ id: 'r', revision: 1, layer: 'task', scope: 'general', actionClass: 'read', decision: 'allow', locked: false, source: 'acira_default', createdAt: 0, ...over })
const row = (over: Partial<Rule>, extra: Partial<CardRow> = {}): CardRow => ({ rule: rule(over), provenance: 'acira_default', suggested: false, ...extra })
const card = (rows: CardRow[]): Card => ({ cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://www.w3.org'], profiles: [], hiddenDefaults: 0, state: 'draft', raisedBy: 'engine', rows })
const DEFAULT_DL = row({ id: 'dl', layer: 'default', actionClass: 'file_download', decision: 'ask' }, { source: 'default', label: 'Download a file' })
const TASK_DL = row({ id: 'dl2', scope: 'website', origin: 'https://www.w3.org', actionClass: 'file_download', decision: 'ask', source: 'from_message' }, { provenance: 'from_message', source: 'your_request', label: 'Download a file' })
const PAY = row({ id: 'pay', layer: 'default', actionClass: 'purchase', decision: 'ask' }, { source: 'default', label: 'Pay or buy' })

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ available: true, invoke: vi.fn(async () => undefined) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  appStore.set(s => ({ ...s, chatId: 'c1', settingsSection: undefined }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

const line = () => screen.getByTestId('card-collapsed')

describe('DL3: the plan card line says what the engine does with downloads', () => {
  it('the default download row (lifted by the engine for an ordinary file of a plan site) never reads "asks before downloading files"', () => {
    render(<PermissionCard card={card([DEFAULT_DL])} chatId="c1" interactive={false} />)
    expect(line().getAttribute('title')).toBe('Saves the ordinary files you ask for and asks before risky kinds')
    // RULED 25 Dec 2026 (review round, small d): said in the line's name as a sentence of its own, not as hidden text that starts with a comma
    expect(line()).toHaveAccessibleName('What it may do · 1 rule. Saves the ordinary files you ask for and asks before risky kinds')
    expect(line().getAttribute('aria-label')).not.toMatch(/downloading files/)
  })
  // RULED 25 Dec 2026 (review round, small d; read in the running app): "What it may do · 6 rules / , asks before opening new sites"
  it('nothing in the line starts with a comma, and what is on screen is only the count', () => {
    for (const rows of [[DEFAULT_DL], [DEFAULT_DL, PAY], [TASK_DL], [row({ id: 'r' }, { label: 'Read a page' })]]) {
      const { container, unmount } = render(<PermissionCard card={card(rows)} chatId="c1" interactive={false} />)
      const texts: string[] = []
      const w = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
      while (w.nextNode()) texts.push(w.currentNode.textContent!.trim())
      expect(texts.filter((t) => /^[,.;:]/.test(t))).toEqual([])
      expect(line().textContent).toBe(`What it may do · ${rows.length} rule${rows.length === 1 ? '' : 's'}`)
      expect(line().getAttribute('aria-label')).toMatch(/^What it may do · \d rules?\. [A-Z]/)
      unmount()
    }
  })
  it('with other asks the two are said together; the other asks keep their words', () => {
    render(<PermissionCard card={card([DEFAULT_DL, PAY])} chatId="c1" interactive={false} />)
    expect(line().getAttribute('title')).toBe('Asks before paying, saves the ordinary files you ask for and asks before risky kinds')
  })
  it('a download rule the plan or the person set (it asks) still says "asks before downloading files"', () => {
    render(<PermissionCard card={card([TASK_DL])} chatId="c1" interactive={false} />)
    expect(line().getAttribute('title')).toBe('Asks before downloading files')
  })
})
