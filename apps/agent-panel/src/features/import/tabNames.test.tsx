// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Import page: every button in the lists of browsers and password managers has an accessible name of its own (read from the
// attribute, so a tool that does not render the closed "how to export" folds still finds it).
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ImportSection } from './ImportSection'

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  invoke = vi.fn(async (name: string) => (name === 'import.sources' ? [] : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  localStorage.clear()
})
afterEach(() => setIpcForTests(undefined))

describe('Import page buttons', () => {
  it('each browser and password manager button names itself (aria-label = its visible name)', () => {
    const { container } = render(<ImportSection />)
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tablist"] button')]
    expect(tabs.length).toBeGreaterThanOrEqual(20)
    const unnamed = tabs.filter((b) => !b.getAttribute('aria-label')?.trim())
    expect(unnamed.map((b) => b.textContent)).toEqual([])
    for (const b of tabs) expect(b.getAttribute('aria-label')).toBe(b.textContent?.trim())
    // and no button of the page is without a name at all
    const nameless = [...container.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent || '').trim())
    expect(nameless).toHaveLength(0)
  })
})

describe('Import page words', () => {
  it('the empty-state sentence promises only what the page offers (a Safari export, a passwords file: no bookmarks-file button exists here)', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const en = JSON.parse(readFileSync(resolve(process.cwd(), '../../src/i18n/en.json'), 'utf8')) as Record<string, string>
    expect(en['pn.import.ImportWizard.noOtherBrowserProfileNoFile']).not.toMatch(/bookmarks file/i)
    expect(en['pn.import.ImportWizard.noOtherBrowserProfileNoFile']).toMatch(/Safari export or a passwords file/)
  })
})
