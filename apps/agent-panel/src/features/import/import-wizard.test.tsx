// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// "Import from your old browser" (ImportWizard + wizard-model): scan, profile and data-type choice, preview with honest app-bound counts, import into the current or a
// matching profile, Undo, extension install, the Safari export and Claude Code / Codex chat history, and the fallback to the older importer.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { BrowserDataImport, ImportSection } from './ImportSection'
import { normalizePreview, normalizeRun, normalizeScan, previewLine, resultLine } from './wizard-model'

const offers = (extra: Record<string, boolean> = {}) => ({ bookmarks: true, history: true, searchEngines: true, passwords: true, cookies: true, tabs: true, extensions: true, addresses: true, ...extra })
const SCAN = {
  platform: 'win32',
  browsers: [
    { browser: 'Chrome', family: 'chromium', sources: [{ id: 'c1', name: 'Work', email: 'me@work.test', offers: offers() }, { id: 'c2', name: 'Personal', offers: offers({ cookies: false }) }] },
    { browser: 'Firefox', family: 'firefox', sources: [{ id: 'f1', name: 'default-release', offers: offers({ extensions: false }) }] },
  ],
  profiles: [{ id: 'profile-personal', name: 'Personal' }, { id: 'profile-work', name: 'Work' }],
  activeProfileId: 'profile-personal',
  ai: { claudeCode: true, codex: false },
  notes: [],
}
const PREVIEW = (id: string) => ({
  source: { id, browser: 'Chrome', name: 'Work' },
  categories: {
    bookmarks: { count: 12, folders: 2, skipped: 1 }, history: { count: 300, skipped: 4 },
    searchEngines: { count: 1 }, passwords: { total: 40, readable: 3, appBound: 37, note: 'Chrome’s newer app-bound encryption...' },
    cookies: { total: 90, readable: 0, appBound: 90 }, tabs: { count: 9, pinned: 2, groups: 1 }, extensions: { count: 3, installable: 2, listed: 1 },
  },
})
const RUN = {
  batches: [{
    batchId: 'import-1', sourceId: 'c1', browser: 'Chrome', name: 'Work', profileId: 'profile-personal', profileName: 'Personal',
    results: [
      { category: 'bookmarks', status: 'imported', count: 12, skipped: 1 },
      { category: 'passwords', status: 'imported', count: 3, appBound: 37, message: '3 passwords saved to your Acira vault. 37 passwords use Chrome’s newer app-bound encryption. Windows only lets Chrome itself open them.' },
      { category: 'cookies', status: 'imported', count: 0, appBound: 90, message: 'No cookies were brought over. 90 cookies use Chrome’s newer app-bound encryption.' },
      { category: 'extensions', status: 'listed', count: 2, message: '2 extensions found. Install the ones you want from the list.', items: [{ id: 'a'.repeat(32), name: 'Page Notes', storeUrl: 'https://chromewebstore.google.com/detail/' + 'a'.repeat(32), installable: true }, { id: 'b'.repeat(32), name: 'Edge Only Tool', storeUrl: 'https://microsoftedge.microsoft.com/addons/detail/' + 'b'.repeat(32), installable: false }] },
    ],
  }],
}

let invoke: ReturnType<typeof vi.fn>
const hubCalls = () => invoke.mock.calls.filter((c) => c[0] === 'import.hub').map((c) => c[1])
function install(handler: (payload: any) => unknown) {
  invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'import.hub') return handler(payload)
    if (name === 'import.sources') return []
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
}
beforeEach(() => localStorage.clear())
afterEach(() => setIpcForTests(undefined))

const wizard = async () => screen.findByTestId('wizard')

