// SPDX-License-Identifier: AGPL-3.0-only
// A2 / AC-20: canvas-rendered editors are recognised (data, not an error) and Google's own export gives `read` the real content.
import { afterEach, describe, expect, test } from 'vitest'
import { canvasEditorFromUrl, detectCanvasEditor, googleExportUrl } from '../../src/cdp/canvas-editor'
import { disposePageSessions, pageSessionsFor } from '../../src/cdp/page-sessions'
import type { ToolErr, ToolOk } from '../../src/contracts'
import { readTool } from '../../src/tools/observe'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from './fakes'

const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
})

describe('canvas editor recognition', () => {
  test('known editors from the address', () => {
    expect(canvasEditorFromUrl('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit#gid=123')).toBe('google-sheets')
    expect(canvasEditorFromUrl('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit')).toBe('google-docs')
    expect(canvasEditorFromUrl('https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOp/edit#slide=id.p')).toBe('google-slides')
    expect(canvasEditorFromUrl('https://www.figma.com/design/abc123/My-file')).toBe('figma')
    expect(canvasEditorFromUrl('https://miro.com/app/board/uXjVabc=/')).toBe('miro')
    expect(canvasEditorFromUrl('https://docs.google.com/forms/d/abc/edit')).toBeUndefined()
    expect(canvasEditorFromUrl('https://example.com/spreadsheets/d/abc')).toBeUndefined()
    expect(canvasEditorFromUrl('https://docs.google.com.evil.example/document/d/abcdefghijkl')).toBeUndefined()
    expect(canvasEditorFromUrl(undefined)).toBeUndefined()
  })

  test('export URLs: the sheet tab shown (gid), documents and decks as text', () => {
    expect(googleExportUrl('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit#gid=123', 'google-sheets')).toBe('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/export?format=csv&gid=123')
    expect(googleExportUrl('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit', 'google-sheets')).toContain('gid=0')
    expect(googleExportUrl('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit', 'google-docs')).toBe('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/export?format=txt')
    expect(googleExportUrl('https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOp/edit', 'google-slides')).toBe('https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOp/export?format=txt')
    expect(googleExportUrl('https://example.com/', 'google-docs')).toBeUndefined()
  })

  test('a big canvas with almost nothing to click is a canvas app; a normal page is not', async () => {
    const t = tab('t1', { url: 'https://apps.example/grid' })
    const make = (value: string) => {
      const host = makeHost({ tabs: [t], acquire: () => new FakeTransport(pageResponder((m, p) => (m === 'Runtime.evaluate' && String(p?.expression ?? '').includes('querySelectorAll(\'canvas\')') ? { result: { value } } : undefined))) })
      hosts.push(host)
      return host
    }
    const canvasHost = make(JSON.stringify({ cover: 0.97, interactive: 2 }))
    expect(await detectCanvasEditor(await pageSessionsFor(canvasHost).get('t1'), t.url)).toBe('canvas')
    const normalHost = make(JSON.stringify({ cover: 0.9, interactive: 80 }))
    expect(await detectCanvasEditor(await pageSessionsFor(normalHost).get('t1'), t.url)).toBeUndefined()
    const smallHost = make(JSON.stringify({ cover: 0.1, interactive: 2 }))
    expect(await detectCanvasEditor(await pageSessionsFor(smallHost).get('t1'), t.url)).toBeUndefined()
  })
})

describe('read on a Google file (canvas-drawn: the DOM has no text)', () => {
  function setup(url: string, fetchResult: unknown) {
    const t = tab('t1', { url })
    const calls: string[] = []
    const host = makeHost({
      tabs: [t],
      acquire: () =>
        new FakeTransport(
          pageResponder((m, p) => {
            if (m !== 'Runtime.evaluate') return undefined
            const expr = String(p?.expression ?? '')
            if (expr.includes("credentials:'include'") && expr.includes('/export?')) {
              calls.push(expr)
              return { result: { value: fetchResult } }
            }
            return { result: { value: '' } }
          }),
        ),
    })
    hosts.push(host)
    return { ctx: makeCtx(host, ['t1']), calls }
  }
  const read = async (ctx: ReturnType<typeof makeCtx>, args: Record<string, unknown> = {}) => {
    const parsed = readTool.inputSchema.parse({ tab: 't1', ...args })
    return readTool.run(ctx, parsed, await readTool.facts(ctx, parsed)) as Promise<ToolOk<{ text: string; kind?: string }> | ToolErr>
  }

  test('a sheet is returned as CSV of the tab shown', async () => {
    const { ctx, calls } = setup('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit#gid=42', { text: 'Item,Amount\nRent,1200\nFood,300\n' })
    const r = await read(ctx)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.kind).toBe('google-sheets')
    expect(r.data.text).toContain('Google Sheet (this tab, as CSV)')
    expect(r.data.text).toContain('Rent,1200')
    expect(calls[0]).toContain('export?format=csv&gid=42')
  })

  test('a document is returned as plain text', async () => {
    const { ctx } = setup('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit', { text: 'Meeting notes\nAction: ship it' })
    const r = await read(ctx)
    expect(r.ok && r.data.text).toContain('Action: ship it')
  })

  test('a sign-in page instead of the file is an honest error, not an empty success', async () => {
    const { ctx } = setup('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit', { error: 'sign-in or access page instead of the file' })
    const r = await read(ctx)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toMatch(/drawn on a canvas.*export was not available/)
  })

  test('a selector or another format keeps the normal DOM read', async () => {
    const { ctx, calls } = setup('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit', { text: 'should not be used' })
    const r = await read(ctx, { selector: '#content' })
    expect(calls).toHaveLength(0)
    expect(r.ok && r.data.kind).toBeUndefined()
  })
})
