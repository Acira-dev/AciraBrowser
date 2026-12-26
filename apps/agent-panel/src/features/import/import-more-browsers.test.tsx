// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// More browsers as import sources: guided password-export steps for Comet, Dia, Aside, Opera, Opera GX, Vivaldi, Arc and BrowserOS (kept apart
// from the four-browser EXPORT_GUIDES), the search-engine words of the result, the found-browsers line and the honest sessions note.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { FirstRunImport, ImportSection } from './ImportSection'
import { browserResultText, EXPORT_GUIDES, foundBrowsers, foundBrowsersText, IMPORT_COVERAGE, MORE_BROWSER_GUIDES, MORE_GUIDES_SUMMARY, moreGuideFor, normalizeBrowserResult, SESSIONS_NOTE } from './model'

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  localStorage.clear()
  invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'import.sources') return [{ id: 'op', name: 'Opera' }, { id: 'gx', name: 'Opera GX - Gamer' }]
    if (name === 'import.csv' && payload.step === 'find') return { files: [{ name: 'Opera GX Passwords.csv', browser: 'opera gx', minutesAgo: 1, kb: 3 }] }
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => setIpcForTests(undefined))

describe('more-browser guides (model)', () => {
  it('cover the eight browsers, leave the original four untouched, and give a page address only where it is known', () => {
    expect(MORE_BROWSER_GUIDES.map((g) => g.name)).toEqual(['Comet', 'Dia', 'Aside', 'Opera', 'Opera GX', 'Vivaldi', 'Arc', 'BrowserOS'])
    expect(EXPORT_GUIDES.map((g) => g.id)).toEqual(['chrome', 'edge', 'brave', 'firefox'])
    const addresses = Object.fromEntries(MORE_BROWSER_GUIDES.map((g) => [g.id, g.address]))
    expect(addresses).toEqual({ comet: undefined, dia: undefined, aside: undefined, opera: 'opera://settings/passwords', operagx: 'opera://settings/passwords', vivaldi: 'vivaldi://settings/passwords', arc: 'arc://settings/passwords', browseros: undefined })
    for (const g of MORE_BROWSER_GUIDES) {
      expect(g.steps).toHaveLength(5)
      expect(g.steps.some((step) => /Windows/.test(step))).toBe(true) // "confirm it is you"
      expect(g.steps.some((step) => step.includes(g.fileName))).toBe(true)
      expect(g.fileName).toMatch(/^[\w ]+ Passwords\.csv$/)
      // without a known address the first step sends people to Settings; with one it says to paste it
      expect(g.steps[0]).toMatch(g.address ? /paste the address above/ : /Settings.*“passwords”/)
    }
    expect(moreGuideFor('operagx')?.name).toBe('Opera GX')
    expect(moreGuideFor('chrome')).toBeUndefined()
  })

  it('words the search engine the import applied, the one Acira cannot take, and nothing when the profile had none', () => {
    const base = { imported: 5, skipped: 1, failed: [] as string[] }
    expect(browserResultText({ ...base, searchEngine: 'bing' })).toBe('Imported 5 bookmarks and history entries. Skipped 1 (already here, or not web pages). Search engine set to Bing, like the other browser.')
    expect(browserResultText({ ...base, unsupportedSearchEngine: 'Perplexity' })).toContain('searches with Perplexity, which Acira does not offer, so your search engine stays as it is.')
    expect(browserResultText(base)).toBe('Imported 5 bookmarks and history entries. Skipped 1 (already here, or not web pages).')
    expect(browserResultText({ ...base, searchEngine: 'google', failed: ['search engine'] })).toMatch(/Search engine set to Google.* Could not read: search engine\.$/)
    // only the three engines Acira offers are accepted; counts stay numbers
    expect(normalizeBrowserResult({ imported: 1, skipped: 0, settings: 2, searchEngine: 'duckduckgo' })).toEqual({ imported: 1, skipped: 0, failed: [], settings: 2, searchEngine: 'duckduckgo' })
    expect(normalizeBrowserResult({ imported: 1, searchEngine: 'ecosia', unsupportedSearchEngine: '  Ecosia  ' })).toEqual({ imported: 1, skipped: 0, failed: [], unsupportedSearchEngine: 'Ecosia' })
    expect(normalizeBrowserResult({ searchEngine: '__proto__', settings: -3 })).toEqual({ imported: 0, skipped: 0, failed: [] })
  })

  it('names the browsers behind the sources once each, in the order found', () => {
    expect(foundBrowsers([{ id: '1', name: 'Chrome - Person 1' }, { id: '2', name: 'Opera' }, { id: '3', name: 'Chrome - Work' }, { id: '4', name: 'Opera GX - Gamer' }])).toEqual(['Chrome', 'Opera', 'Opera GX'])
    expect(foundBrowsers([])).toEqual([])
    expect(foundBrowsersText(['Vivaldi', 'Comet'])).toBe('Found on this PC: Vivaldi, Comet.')
  })

  it('keeps the honest coverage and sessions notes, now with the search engine and the new browsers', () => {
    expect(IMPORT_COVERAGE).toMatch(/bookmarks, history and your default search engine/)
    expect(IMPORT_COVERAGE).toMatch(/Google, DuckDuckGo or Bing/)
    expect(SESSIONS_NOTE).toMatch(/cookies and signed-in sessions/)
    expect(SESSIONS_NOTE).toMatch(/Chrome 127/)
    expect(SESSIONS_NOTE).toMatch(/Opera, Vivaldi, Comet, Dia, Aside, Arc and BrowserOS/)
  })
})

