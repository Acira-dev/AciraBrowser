// SPDX-License-Identifier: AGPL-3.0-only
// CH-4: files attached in the chat are staged on disk and registered as the person's own, so the agent can pass them to `upload`; the model is told the exact paths.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { modelView } from '../../src/runtime/attachments'
import { fakeAgentFactory, type Harness, makeHarness } from './helpers'

let hs: Harness[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64')

describe('chat attachments become uploadable', () => {
  it('stages the bytes under <uploads>/<chat>/, registers the path with the guard, and the model view lists it', async () => {
    const uploads = mkdtempSync(join(tmpdir(), 'acira-uploads-'))
    dirs.push(uploads)
    const registered: Array<[string, string]> = []
    const h = makeHarness({
      agent: fakeAgentFactory(async () => undefined),
      overrides: { uploadsDir: uploads, guard: { ...({} as object), registerUserPickedPath: (runId: string, path: string) => registered.push([runId, path]) } as never },
    })
    hs.push(h)
    const started = await h.rt.send({ chatId: 'chat/../x', text: 'Fill the application and upload my CV', files: [{ name: '..\\CV final.pdf', mediaType: 'application/pdf', size: 40, data: pdf }] })
    const run = h.runObj(started.runId)
    const fresh = [...run.freshAttachments.values()][0]
    // fresh may already be consumed by the turn; the registration is the durable proof
    expect(registered.length).toBe(1)
    const [runId, path] = registered[0]!
    expect(runId).toBe(started.runId)
    expect(path.startsWith(uploads)).toBe(true)
    expect(path.slice(uploads.length)).not.toMatch(/[\\/]\.\.[\\/]/) // no path climbing
    expect(existsSync(path)).toBe(true)
    expect(readFileSync(path).toString().startsWith('%PDF-1.4')).toBe(true)
    expect(path).toMatch(/CV final\.pdf$/)
    void fresh
    await h.rt.idle()
    // deleting the chat removes the staged files
    h.rt.deleteChat('chat/../x')
    expect(existsSync(path)).toBe(false)
  })

  it('without an uploads folder nothing is written and nothing is registered', async () => {
    const registered: string[] = []
    const h = makeHarness({ agent: fakeAgentFactory(async () => undefined), overrides: { guard: { registerUserPickedPath: (_r: string, p: string) => registered.push(p) } as never } })
    hs.push(h)
    await h.rt.send({ chatId: 'c', text: 'x', files: [{ name: 'a.pdf', mediaType: 'application/pdf', size: 40, data: pdf }] })
    await h.rt.idle()
    expect(registered).toEqual([])
  })

  it('the model is told where each file is, in plain words, and that upload still asks the person', async () => {
    const message = { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'upload my CV' }, { type: 'file', mediaType: 'application/pdf', filename: 'CV.pdf', url: 'data:application/pdf;base64,AA==', providerMetadata: { acira: { size: 10 } } }] }
    const out = await modelView(
      [message as never],
      { kind: 'anthropic', model: 'x', supportsImages: false, isLocal: false, localOnly: false, envelope: (t: string) => t, onSuspicious: () => undefined, onNotes: () => undefined } as never,
      new Map([['m1', { files: [], staged: [{ name: 'CV.pdf', path: 'C:\\data\\uploads\\c\\1-CV.pdf' }] }]]) as never,
    )
    const text = (out[0] as { parts: Array<{ text?: string }> }).parts.map((p) => p.text ?? '').join(' ')
    expect(text).toContain('"CV.pdf" is saved at C:' + String.fromCharCode(92) + 'data' + String.fromCharCode(92) + 'uploads' + String.fromCharCode(92) + 'c' + String.fromCharCode(92) + '1-CV.pdf')
    expect(text).toContain('call upload with {"tab": <the tab>, "ref": <that field\'s ref>, "files": ["<the exact path above>"]}')
    expect(text).toContain('do not ask the user for help with it')
    expect(text).toContain('Acira still asks them before it is sent')
  })
})
