// SPDX-License-Identifier: AGPL-3.0-only
// A2 / AC-12: the native file dialog an upload-looking click would open is intercepted only around that click, and always switched off.
import { afterEach, describe, expect, test } from 'vitest'
import { armFileChooser, freshFileChooser, looksLikeUploadControl, FILE_CHOOSER_TTL_MS } from '../../src/cdp/file-chooser'
import { disposePageSessions, pageSessionsFor } from '../../src/cdp/page-sessions'
import { UPLOADISH } from '../../src/cdp/upload-target'
import { FakeTransport, makeHost, pageResponder, tab } from '../tools/fakes'

const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
})

async function pageWith(ref: string, role: string, name: string) {
  const transport = new FakeTransport(pageResponder())
  const host = makeHost({ tabs: [tab('t1')], acquire: () => transport })
  hosts.push(host)
  const page = await pageSessionsFor(host).get('t1')
  ;(page.observer.lastRefs.byRef as Map<string, unknown>).set(ref, { role, name, backendNodeId: 5 })
  return { page, transport }
}

describe('what looks like an upload control', () => {
  test('names that talk about files / uploads / attaching, in several languages', () => {
    for (const n of ['Upload resume', 'Attach a file', 'Browse...', 'Choose File', 'Add photo', 'Select a file', 'Import from computer', 'Drop files here', 'Datei hochladen', 'Joindre un fichier', 'Adjuntar archivo', 'Carica documento']) {
      expect(UPLOADISH.test(n), n).toBe(true)
    }
    for (const n of ['Buy now', 'Sign in', 'Search', 'Next', 'Cover note', 'Submit order']) expect(UPLOADISH.test(n), n).toBe(false)
  })

  test('role + name from the last snapshot decide (no CDP call)', async () => {
    const { page, transport } = await pageWith('e1', 'button', 'Upload photo')
    const before = transport.calls.length
    expect(looksLikeUploadControl(page, 'e1')).toBe(true)
    expect(looksLikeUploadControl(page, 'e9')).toBe(false) // unknown ref
    ;(page.observer.lastRefs.byRef as Map<string, unknown>).set('e2', { role: 'button', name: 'Buy now', backendNodeId: 6 })
    expect(looksLikeUploadControl(page, 'e2')).toBe(false)
    ;(page.observer.lastRefs.byRef as Map<string, unknown>).set('e3', { role: 'LabelText', name: '', backendNodeId: 7 })
    expect(looksLikeUploadControl(page, 'e3')).toBe(true) // the nameless label that goes with a hidden input
    ;(page.observer.lastRefs.byRef as Map<string, unknown>).set('e4', { role: 'checkbox', name: 'Upload later', backendNodeId: 8 })
    expect(looksLikeUploadControl(page, 'e4')).toBe(false) // not a clickable-control role
    expect(transport.calls.length).toBe(before)
  })
})

/** F9: the late window after a step's look (file-chooser.ts LATE_CHOOSER_MS) plus a margin. */
const LATE_WAIT = 480