describe('more-browser guides (screens)', () => {
  it('Settings > Import: the helper opens with its summary, shows a copyable address for Opera and the Settings route for Comet', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<ImportSection />)
    fireEvent.click(await screen.findByText(MORE_GUIDES_SUMMARY))
    // the first tab (Comet) has no known page address
    expect(screen.getByTestId('more-export-no-address')).toHaveTextContent('Comet has no page address to paste here')
    expect(screen.getByRole('list', { name: 'Export from Comet' }).querySelectorAll('li')).toHaveLength(5)
    fireEvent.click(screen.getByRole('tab', { name: 'Opera GX' }))
    expect(screen.getByRole('tab', { name: 'Opera GX' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('more-export-address')).toHaveTextContent('opera://settings/passwords')
    expect(screen.getByRole('list', { name: 'Export from Opera GX' })).toHaveTextContent('Opera GX Passwords.csv')
    fireEvent.click(screen.getByRole('button', { name: 'Copy page address' }))
    expect(await screen.findByText(/Copied/)).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith('opera://settings/passwords')
    fireEvent.click(screen.getByRole('tab', { name: 'Vivaldi' }))
    expect(screen.getByTestId('more-export-address')).toHaveTextContent('vivaldi://settings/passwords')
    expect(screen.queryByText(/Copied/)).toBeNull() // switching tabs clears the "Copied" note
    fireEvent.click(screen.getByRole('tab', { name: 'BrowserOS' }))
    expect(screen.queryByTestId('more-export-address')).toBeNull()
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })

  it('does not disturb the four-browser guide: its summary, address, tabs and Copy button are still the only ones of their kind', async () => {
    render(<ImportSection />)
    fireEvent.click(await screen.findByText('How to export your passwords from Chrome, Edge, Brave or Firefox'))
    expect(screen.getByTestId('export-address')).toHaveTextContent('chrome://password-manager/settings')
    expect(screen.getAllByRole('button', { name: 'Copy address' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'I saved the file: look in Downloads' })).toHaveLength(1)
    expect(screen.getByRole('tab', { name: 'Firefox' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Edge' })).toBeInTheDocument()
  })

  it('"Look in Downloads" reads names only and says which file to choose', async () => {
    render(<ImportSection />)
    fireEvent.click(await screen.findByText(MORE_GUIDES_SUMMARY))
    fireEvent.click(screen.getByRole('button', { name: 'Look in Downloads for the file' }))
    expect(await screen.findByTestId('more-export-found')).toHaveTextContent('Found Opera GX Passwords.csv, saved 1 minute ago. Choose it in the next window.')
    expect(invoke).toHaveBeenCalledWith('import.csv', { step: 'find' })
    expect(invoke).not.toHaveBeenCalledWith('import.csv', { step: 'preview' })
    expect(MORE_GUIDES_SUMMARY).toMatch(/Comet, Dia, Aside, Opera, Opera GX, Vivaldi, Arc, BrowserOS/)
  })

  it('the first-run card carries the new guide, the found browsers and the sessions note', async () => {
    render(<FirstRunImport />)
    const card = await screen.findByRole('region', { name: 'Bring your browser data' })
    expect(within(card).getByText(MORE_GUIDES_SUMMARY)).toBeInTheDocument()
    expect(await within(card).findByTestId('import-found-browsers')).toHaveTextContent('Found on this PC: Opera, Opera GX.')
    expect(within(card).getByTestId('import-sessions-note')).toHaveTextContent(/cookies and signed-in sessions/)
  })
})
