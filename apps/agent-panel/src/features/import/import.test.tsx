// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Import and the first-run card on a fake IPC: browser data counts, the passwords CSV steps (preview, apply, trash), copy.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { feature } from './index'
import {
  ageText, applyText, browserResultText, EXPORT_GUIDES, EXPORT_SAFETY, foundText, guideFor, normalizeApply, normalizeBrowserResult, normalizeCsvPreview, normalizeFound, normalizeSources, previewText, willImport,
} from './model'
import { FirstRunImport, ImportSection } from './ImportSection'

let invoke: ReturnType<typeof vi.fn>
const GUIDE_SUMMARY = 'How to export your passwords from Chrome, Edge, Brave or Firefox'
const preview = { token: 't'.repeat(32), total: 6, new: 3, update: 1, same: 1, skipped: 1, name: 'Chrome Passwords.csv' }

beforeEach(() => {
  localStorage.clear()
  invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'import.sources') return [{ id: 's1', name: 'Chrome - Person 1' }, { id: 's2', name: 'Edge - Work' }]
    if (name === 'import.run') return { imported: 42, skipped: 5 }
    if (name === 'import.csv') {
      if (payload.step === 'preview') return preview
      if (payload.step === 'apply') return { added: 3, updated: 1, failed: 0 }
      if (payload.step === 'trash') return { fileTrashed: true }
      return { done: true }
    }
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => setIpcForTests(undefined))

describe('model', () => {
  it('normalizes sources, results and the CSV preview', () => {
    expect(normalizeSources([{ id: 'a', name: 'A' }, { id: 1 }, null])).toEqual([{ id: 'a', name: 'A' }])
    expect(normalizeSources({ sources: [{ id: 'a', name: 'A' }] })).toHaveLength(1)
    expect(normalizeSources('x')).toEqual([])
    expect(normalizeBrowserResult({ imported: 3, skipped: 1, failed: ['history'] })).toEqual({ imported: 3, skipped: 1, failed: ['history'] })
    expect(normalizeBrowserResult({ imported: -4, skipped: 'x' })).toEqual({ imported: 0, skipped: 0, failed: [] })
    expect(browserResultText({ imported: 1, skipped: 2, failed: ['history'] })).toContain('Could not read: history')
    expect(normalizeCsvPreview({ cancelled: true })).toEqual({ kind: 'cancelled' })
    expect(normalizeCsvPreview({ unreadable: 'This file is larger than 8 MB.' })).toEqual({ kind: 'error', message: 'This file is larger than 8 MB.' })
    expect(normalizeCsvPreview({ error: { code: 'locked', message: 'Unlock first.' } })).toEqual({ kind: 'error', message: 'Unlock first.' })
    expect(normalizeCsvPreview({})).toMatchObject({ kind: 'error' })
    const ok = normalizeCsvPreview(preview)
    expect(ok.kind === 'preview' && willImport(ok.preview)).toBe(4)
    expect(ok.kind === 'preview' && previewText(ok.preview)).toBe('Chrome Passwords.csv: 3 new, 1 changed, 1 already saved, 1 not usable.')
    expect(normalizeApply({ added: 3, updated: 1, failed: 2 }, { token: 't', name: 'x', total: 6, fresh: 3, update: 1, same: 1, skipped: 1 })).toEqual({ imported: 4, skipped: 4 })
    expect(applyText({ imported: 1, skipped: 0 })).toBe('Imported 1 password. Skipped 0 (already saved, or not usable).')
  })
})

describe('export guides', () => {
  it('cover Chrome, Edge, Brave and Firefox with an address, five steps and the default file name', () => {
    expect(EXPORT_GUIDES.map((g) => g.id)).toEqual(['chrome', 'edge', 'brave', 'firefox'])
    expect(EXPORT_GUIDES.map((g) => g.address)).toEqual(['chrome://password-manager/settings', 'edge://wallet/passwords', 'brave://settings/passwords', 'about:logins'])
    for (const g of EXPORT_GUIDES) {
      expect(g.steps).toHaveLength(5)
      expect(g.steps[0]).toContain('paste the address above')
      expect(g.steps.some((step) => /Windows/.test(step))).toBe(true) // the "confirm it is you" step
      expect(g.steps.some((step) => step.includes(g.fileName))).toBe(true)
      // the names the main process looks for in Downloads (vault-fill.cjs findExports)
      expect(g.fileName).toMatch(/^(?:(?:chrome|microsoft edge|brave) passwords|logins)\.csv$/i)
    }
    expect(guideFor('edge')?.name).toBe('Edge')
    expect(guideFor('nope')).toBeUndefined()
    expect(EXPORT_SAFETY.join(' ')).toMatch(/plain text/)
    expect(EXPORT_SAFETY.join(' ')).toMatch(/Recycle Bin/)
  })

  it('normalizes what was found in Downloads and words it', () => {
    expect(normalizeFound({ files: [{ name: 'Chrome Passwords.csv', browser: 'chrome', minutesAgo: 3, kb: 12 }, { name: 'x.exe' }, { nope: 1 }, null] })).toEqual([{ name: 'Chrome Passwords.csv', browser: 'chrome', minutesAgo: 3, kb: 12 }])
    expect(normalizeFound('x')).toEqual([])
    expect(normalizeFound({ files: Array.from({ length: 9 }, (_, i) => ({ name: `a${i}.csv` })) })).toHaveLength(5)
    expect(ageText(0)).toBe('just now')
    expect(ageText(1)).toBe('1 minute ago')
    expect(ageText(45)).toBe('45 minutes ago')
    expect(ageText(180)).toBe('3 hours ago')
    expect(ageText(60 * 24 * 5)).toBe('5 days ago')
    expect(foundText([])).toMatch(/No exported passwords file/)
    expect(foundText([{ name: 'Chrome Passwords.csv', browser: 'chrome', minutesAgo: 3, kb: 12 }])).toBe('Found Chrome Passwords.csv, saved 3 minutes ago. Choose it in the next window.')
    expect(foundText([{ name: 'a.csv', browser: 'chrome', minutesAgo: 1, kb: 1 }, { name: 'b.csv', browser: 'edge', minutesAgo: 9, kb: 1 }])).toMatch(/Found 2 files. The newest is a.csv, saved 1 minute ago/)
  })
})