describe('arming around one click', () => {
  // Agent review F9 (17 Dec 2026): this used to be "an ordinary click never touches the dialog interception". A button whose name does not look like an upload control ("Change avatar",
  // "Import", a label in another language) still opens a picker, and without the interception that was a native file dialog over the person's window. Every click is watched now;
  // only an upload-looking one waits for the picker.
  test('an ordinary click is watched without waiting: interception on for the click, off right after; a picker it opened is remembered with its ref', async () => {
    const { page, transport } = await pageWith('e1', 'button', 'Buy now')
    const watch = await armFileChooser(page, 'e1')
    expect(watch).toBeDefined()
    const t0 = Date.now()
    expect(await watch!.finish()).toEqual({ opened: false })
    expect(Date.now() - t0).toBeLessThan(150) // a short look, not the upload control's picker wait
    await new Promise((r) => setTimeout(r, LATE_WAIT))
    expect(transport.calls.filter((c) => c.method === 'Page.setInterceptFileChooserDialog').map((c) => c.params)).toEqual([{ enabled: true }, { enabled: false }])
    const again = await pageWith('e2', 'button', 'Change avatar')
    const w2 = await armFileChooser(again.page, 'e2')
    again.transport.emit('Page.fileChooserOpened', { backendNodeId: 7, mode: 'selectSingle', frameId: 'main' }, '')
    expect(await w2!.finish()).toEqual({ opened: true, mode: 'selectSingle' })
    expect(again.page.pendingFileChooser).toMatchObject({ backendNodeId: 7, ref: 'e2' })
  })

  test('upload-looking click: armed, the picker event is remembered, interception is switched off again', async () => {
    const { page, transport } = await pageWith('e1', 'button', 'Attach a file')
    const watch = await armFileChooser(page, 'e1')
    expect(watch).toBeDefined()
    expect(transport.calls.filter((c) => c.method === 'Page.setInterceptFileChooserDialog').map((c) => c.params)).toEqual([{ enabled: true }])
    // the page opens its picker as a result of the click
    transport.emit('Page.fileChooserOpened', { backendNodeId: 42, mode: 'selectMultiple', frameId: 'main' }, '')
    const done = await watch!.finish()
    expect(done).toEqual({ opened: true, mode: 'selectMultiple' })
    expect(transport.calls.filter((c) => c.method === 'Page.setInterceptFileChooserDialog').map((c) => c.params)).toEqual([{ enabled: true }, { enabled: false }])
    expect(freshFileChooser(page)).toMatchObject({ backendNodeId: 42, mode: 'selectMultiple' })
    // a repeated dispose never sends a third command
    await watch!.dispose()
    expect(transport.calls.filter((c) => c.method === 'Page.setInterceptFileChooserDialog')).toHaveLength(2)
    // and the listener is gone
    expect(transport.listenerCount('Page.fileChooserOpened')).toBe(0)
  })

  test('no picker within the window: nothing remembered; interception still switched off (F9: after a short late window)', async () => {
    const { page, transport } = await pageWith('e1', 'button', 'Upload')
    const watch = await armFileChooser(page, 'e1')
    const done = await watch!.finish()
    expect(done).toEqual({ opened: false })
    expect(freshFileChooser(page)).toBeUndefined()
    await new Promise((r) => setTimeout(r, LATE_WAIT))
    expect(transport.calls.filter((c) => c.method === 'Page.setInterceptFileChooserDialog').map((c) => c.params)).toEqual([{ enabled: true }, { enabled: false }])
    expect(transport.listenerCount('Page.fileChooserOpened')).toBe(0)
  })

  test('a click that throws still switches interception off (dispose in finally)', async () => {
    const { page, transport } = await pageWith('e1', 'button', 'Upload')
    const watch = await armFileChooser(page, 'e1')
    await watch!.dispose()
    await new Promise((r) => setTimeout(r, LATE_WAIT))
    expect(transport.calls.filter((c) => c.method === 'Page.setInterceptFileChooserDialog').map((c) => c.params)).toEqual([{ enabled: true }, { enabled: false }])
  })

  // Agent review F9 (17 Dec 2026): a picker asked for just after the step looked (a Space key presses on key-up; the request travels on another channel) is still intercepted, and
  // a late "off" of one step never ends the next step's interception.
  test('a picker that comes after the look but inside the late window: intercepted (no off before it) and remembered with the ref', async () => {
    const { page, transport } = await pageWith('e1', 'button', 'Import')
    const watch = await armFileChooser(page, 'e1')
    expect(await watch!.finish()).toEqual({ opened: false })
    expect(transport.calls.filter((c) => c.method === 'Page.setInterceptFileChooserDialog').map((c) => c.params)).toEqual([{ enabled: true }]) // still on
    transport.emit('Page.fileChooserOpened', { backendNodeId: 9, mode: 'selectSingle', frameId: 'main' }, '')
    expect(freshFileChooser(page)).toMatchObject({ backendNodeId: 9, ref: 'e1' })
    await new Promise((r) => setTimeout(r, LATE_WAIT))
    expect(transport.calls.filter((c) => c.method === 'Page.setInterceptFileChooserDialog').map((c) => c.params)).toEqual([{ enabled: true }, { enabled: false }])
  })

  test('two steps close together: the first step\'s late off never switches off the second step\'s interception', async () => {
    const { page, transport } = await pageWith('e1', 'button', 'Import')
    const first = await armFileChooser(page, 'e1')
    await first!.finish()
    const second = await armFileChooser(page, 'e1')
    await new Promise((r) => setTimeout(r, LATE_WAIT)) // the first one's late window is over while the second still holds
    expect(transport.calls.filter((c) => c.method === 'Page.setInterceptFileChooserDialog').map((c) => c.params)).toEqual([{ enabled: true }, { enabled: true }])
    await second!.finish()
    await new Promise((r) => setTimeout(r, LATE_WAIT))
    expect(transport.calls.filter((c) => c.method === 'Page.setInterceptFileChooserDialog').map((c) => c.params)).toEqual([{ enabled: true }, { enabled: true }, { enabled: false }])
  })

  test('a browser that cannot intercept: no watch, no leftover listener', async () => {
    const transport = new FakeTransport((m) => (m === 'Page.setInterceptFileChooserDialog' ? new Error('method not found') : pageResponder()(m, undefined, undefined)))
    const host = makeHost({ tabs: [tab('t1')], acquire: () => transport })
    hosts.push(host)
    const page = await pageSessionsFor(host).get('t1')
    ;(page.observer.lastRefs.byRef as Map<string, unknown>).set('e1', { role: 'button', name: 'Upload', backendNodeId: 5 })
    expect(await armFileChooser(page, 'e1')).toBeUndefined()
    expect(transport.listenerCount('Page.fileChooserOpened')).toBe(0)
  })

  test('a chooser goes stale', async () => {
    const { page } = await pageWith('e1', 'button', 'Upload')
    page.pendingFileChooser = { backendNodeId: 1, mode: 'selectSingle', at: Date.now() - FILE_CHOOSER_TTL_MS - 1000 }
    expect(freshFileChooser(page)).toBeUndefined()
  })
})
