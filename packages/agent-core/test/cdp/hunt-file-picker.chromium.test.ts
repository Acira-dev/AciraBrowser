// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area), finding F9: a click on a button that opens a hidden <input type=file> from script. The engine intercepted the file picker only when the
// button's NAME looked like an upload control (an English / a few European words: "Upload", "Attach", "Add photos"). "Change avatar", "Import", "Add", "Edit logo", and the same
// buttons in French, Spanish, Dutch, Polish, Russian, Japanese or Chinese opened the NATIVE file dialog over the person's window (nobody answers it; the agent did not even know).
// F9b: the same for Enter / Space pressed on such a focused button (act press).
// In a REAL Chromium a second debugger session intercepts every picker as a witness: a picker it sees that the engine did not intercept is a native dialog the person would get.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { disposePageSessions, pageSessionsFor } from '../../src/cdp/page-sessions'
import { makeCtx } from '../tools/fakes'
import { call, refOf, snapshotText } from './hunt-common'
import { huntBrowser, huntServer, page, type HuntBrowser, type HuntHost, type HuntServer } from './hunt-host'

const NAMES = ['Change avatar', 'Import', 'Add', 'Edit logo', 'Ajouter un fichier', 'Seleccionar archivo', 'Bestand kiezen', 'Wybierz plik', 'Загрузить', 'ファイルを選択', '选择文件', 'Upload', 'Add photos']

let b: HuntBrowser | undefined
let srv: HuntServer
const hosts: HuntHost[] = []
beforeAll(async () => {
  b = await huntBrowser()
  srv = await huntServer({
    '/pickers': page(
      `<h1>Pickers</h1><input type=file id=f style="display:none" onchange="document.getElementById('got').textContent = this.files.length + ':' + this.files[0].name">` +
        NAMES.map((n, i) => `<button id=b${i} onclick="document.getElementById('f').click()">${n}</button>`).join(' ') +
        `<button aria-label="Attach" onclick="document.getElementById('f').click()">📎</button><button onclick="document.getElementById('o').textContent='plain'">Save</button><p id=o>-</p><p id=got>none</p>`,
      'Pickers',
    ),
  })
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function pickers() {
  const host = await b!.host({ armLoad: true })
  hosts.push(host)
  const id = await host.add(srv.url('/pickers'))
  await host.tabs.get(id)!.targetId
  // the witness: intercepts every picker, so a picker the engine did not intercept shows up here (in the app it would be the native dialog)
  const witness = (await host.acquireCdp(id, 'witness'))!
  const seen: number[] = []
  witness.on('Page.fileChooserOpened', () => seen.push(Date.now()))
  await witness.send('Page.enable')
  await witness.send('Page.setInterceptFileChooserDialog', { enabled: true })
  const ctx = makeCtx(host, [id])
  const t = await snapshotText(ctx, id)
  return { host, id, ctx, t, seen, pg: host.tabs.get(id)!.page }
}

const run = (name: string, fn: () => Promise<void>, timeout = 120_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('F9: every file picker the agent\'s click opens is intercepted, whatever the button is called', () => {
  run('each button (English, other words, other languages, an icon): the engine intercepts the picker and says so; none would reach the person as a native dialog', async () => {
    const { ctx, id, t, seen } = await pickers()
    const missed: string[] = []
    for (const n of [...NAMES, 'Attach']) {
      const before = seen.length
      const r = await call(ctx, 'act', { tab: id, kind: 'click', ref: refOf(t, n) })
      expect(r.ok).toBe(true)
      await new Promise((res) => setTimeout(res, 150))
      expect(seen.length).toBe(before + 1) // the page did ask for a picker
      if (!/opened a file picker, which Acira intercepted/.test(String(r.data.text)) || r.data.fileChooser !== 'single') missed.push(n)
    }
    expect(missed).toEqual([])
  })

  run('upload with the same ref then attaches the file to the input behind the button', async () => {
    const { ctx, id, t, pg } = await pickers()
    const dir = mkdtempSync(path.join(tmpdir(), 'acira-hunt-upload-'))
    const file = path.join(dir, 'avatar.png')
    writeFileSync(file, 'png')
    const ref = refOf(t, 'Change avatar')
    expect((await call(ctx, 'act', { tab: id, kind: 'click', ref })).data.fileChooser).toBe('single')
    const up = await call(ctx, 'upload', { tab: id, ref, files: [file] })
    expect(up.message ?? '').toBe('')
    expect(up.ok).toBe(true)
    expect(await pg.evaluate("document.getElementById('got').textContent")).toBe('1:avatar.png')
  })

  run('an ordinary button costs no picker wait: the click is not slowed by the watch (guard)', async () => {
    const { ctx, id, t, pg, seen } = await pickers()
    const r = await call(ctx, 'act', { tab: id, kind: 'click', ref: refOf(t, 'Save') })
    expect(r.ok).toBe(true)
    expect(r.data.fileChooser).toBeUndefined()
    expect(String(r.data.text)).not.toMatch(/file picker/)
    expect(await pg.evaluate("document.getElementById('o').textContent")).toBe('plain')
    expect(seen).toHaveLength(0)
    expect(r.ms).toBeLessThan(5_000) // no 700 ms picker wait on top of the click's own settle
  })

  run('after the agent\'s click the interception is off again: the person\'s own click on the same button gets the picker (guard)', async () => {
    const { ctx, id, t, pg, host } = await pickers()
    expect((await call(ctx, 'act', { tab: id, kind: 'click', ref: refOf(t, 'Import') })).data.fileChooser).toBe('single')
    // the engine's own session no longer intercepts: only the witness (still intercepting) gets the person's picker; Playwright clicks as the person
    const engineSession = pageSessionsFor(host).peek(id)!.rawTransport!
    let engineSaw = 0
    engineSession.on('Page.fileChooserOpened', () => engineSaw++)
    await pg.click('#b1')
    await new Promise((res) => setTimeout(res, 300))
    expect(engineSaw).toBe(0)
  })

  run('F9b: Enter pressed on a focused picker button opens the picker the same way: intercepted, said, never a native dialog', async () => {
    const { ctx, id, t, seen } = await pickers()
    for (const key of ['Enter', ' ']) {
      const before = seen.length
      const r = await call(ctx, 'act', { tab: id, kind: 'press', ref: refOf(t, 'Import'), key: key === ' ' ? 'Space' : key })
      expect(r.ok).toBe(true)
      await new Promise((res) => setTimeout(res, 150))
      expect(seen.length).toBe(before + 1)
      expect(String(r.data.text)).toMatch(/opened a file picker, which Acira intercepted/)
      expect(r.data.fileChooser).toBe('single')
    }
  })
})
