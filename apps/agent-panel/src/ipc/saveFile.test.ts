// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// HI-1: "Save file" goes through the shell's Save dialog and reports what really happened (the panel's downloads are blocked, so a download link says nothing true).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveAudit } from '../run/audit'
import { saveText } from '../chat/ResultTable'
import { appStore } from '../state/app'
import { setIpcForTests } from './client'
import { saveFileViaShell, saveMessage } from './saveFile'

let invoke: ReturnType<typeof vi.fn>
const make = (impl: (name: string, payload?: any) => unknown) => {
  invoke = vi.fn(async (name: string, payload?: any) => impl(name, payload))
  setIpcForTests({ invoke: invoke as never })
}
beforeEach(() => appStore.set(s => ({ ...s, toast: undefined })))
afterEach(() => setIpcForTests(undefined))

describe('saveFileViaShell', () => {
  it('saved, cancelled and failed are different answers', async () => {
    make(() => ({ ok: true, path: 'C:\\Users\\me\\Downloads\\a.json' }))
    expect(await saveFileViaShell('a.json', 'application/json', '{}')).toEqual({ kind: 'saved', path: 'C:\\Users\\me\\Downloads\\a.json' })
    make(() => ({ canceled: true }))
    expect(await saveFileViaShell('a.json', 'application/json', '{}')).toEqual({ kind: 'cancelled' })
    make(() => { throw new Error('Error invoking remote method \'acira-agent:files.saveAs\': Error: no_user_activation: Save files with a click') })
    expect(await saveFileViaShell('a.json', 'application/json', '{}')).toEqual({ kind: 'failed', reason: 'Click Save to choose where it goes.' })
    make(() => { throw new Error('Channel not allowed: files.saveAs') })
    expect((await saveFileViaShell('a.json', 'application/json', '{}')).kind).toBe('failed')
    expect(saveMessage({ kind: 'cancelled' }, 'a.json')).toBeUndefined()
    expect(saveMessage({ kind: 'failed', reason: 'Disk full.' }, 'a.json')).toBe("Couldn’t save a.json. Disk full.")
  })
})

describe('Save file in the Activity sheet', () => {
  it('writes through files.saveAs with the redacted log and says "Saved" only when it was', async () => {
    make((name) => (name === 'audit.export' ? { version: 1, chats: [] } : { ok: true, path: 'C:\\x\\acira-activity-r1.json' }))
    expect(await saveAudit('r1')).toBe(true)
    const call = invoke.mock.calls.find(c => c[0] === 'files.saveAs')!
    expect(call[1]).toMatchObject({ suggestedName: 'acira-activity-r1.json', mediaType: 'application/json' })
    expect(JSON.parse(call[1].content)).toEqual({ version: 1, chats: [] })
    expect(appStore.get().toast?.text).toBe('Saved the activity log.')
  })

  it('a refused save shows the real reason, never "Saved"', async () => {
    make((name) => { if (name === 'audit.export') return { version: 1 }; throw new Error('Channel not allowed: files.saveAs') })
    expect(await saveAudit('r1')).toBe(false)
    expect(appStore.get().toast?.text).toMatch(/^Couldn’t save acira-activity-r1\.json\./)
    expect(appStore.get().toast?.text).not.toMatch(/^Saved/)
  })

  it('a cancelled dialog is silent', async () => {
    make((name) => (name === 'audit.export' ? { version: 1 } : { canceled: true }))
    expect(await saveAudit('r1')).toBe(false)
    expect(appStore.get().toast).toBeUndefined()
  })

  it('an export that cannot be read says so and opens no dialog', async () => {
    make((name) => { if (name === 'audit.export') throw new Error('boom'); return { ok: true } })
    expect(await saveAudit('r1')).toBe(false)
    expect(invoke.mock.calls.some(c => c[0] === 'files.saveAs')).toBe(false)
    expect(appStore.get().toast?.text).toBe("Couldn’t read the activity log.")
  })
})

describe('Save CSV of a table', () => {
  it('has no fake download fallback: a failure is reported as one', async () => {
    make(() => { throw new Error('Channel not allowed') })
    const created = vi.fn(() => 'blob:x')
    Object.assign(URL, { createObjectURL: created })
    expect(await saveText('table.csv', 'text/csv', 'a,b')).toBe(false)
    expect(created).not.toHaveBeenCalled()
    expect(appStore.get().toast?.text).toMatch(/^Couldn’t save table\.csv\./)
  })
})