describe('ImportSection', () => {
  it('registers Settings > Import and the first-run block', () => {
    expect(feature.settings).toMatchObject({ id: 'import', title: 'Import' })
    expect(feature.firstRun).toBe(FirstRunImport)
  })

  it('imports bookmarks and history from the chosen browser profile and shows counts', async () => {
    render(<ImportSection />)
    const select = (await screen.findByLabelText('Import from')) as HTMLSelectElement
    expect(select.options).toHaveLength(2)
    fireEvent.change(select, { target: { value: 's2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Import bookmarks, history and search engine' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Imported 42 bookmarks and history entries. Skipped 5')
    expect(invoke).toHaveBeenCalledWith('import.run', { sourceId: 's2' })
    // the browsers found are named, once each, whatever the profile names
    expect(screen.getByTestId('import-found-browsers')).toHaveTextContent('Found on this PC: Chrome, Edge.')
  })

  it('says which search engine came over, and which one Acira could not take', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'import.sources') return [{ id: 'op', name: 'Opera' }, { id: 'gx', name: 'Opera GX - Gamer' }, { id: 'v', name: 'Vivaldi - Vivaldi Main' }, { id: 'v2', name: 'Vivaldi - Profile 1' }]
      return { imported: 10, skipped: 1, settings: 2, searchEngine: 'duckduckgo' }
    })
    render(<ImportSection />)
    expect(await screen.findByTestId('import-found-browsers')).toHaveTextContent('Found on this PC: Opera, Opera GX, Vivaldi.')
    fireEvent.click(screen.getByRole('button', { name: 'Import bookmarks, history and search engine' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Imported 10 bookmarks and history entries. Skipped 1 (already here, or not web pages). Search engine set to DuckDuckGo, like the other browser.')
    invoke.mockImplementation(async (name: string) => (name === 'import.sources' ? [{ id: 'c', name: 'Comet - Default' }] : { imported: 3, skipped: 0, unsupportedSearchEngine: 'Perplexity' }))
    cleanup()
    render(<ImportSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Import bookmarks, history and search engine' }))
    expect(await screen.findByRole('status')).toHaveTextContent('The other browser searches with Perplexity, which Acira does not offer, so your search engine stays as it is.')
  })

  it('says so when no other browser is found', async () => {
    invoke.mockImplementation(async (name: string) => (name === 'import.sources' ? [] : { ok: true }))
    render(<ImportSection />)
    expect(await screen.findByText('No other browser profile was found on this PC.')).toBeInTheDocument()
  })

  it('walks the passwords file: preview counts, import, move the file to the Recycle Bin', async () => {
    render(<ImportSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Choose passwords file...' }))
    expect(await screen.findByTestId('csv-preview')).toHaveTextContent('3 new, 1 changed, 1 already saved, 1 not usable')
    expect(invoke).toHaveBeenCalledWith('import.csv', { step: 'preview' })
    fireEvent.click(screen.getByRole('button', { name: 'Import 4 passwords' }))
    expect(await screen.findByText('Imported 4 passwords. Skipped 2 (already saved, or not usable).')).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('import.csv', { step: 'apply', token: preview.token })
    expect(screen.getByText(/plain text/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Move the file to the Recycle Bin' }))
    expect(await screen.findByText(/The file is in the Recycle Bin/)).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('import.csv', { step: 'trash', token: preview.token })
  })

  it('cancel locks again; a cancelled file dialog and an unreadable file leave the start state', async () => {
    render(<ImportSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Choose passwords file...' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('import.csv', { step: 'done', token: preview.token }))
    expect(await screen.findByText('Nothing was imported.')).toBeInTheDocument()

    invoke.mockImplementation(async (name: string, payload?: any) => (name === 'import.csv' && payload.step === 'preview' ? { cancelled: true } : { ok: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Import another file' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose passwords file...' }))
    expect(await screen.findByRole('button', { name: 'Choose passwords file...' })).toBeInTheDocument()

    invoke.mockImplementation(async (name: string, payload?: any) => (name === 'import.csv' && payload.step === 'preview' ? { unreadable: 'This doesn’t look like a passwords file.' } : { ok: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose passwords file...' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This doesn’t look like a passwords file.')
  })

  it('a Windows Hello failure shows the reason and stays at the start', async () => {
    invoke.mockImplementation(async (name: string, payload?: any) => {
      if (name === 'import.csv' && payload.step === 'preview') throw new Error('Windows Hello was cancelled.')
      return { ok: true }
    })
    render(<ImportSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Choose passwords file...' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Windows Hello was cancelled.')
  })

  it('the guided export: pick a browser, see its exact steps and address, copy the address', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<ImportSection />)
    fireEvent.click(await screen.findByText(GUIDE_SUMMARY))
    expect(screen.getByTestId('export-address')).toHaveTextContent('chrome://password-manager/settings')
    expect(screen.getByRole('list', { name: 'Export from Chrome' }).querySelectorAll('li')).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }))
    expect(await screen.findByText(/Copied/)).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith('chrome://password-manager/settings')
    fireEvent.click(screen.getByRole('tab', { name: 'Firefox' }))
    expect(screen.getByRole('tab', { name: 'Firefox' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('export-address')).toHaveTextContent('about:logins')
    expect(screen.getByRole('list', { name: 'Export from Firefox' })).toHaveTextContent('Export Logins')
    expect(screen.getByRole('list', { name: 'About the file' })).toHaveTextContent('plain text')
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })

  it('a clipboard that refuses says how to copy by hand', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('denied') } }, configurable: true })
    render(<ImportSection />)
    fireEvent.click(await screen.findByText(GUIDE_SUMMARY))
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }))
    expect(await screen.findByText(/Select the address and press Ctrl\+C/)).toBeInTheDocument()
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })

  it('"I saved the file" looks in Downloads (names only) and tells which file to choose', async () => {
    invoke.mockImplementation(async (name: string, payload?: any) => {
      if (name === 'import.csv' && payload.step === 'find') return { files: [{ name: 'Microsoft Edge Passwords.csv', browser: 'edge', minutesAgo: 2, kb: 8 }] }
      if (name === 'import.sources') return []
      return { ok: true }
    })
    render(<ImportSection />)
    fireEvent.click(await screen.findByText(GUIDE_SUMMARY))
    fireEvent.click(screen.getByRole('button', { name: 'I saved the file: look in Downloads' }))
    expect(await screen.findByTestId('export-found')).toHaveTextContent('Found Microsoft Edge Passwords.csv, saved 2 minutes ago. Choose it in the next window.')
    expect(invoke).toHaveBeenCalledWith('import.csv', { step: 'find' })
    // nothing was previewed or imported by looking
    expect(invoke).not.toHaveBeenCalledWith('import.csv', { step: 'preview' })
  })

  it('"I saved the file" with a failing lookup says nothing was found', async () => {
    invoke.mockImplementation(async (name: string, payload?: any) => {
      if (name === 'import.csv' && payload.step === 'find') throw new Error('x')
      if (name === 'import.sources') return []
      return { ok: true }
    })
    render(<ImportSection />)
    fireEvent.click(await screen.findByText(GUIDE_SUMMARY))
    fireEvent.click(screen.getByRole('button', { name: 'I saved the file: look in Downloads' }))
    expect(await screen.findByTestId('export-found')).toHaveTextContent('No exported passwords file is in your Downloads folder yet')
  })

  it('the first-run card carries the same guide', async () => {
    render(<FirstRunImport />)
    expect(await screen.findByText(GUIDE_SUMMARY)).toBeInTheDocument()
  })

  it('"Add a card" opens the browser Passwords settings', async () => {
    render(<ImportSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add a card' }))
    expect(invoke).toHaveBeenCalledWith('open-link', { url: 'acira://passwords/cards' })
  })
})

describe('FirstRunImport', () => {
  it('offers "Bring your browser data" (not Chrome alone) and stays hidden after Not now', async () => {
    const { unmount } = render(<FirstRunImport />)
    const card = await screen.findByRole('region', { name: 'Bring your browser data' })
    expect(card).toHaveTextContent(/Chrome, Edge, Brave, Arc, Vivaldi, Opera, Opera GX, Comet, Dia, Aside or BrowserOS/)
    expect(card).toHaveTextContent(/Bookmarks, history and your search engine come over/)
    expect(await screen.findByRole('button', { name: 'Import bookmarks, history and search engine' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(screen.queryByRole('region', { name: 'Bring your browser data' })).toBeNull()
    unmount()
    render(<FirstRunImport />)
    expect(screen.queryByRole('region', { name: 'Bring your browser data' })).toBeNull()
  })
})
