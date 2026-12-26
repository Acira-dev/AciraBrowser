// SPDX-License-Identifier: AGPL-3.0-only
// D2: Settings > Files. The output folder: stored as `documentsFolder` (panel only), validated, used by the shell file port, with the default
// <Downloads>\Acira, the env override on top, a fallback when the chosen folder is gone, and read_file kept off the person's own folders.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { normalizeSetting } from '../../src/store/settings-keys'

const require = createRequire(import.meta.url)
const { createDocuments } = require('../../../../desktop/agent/documents.cjs') as { createDocuments: (o: Record<string, unknown>) => any }
const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(here, '../../../../.scratch/.runtime/d2-folder')
mkdirSync(ROOT, { recursive: true })

function rig(over: Record<string, unknown> = {}) {
  const dir = mkdtempSync(path.join(ROOT, 'f-'))
  const state = { folder: '' as string | null, known: [] as string[] }
  const docs = createDocuments({
    electron: {},
    app: { getPath: () => path.join(dir, 'Downloads') },
    paths: { dir: path.join(dir, 'agent') },
    env: {},
    getFolder: () => state.folder ?? '',
    setFolder: (v: string) => {
      state.folder = v || null
    },
    folders: {
      list: () => state.known,
      add: (d: string) => {
        if (!state.known.includes(d)) state.known.push(d)
      },
    },
    ...over,
  })
  return { dir, state, docs }
}

const bytes = new Uint8Array([1, 2, 3])
const save = (docs: any, name = 'a.docx') => docs.save({ fileName: name, bytes, mediaType: 'application/octet-stream', mode: 'output' })

describe('the setting', () => {
  it('documentsFolder accepts an absolute path, clears with null / empty, and refuses anything else', () => {
    expect(normalizeSetting('documentsFolder', 'D:\\Reports')).toBe('D:\\Reports')
    expect(normalizeSetting('documentsFolder', '\\\\server\\share\\docs')).toBe('\\\\server\\share\\docs')
    expect(normalizeSetting('documentsFolder', '/home/me/Documents')).toBe('/home/me/Documents')
    expect(normalizeSetting('documentsFolder', '')).toBeNull()
    expect(normalizeSetting('documentsFolder', null)).toBeNull()
    for (const bad of ['relative/path', '..\\..\\x', 'C:', 'x'.repeat(401), 'D:\\a\u0000b', 42, {}]) expect(() => normalizeSetting('documentsFolder', bad)).toThrow(/absolute folder path/)
    expect(normalizeSetting('documentsFolders', ['D:\\a', '/b'])).toEqual(['D:\\a', '/b'])
    expect(() => normalizeSetting('documentsFolders', Array.from({ length: 11 }, () => '/a'))).toThrow()
  })

  it('only the panel may change it (an external agent cannot redirect where files go)', () => {
    const src = readFileSync(path.resolve(here, '../../src/compose.ts'), 'utf8')
    expect(src).toContain("'agentBrowserData', 'documentsFolder', 'documentsFolders'].includes(String(obj(p).key))) panelOnly('settings.set', ctx)")
  })
})

describe('the folder in use', () => {
  it('default <Downloads>\\Acira; the choice replaces it; the env override wins over both; reset goes back', async () => {
    const r = rig()
    expect(r.docs.folderInfo()).toMatchObject({ path: path.join(r.dir, 'Downloads', 'Acira'), isDefault: true, overridden: false })
    const mine = path.join(r.dir, 'MyReports')
    r.state.folder = mine
    expect(r.docs.folderInfo()).toMatchObject({ path: mine, isDefault: false })
    const saved = await save(r.docs)
    expect(path.dirname(saved.path)).toBe(mine) // created on first use
    const fixed = path.join(r.dir, 'Fixed')
    const e = rig({ env: { ACIRA_DOCUMENTS_DIR: fixed }, getFolder: () => mine })
    expect(e.docs.folderInfo()).toMatchObject({ path: fixed, overridden: true })
    await expect(e.docs.chooseFolder({})).rejects.toThrow(/fixed by this computer/)
    await r.docs.chooseFolder({ reset: true })
    expect(r.state.folder).toBeNull()
    expect(r.docs.folderInfo().isDefault).toBe(true)
  })

  it('the OS folder dialog decides: canceled changes nothing, an unwritable folder is refused, a good one is stored and remembered', async () => {
    const good = path.join(mkdtempSync(path.join(ROOT, 'pick-')), 'Chosen')
    mkdirSync(good)
    let answer: any = { canceled: true }
    const dialog = { showOpenDialog: async () => answer }
    const r = rig({ electron: { dialog } })
    expect(await r.docs.chooseFolder({})).toEqual({ canceled: true })
    expect(r.state.folder).toBe('')
    const file = path.join(r.dir, 'a-file-not-a-folder')
    writeFileSync(file, 'x')
    answer = { canceled: false, filePaths: [path.join(file, 'sub')] }
    await expect(r.docs.chooseFolder({})).rejects.toThrow(/cannot write to that folder/)
    expect(r.state.folder).toBe('')
    answer = { canceled: false, filePaths: [good] }
    expect(await r.docs.chooseFolder({})).toMatchObject({ ok: true, path: good, isDefault: false })
    expect(r.state.folder).toBe(good)
    expect(r.state.known).toContain(good)
    answer = { canceled: false, filePaths: ['relative'] }
    await expect(r.docs.chooseFolder({})).rejects.toThrow(/not a folder Acira can use/)
    expect(readdirSync(good).filter((f) => f.startsWith('.acira-write-test'))).toEqual([]) // the probe file is removed
  })

  it('a chosen folder that is gone or unusable falls back to the default, and the result says where the file went', async () => {
    const r = rig()
    const blocker = path.join(r.dir, 'blocker')
    writeFileSync(blocker, 'a file where a folder should be')
    r.state.folder = path.join(blocker, 'sub') // cannot be created: its parent is a file
    const saved = await save(r.docs)
    expect(saved.folder).toBe(path.join(r.dir, 'Downloads', 'Acira'))
    expect(path.dirname(saved.path)).toBe(saved.folder)
  })
})

describe('what the agent may read and the card may open', () => {
  it("a folder the person chose (their own Documents, say) is NOT readable by the agent, only the files it made there; the card can still open them after a restart", async () => {
    const r = rig()
    const mine = path.join(r.dir, 'Documents')
    mkdirSync(mine, { recursive: true })
    writeFileSync(path.join(mine, 'taxes.xlsx'), 'private')
    r.state.folder = mine
    const saved = await save(r.docs, 'made.docx')
    expect(r.docs.canRead(saved.path)).toBe(true) // it made this one in this session
    expect(r.docs.canRead(path.join(mine, 'taxes.xlsx'))).toBe(false) // the person's own file in the same folder
    // after a restart (a new port, the same settings): old files in a known folder can be OPENED by the person's click, never READ by the agent
    const again = rig({ getFolder: () => mine, folders: { list: () => [mine], add: () => undefined } })
    expect(again.docs.openable(saved.path)).toBe(true)
    expect(again.docs.openable(path.join(mine, 'taxes.exe'))).toBe(false)
    expect(again.docs.canRead(saved.path)).toBe(false)
    // the default folder holds only Acira's own files: readable
    const d = rig()
    const def = await save(d.docs, 'x.docx')
    const fresh = createDocuments({ electron: {}, app: { getPath: () => path.join(d.dir, 'Downloads') }, paths: {}, env: {} })
    expect(fresh.canRead(def.path)).toBe(true)
  })
})