describe('model', () => {
  it('treats a malformed scan, preview or run as unavailable instead of crashing', () => {
    expect(normalizeScan(undefined)).toBeUndefined()
    expect(normalizeScan({ ok: true })).toBeUndefined()
    expect(normalizeScan({ browsers: [{ browser: 'Chrome', sources: [{ id: 'x' }] }] })?.browsers).toEqual([])
    expect(normalizePreview({ source: {} })).toBeUndefined()
    expect(normalizeRun({})).toBeUndefined()
    expect(normalizeScan(SCAN)?.browsers[0]?.sources[0]?.offers.passwords).toBe(true)
  })
  it('says plainly what cannot be read', () => {
    expect(previewLine('passwords', { readable: 3, appBound: 37 })).toMatch(/3 passwords can be read, 37 more use the browser.s app-bound encryption and cannot/)
    expect(previewLine('tabs', { count: 9, pinned: 2, groups: 1 })).toBe('9 tabs, 2 pinned, 1 group')
    expect(resultLine({ category: 'bookmarks', status: 'imported', count: 5, skipped: 2, appBound: 0, message: '', items: [] })).toBe('5 imported, 2 skipped (already here or not web pages)')
    expect(resultLine({ category: 'history', status: 'failed', count: 0, skipped: 0, appBound: 0, message: '', items: [] })).toMatch(/did not work/)
  })
})

