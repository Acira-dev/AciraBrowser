// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Safety > Export diagnostics: preview first, then Export through F's shell channels; cancelled and failed paths.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { createMockBridge, type MockBridge } from '../../ipc/mock'
import { FALLBACK_EXCLUDED, NEVER_INCLUDED, normalizeExport, normalizePreview } from './diagnostics'
import { SafetySettings } from './SafetySettings'

describe('diagnostics shapes', () => {
  it('normalizes the preview: plain text names, sizes, the zip name; refuses an unusable answer', () => {
    const p = normalizePreview({ ok: true, fileName: 'acira-diagnostics.zip', bytes: 2048, files: [{ name: 'manifest.json', bytes: 900 }, { name: '<img src=x>\u202E.log', bytes: 5 }, { bytes: 1 }, null], excluded: ['task text', '', 'chat messages'] })!
    expect(p.files.map(f => f.name)).toEqual(['manifest.json', '<img src=x>.log'])
    expect(p.bytes).toBe(2048)
    expect(p.excluded).toEqual(['task text', 'chat messages'])
    expect(normalizePreview({ ok: true, files: [{ name: 'a', bytes: 10 }, { name: 'b', bytes: 20 }] })).toMatchObject({ bytes: 30, fileName: 'acira-diagnostics.zip', excluded: FALLBACK_EXCLUDED })
    for (const bad of [null, 'x', { ok: false, files: [{ name: 'a', bytes: 1 }] }, { ok: true, files: [] }, { ok: true }]) expect(normalizePreview(bad), JSON.stringify(bad)).toBeNull()
  })

  it('normalizes the export: saved, cancelled (not an error), or a plain error', () => {
    expect(normalizeExport({ ok: true, path: 'C:/x/a.zip', files: 7, bytes: 48000 })).toEqual({ kind: 'saved', path: 'C:/x/a.zip', files: 7, bytes: 48000 })
    expect(normalizeExport({ canceled: true })).toEqual({ kind: 'canceled' })
    expect(normalizeExport({ ok: false, message: 'Too large to save.' })).toEqual({ kind: 'error', message: 'Too large to save.' })
    expect(normalizeExport(undefined)).toEqual({ kind: 'error', message: "Couldn’t export the diagnostics. Nothing was saved." })
  })
})

describe('Settings > Safety: Export diagnostics (mock backend)', () => {
  let bridge: MockBridge
  beforeEach(() => {
    bridge = createMockBridge({ speed: 25 })
    window.aciraAgent = bridge
    setIpcForTests(undefined)
  })
  afterEach(() => { delete window.aciraAgent; setIpcForTests(undefined) })
  const called = (name: string) => bridge.calls.filter(c => c.channel === `acira-agent:${name}`)

  it('shows the promise first and offers only "Review"; nothing is built until the person has seen the list', async () => {
    render(<SafetySettings />)
    const section = await screen.findByTestId('diagnostics-export')
    expect(section).toHaveTextContent('never uploaded')
    expect(section).toHaveTextContent(NEVER_INCLUDED)
    expect(within(section).queryByRole('button', { name: /Export/ })).toBeNull()
    expect(called('diagnostics.export')).toHaveLength(0)
    expect(called('diagnostics.preview')).toHaveLength(0)
  })

  it('Review shows the files with sizes and what is never included; Export then saves through the dialog', async () => {
    render(<SafetySettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Review what is included' }))
    const preview = await screen.findByTestId('diagnostics-preview')
    expect(preview).toHaveTextContent('acira-diagnostics-20261116-1730Z.zip: 7 files, about 47 KB.')
    const list = within(preview).getByRole('list', { name: 'Files in the zip' })
    expect(within(list).getAllByRole('listitem').map(li => li.textContent)).toContain('logs/agent.log35 KB')
    expect(preview).toHaveTextContent('No keys, passwords, page content or task text. Never included: task text and titles, chat messages')
    expect(called('diagnostics.export')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Export...' }))
    expect(await screen.findByTestId('diagnostics-done')).toHaveTextContent('Saved to C:/Users/you/Downloads/acira-diagnostics-20261116-1730Z.zip. Nothing was uploaded')
    expect(called('diagnostics.export')).toHaveLength(1)
    // Done goes back to the start
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.getByRole('button', { name: 'Review what is included' })).toBeInTheDocument()
  })

  it('Cancel on the preview goes back without exporting', async () => {
    render(<SafetySettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Review what is included' }))
    await screen.findByTestId('diagnostics-preview')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('diagnostics-preview')).toBeNull()
    expect(called('diagnostics.export')).toHaveLength(0)
  })
})

describe('Export diagnostics: cancelled and failed', () => {
  let invoke: ReturnType<typeof vi.fn>
  const preview = { ok: true, fileName: 'd.zip', bytes: 1000, files: [{ name: 'manifest.json', bytes: 1000 }], excluded: ['task text and titles'] }
  const install = (exporter: () => unknown, previewer: () => unknown = () => preview) => {
    invoke = vi.fn(async (name: string) => {
      if (name === 'diagnostics.preview') return previewer()
      if (name === 'diagnostics.export') return exporter()
      return null
    })
    setIpcForTests({ invoke: invoke as never })
  }
  afterEach(() => setIpcForTests(undefined))
  const open = async () => {
    render(<SafetySettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Review what is included' }))
    await screen.findByTestId('diagnostics-preview')
  }

  it('a cancelled Save dialog is not an error: it says nothing was exported and offers Export again', async () => {
    install(() => ({ canceled: true }))
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Export...' }))
    expect(await screen.findByText('Not saved. Nothing was exported.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    install(() => ({ ok: true, path: 'C:/x/d.zip', files: 1, bytes: 1000 }))
    fireEvent.click(screen.getByRole('button', { name: 'Export...' }))
    expect(await screen.findByTestId('diagnostics-done')).toBeInTheDocument()
  })

  it('the shell refusing the export (too large, no permission) shows its plain message and can be retried', async () => {
    install(() => ({ ok: false, message: 'The file is too large to save.' }))
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Export...' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The file is too large to save.')
    install(() => ({ ok: true, path: 'C:/x/d.zip' }))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('diagnostics-done')).toBeInTheDocument()
  })

  it('a rejected channel (older shell) or a thrown error says nothing was saved', async () => {
    install(() => { throw new Error('Channel not allowed') })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Export...' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Channel not allowed')
    expect(screen.queryByTestId('diagnostics-done')).toBeNull()
  })

  it('a preview that cannot be made says so, exports nothing and offers Try again', async () => {
    install(() => ({ ok: true }), () => { throw new Error('nope') })
    render(<SafetySettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Review what is included' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn’t prepare the list of what would be included. Nothing was exported.")
    expect(screen.queryByRole('button', { name: 'Export...' })).toBeNull()
    install(() => ({ ok: true }), () => preview)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('diagnostics-preview')).toBeInTheDocument()
    expect(invoke.mock.calls.filter(c => c[0] === 'diagnostics.export')).toHaveLength(0)
  })

  it('the button cannot be pressed twice while the dialog is open', async () => {
    let finish: (v: unknown) => void = () => undefined
    install(() => new Promise(r => { finish = r }))
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Export...' }))
    expect(await screen.findByText(/Choose where to save/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Export...' })).toBeNull()
    finish({ canceled: true })
    await waitFor(() => expect(screen.getByText('Not saved. Nothing was exported.')).toBeInTheDocument())
    expect(invoke.mock.calls.filter(c => c[0] === 'diagnostics.export')).toHaveLength(1)
  })
})
