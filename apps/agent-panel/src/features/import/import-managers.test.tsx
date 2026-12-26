// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Import from password managers and the honest note about sessions: guides for every manager, 2FA counts in the preview, no cookie import promised.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { FirstRunImport, ImportSection } from './ImportSection'
import { applyText, FILE_TYPES_NOTE, MANAGER_GUIDES, managerGuideFor, normalizeApply, normalizeCsvPreview, previewText, SESSIONS_NOTE } from './model'

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  invoke = vi.fn(async (name: string) => (name === 'import.sources' ? [{ id: 'abc', name: 'Chrome - Person 1' }] : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  localStorage.clear()
})
afterEach(() => setIpcForTests(undefined))

describe('manager guides and 2FA counts', () => {
  it('cover 1Password, Bitwarden, Proton Pass, Dashlane, LastPass, Apple Passwords, NordPass and KeePassXC, each saying honestly whether 2FA keys are in the file', () => {
    expect(MANAGER_GUIDES.map((g) => g.name)).toEqual(['1Password', 'Bitwarden', 'Proton Pass', 'Dashlane', 'LastPass', 'Apple Passwords', 'NordPass', 'KeePassXC'])
    for (const g of MANAGER_GUIDES) expect(g.steps.length).toBeGreaterThanOrEqual(3)
    expect(managerGuideFor('nordpass')?.twoFactor).toBe('no')
    expect(managerGuideFor('apple')?.steps.join(' ')).toMatch(/Mac/)
    expect(managerGuideFor('nope')).toBeUndefined()
  })
  it('1Password points at the .1pux export and Bitwarden at the unencrypted .json (a .csv still works for both), and the file chooser says what it takes', () => {
    const onePassword = managerGuideFor('onepassword')!.steps.join(' ')
    expect(onePassword).toContain('1Password Unencrypted Export (.1pux)')
    expect(onePassword).toMatch(/File, then Export/)
    expect(onePassword).toMatch(/CSV works too/)
    const bitwarden = managerGuideFor('bitwarden')!.steps.join(' ')
    expect(bitwarden).toContain('Export vault')
    expect(bitwarden).toMatch(/\.json format \(a \.csv works too\)/)
    expect(bitwarden).toMatch(/Do not pick “Encrypted \.json”/)
    expect(FILE_TYPES_NOTE).toMatch(/\.csv.*\.json.*\.1pux/)
  })
  it('the preview and the result mention 2FA keys only when the file has some', () => {
    const base = { token: 't'.repeat(32), name: 'x.csv', total: 5, new: 3, update: 1, same: 1, skipped: 0 }
    const plain = normalizeCsvPreview(base)
    expect(plain.kind === 'preview' && previewText(plain.preview)).toBe('x.csv: 3 new, 1 changed, 1 already saved, 0 not usable.')
    const withKeys = normalizeCsvPreview({ ...base, withTotp: 2 })
    expect(withKeys.kind === 'preview' && previewText(withKeys.preview)).toContain('2 come with a 2FA key')
    expect(applyText(normalizeApply({ added: 3, updated: 1, withTotp: 2 }, (withKeys as any).preview))).toContain('2 came with a 2FA key.')
    expect(applyText({ imported: 1, skipped: 0 })).toBe('Imported 1 password. Skipped 0 (already saved, or not usable).')
  })
  it('says plainly that cookies and signed-in sessions cannot be imported on Windows', () => {
    expect(SESSIONS_NOTE).toMatch(/cookies and signed-in sessions/)
    expect(SESSIONS_NOTE).toMatch(/Chrome 127/)
    expect(SESSIONS_NOTE).toMatch(/sign in once/)
  })
})

describe('import screens', () => {
  it('Settings > Import: the sessions note, the coverage line and a manager guide with its steps', async () => {
    render(<ImportSection />)
    expect(await screen.findByTestId('import-sessions-note')).toHaveTextContent(/cookies and signed-in sessions/)
    expect(screen.getByTestId('import-coverage')).toHaveTextContent(/bookmarks, history and your default search engine/)
    fireEvent.click(screen.getByText(/Coming from a password manager\?/))
    expect(screen.getByRole('list', { name: 'Export from 1Password' }).querySelectorAll('li').length).toBeGreaterThanOrEqual(3)
    fireEvent.click(screen.getByRole('tab', { name: 'Bitwarden' }))
    expect(screen.getByRole('tab', { name: 'Bitwarden' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('list', { name: 'Export from Bitwarden' })).toHaveTextContent('Export vault')
    expect(screen.getByTestId('manager-2fa')).toHaveTextContent(/includes your 2FA keys/)
    fireEvent.click(screen.getByRole('tab', { name: 'NordPass' }))
    expect(screen.getByTestId('manager-2fa')).toHaveTextContent(/no 2FA keys/)
  })
  it('Settings > Import: the 1Password guide names the .1pux export and the chooser lists .csv, .json and .1pux', async () => {
    render(<ImportSection />)
    expect(await screen.findByTestId('import-file-types')).toHaveTextContent('The file chooser takes .csv files, an unencrypted Bitwarden .json file and a 1Password .1pux file.')
    fireEvent.click(screen.getByText(/Coming from a password manager\?/))
    expect(screen.getByRole('list', { name: 'Export from 1Password' })).toHaveTextContent('1Password Unencrypted Export (.1pux)')
    fireEvent.click(screen.getByRole('tab', { name: 'Bitwarden' }))
    expect(screen.getByRole('list', { name: 'Export from Bitwarden' })).toHaveTextContent('.json format')
  })
  it('the first-run card carries the same note and guides', async () => {
    render(<FirstRunImport />)
    const card = await screen.findByRole('region', { name: 'Bring your browser data' })
    expect(within(card).getByTestId('import-sessions-note')).toBeInTheDocument()
    expect(within(card).getByText(/Coming from a password manager\?/)).toBeInTheDocument()
  })
})