describe('ImportWizard', () => {
  it('falls back to the one-button importer when the shell does not answer import.hub', async () => {
    install(() => { throw new Error('Unknown request.') })
    render(<BrowserDataImport />)
    expect(await screen.findByText(/No other browser profile was found on this PC\./)).toBeTruthy()
    expect(screen.queryByTestId('wizard')).toBeNull()
  })

  it('lists browsers and profiles, checks the first browser, and offers only the data a chosen profile has', async () => {
    install((p) => (p.action === 'scan' ? SCAN : { ok: true }))
    render(<ImportSection />)
    await wizard()
    expect((screen.getByLabelText('Chrome Work') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('Chrome Personal') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('Firefox default-release') as HTMLInputElement).checked).toBe(false)
    // passwords and cookies are on by default, extensions are opt-in
    expect((screen.getByLabelText('Saved passwords') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('Signed-in sites (cookies)') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('Extensions') as HTMLInputElement).checked).toBe(false)
    // Firefox alone has no extension list: that choice is disabled
    fireEvent.click(screen.getByLabelText('All Chrome profiles'))
    fireEvent.click(screen.getByLabelText('Firefox default-release'))
    expect((screen.getByLabelText('Extensions') as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByText(/Nothing is read until you press Import/)).toBeTruthy()
  })

  it('previews each chosen profile with exact counts and the app-bound note, reading nothing else', async () => {
    install((p) => (p.action === 'scan' ? SCAN : p.action === 'preview' ? PREVIEW(p.sourceId) : { ok: true }))
    render(<ImportSection />)
    await wizard()
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    const preview = await screen.findByTestId('preview')
    expect(within(preview).getAllByText(/Chrome Work/).length).toBe(2)
    expect(within(preview).getAllByText(/3 passwords can be read, 37 more use/).length).toBe(2)
    expect(within(preview).getAllByText(/9 tabs, 2 pinned, 1 group/).length).toBe(2)
    expect(hubCalls().filter((p) => p.action === 'preview').map((p) => p.sourceId)).toEqual(['c1', 'c2'])
    expect(hubCalls().some((p) => p.action === 'run')).toBe(false)
  })

  it('imports the chosen data into the current profile, shows the honest results, and Undo reports back', async () => {
    install((p) => (p.action === 'scan' ? SCAN : p.action === 'run' ? RUN : p.action === 'undo' ? { undone: true, cookiesRemoved: 4, passwordsRemoved: 3 } : { ok: true }))
    render(<ImportSection />)
    await wizard()
    fireEvent.click(screen.getByLabelText('Open tabs, pinned tabs and tab groups'))
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    const results = await screen.findByTestId('results')
    expect(within(results).getByText(/37 passwords use Chrome.s newer app-bound encryption/)).toBeTruthy()
    expect(within(results).getByText(/No cookies were brought over/)).toBeTruthy()
    const run = hubCalls().find((p) => p.action === 'run')
    expect(run).toEqual({ action: 'run', sourceIds: ['c1', 'c2'], categories: ['bookmarks', 'history', 'searchEngines', 'passwords', 'cookies'], target: { mode: 'active' } })
    fireEvent.click(within(results).getByRole('button', { name: 'Undo this import' }))
    expect(await within(results).findByText(/Undone\. 4 cookies removed\. 3 passwords removed from your vault\./)).toBeTruthy()
    expect(hubCalls()).toContainEqual({ action: 'undo', batchId: 'import-1' })
    expect(within(results).getByText(/export a CSV from it/)).toBeTruthy()
  })

  it('imports into a matching profile or a chosen one when asked', async () => {
    install((p) => (p.action === 'scan' ? SCAN : p.action === 'run' ? RUN : { ok: true }))
    render(<ImportSection />)
    await wizard()
    fireEvent.change(screen.getByLabelText('Import into'), { target: { value: 'matching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    await screen.findByTestId('results')
    expect(hubCalls().find((p) => p.action === 'run').target).toEqual({ mode: 'matching' })
    fireEvent.change(screen.getByLabelText('Import into'), { target: { value: 'profile:profile-work' } })
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(hubCalls().filter((p) => p.action === 'run').length).toBe(2))
    expect(hubCalls().filter((p) => p.action === 'run')[1].target).toEqual({ mode: 'profile', profileId: 'profile-work' })
  })

  it('installs the chosen extensions through the shell and lists the rest with a link, never as an install', async () => {
    install((p) => (p.action === 'scan' ? SCAN : p.action === 'run' ? RUN : p.action === 'extensions.install' ? { results: p.ids.map((id: string) => ({ id, status: 'installed' })) } : { ok: true }))
    render(<ImportSection />)
    await wizard()
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    const ext = await screen.findByTestId('extensions')
    expect(within(ext).getByText('Edge Only Tool')).toBeTruthy()
    expect(within(ext).getByRole('link', { name: 'its page' }).getAttribute('href')).toMatch(/^https:\/\/microsoftedge\.microsoft\.com\//)
    expect(within(ext).queryByLabelText('Install Edge Only Tool')).toBeNull()
    fireEvent.click(within(ext).getByRole('button', { name: 'Install 1 selected' }))
    expect(await within(ext).findByText('Installed')).toBeTruthy()
    expect(hubCalls().find((p) => p.action === 'extensions.install')).toEqual({ action: 'extensions.install', ids: ['a'.repeat(32)] })
  })

  it('shows a calm problem line when the import fails, and keeps the choices', async () => {
    install((p) => { if (p.action === 'scan') return SCAN; if (p.action === 'run') throw new Error('An import is already running.'); return { ok: true } })
    render(<ImportSection />)
    await wizard()
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/already running/)
    expect((screen.getByLabelText('Chrome Work') as HTMLInputElement).checked).toBe(true)
  })

  it('imports a Safari export: choose, pick what to bring, import, move the file to the Recycle Bin', async () => {
    const pick = { token: 't'.repeat(32), name: 'Safari Export.zip', categories: { bookmarks: { count: 7 }, history: { count: 40 }, passwords: { file: true }, extensions: { count: 0 } }, note: '' }
    install((p) => (p.action === 'scan' ? SCAN : p.action === 'safari.pick' ? pick : p.action === 'safari.run' ? { batches: [{ batchId: 'import-s', sourceId: 'safari', browser: 'Safari', name: 'Safari Export.zip', profileName: 'Personal', results: [{ category: 'bookmarks', status: 'imported', count: 7, skipped: 0 }, { category: 'passwords', status: 'imported', count: 2, skipped: 0, message: '2 passwords saved to your Acira vault. The export file holds your passwords in plain text: delete it when you are done.' }] }], canTrash: true } : p.action === 'safari.trash' ? { fileTrashed: true } : { ok: true }))
    render(<ImportSection />)
    await wizard()
    fireEvent.click(screen.getByRole('button', { name: 'Choose the Safari export...' }))
    expect(await screen.findByText('Safari Export.zip')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Safari export: History'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Import' }).at(-1)!)
    expect((await screen.findAllByText(/plain text/)).length).toBeGreaterThan(0)
    expect(hubCalls().find((p) => p.action === 'safari.run')).toEqual({ action: 'safari.run', token: pick.token, categories: ['bookmarks', 'passwords'], target: { mode: 'active' } })
    fireEvent.click(screen.getByRole('button', { name: 'Move the export file to the Recycle Bin' }))
    expect(await screen.findByText('The export file is in the Recycle Bin.')).toBeTruthy()
  })

  it('imports Claude Code and Codex chats as read-only history, with Undo', async () => {
    const preview = { 'claude-code': { sessions: [{ messages: 4 }, { messages: 9 }], found: true }, codex: { sessions: [{ messages: 2 }], found: true } }
    install((p) => (p.action === 'scan' ? SCAN : p.action === 'ai.preview' ? preview : p.action === 'ai.run' ? { batchId: 'ai-1', created: 3, duplicates: 0, failed: 0 } : p.action === 'ai.undo' ? { removed: 3 } : { ok: true }))
    render(<ImportSection />)
    await wizard()
    fireEvent.click(screen.getByText(/Claude Code and Codex chats/))
    fireEvent.click(screen.getByRole('button', { name: 'Look for chats' }))
    expect(await screen.findByText(/2 chats/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Codex'))
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 chats' }))
    expect(await screen.findByText(/3 chats imported/)).toBeTruthy()
    expect(hubCalls().find((p) => p.action === 'ai.run')).toEqual({ action: 'ai.run', sources: ['claude-code'] })
    fireEvent.click(screen.getByRole('button', { name: 'Undo this import' }))
    expect(await screen.findByText('Removed.')).toBeTruthy()
    expect(hubCalls()).toContainEqual({ action: 'ai.undo', batchId: 'ai-1' })
  })

  it('with no other browser on this PC it still offers the Safari and chat-history paths', async () => {
    install((p) => (p.action === 'scan' ? { ...SCAN, browsers: [] } : { ok: true }))
    render(<ImportSection />)
    expect(await screen.findByText(/No other browser profile was found on this PC\. You can still bring/)).toBeTruthy()
    expect(screen.getByText('Safari (export file)')).toBeTruthy()
  })

  it('does not tell a Mac about the app-bound encryption of Chrome on Windows', async () => {
    const platform = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    try {
      install((p) => (p.action === 'scan' ? { ...SCAN, browsers: [] } : { ok: true }))
      render(<ImportSection />)
      const coverage = await screen.findByTestId('wizard-coverage')
      expect(coverage.textContent).toMatch(/Cannot come over: passwords and cookies that a browser seals/)
      expect(coverage.textContent).not.toMatch(/Windows|app-bound/)
    } finally { platform.mockRestore() }
  })

  it('says what comes over and what cannot, honestly, with or without another browser on this PC', async () => {
    install((p) => (p.action === 'scan' ? { ...SCAN, browsers: [] } : { ok: true }))
    const empty = render(<ImportSection />)
    const coverage = await screen.findByTestId('wizard-coverage')
    expect(coverage.textContent).toMatch(/Comes over: bookmarks, history and your default search engine/)
    expect(coverage.textContent).toMatch(/Cannot come over: passwords and cookies that a browser seals so that only it can open them.*app-bound encryption/)
    expect(coverage.textContent).toMatch(/export a CSV from that browser.*sign in once/)
    empty.unmount()
    install((p) => (p.action === 'scan' ? SCAN : { ok: true }))
    render(<ImportSection />)
    expect((await screen.findByTestId('wizard-coverage')).textContent).toMatch(/Cannot come over: passwords and cookies/)
  })
})
