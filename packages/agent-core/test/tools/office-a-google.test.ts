// SPDX-License-Identifier: AGPL-3.0-only
// OFFICE-A causes 1-3 (real-work test, Google Workspace): a connector is an option and never a precondition, a Google Doc is made in the browser (not a .docx), a Google
// Doc / Sheet is read through the browser's own network route (the page's own fetch of the export is blocked by CORS on Google's redirect), and the editors have chord-free recipes.
import { afterEach, describe, expect, test } from 'vitest'
import { CONNECTOR_LINE } from '../../src/agent/prompt'
import { canvasEditorGuide, googleExportUrl, readGoogleExport } from '../../src/cdp/canvas-editor'
import { disposePageSessions, pageSessionsFor } from '../../src/cdp/page-sessions'
import type { ToolErr, ToolOk } from '../../src/contracts'
import { fileIntent, wantsFile } from '../../src/docgen/intent'
import { readTool } from '../../src/tools/observe'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from './fakes'

const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
})

describe('cause 1: a connector is an option, never a precondition', () => {
  test('the prompt line forbids refusing for a missing connector and mentions no Connect card to the person', () => {
    expect(CONNECTOR_LINE).toMatch(/Never refuse because an app is 'not connected'/)
    expect(CONNECTOR_LINE).toMatch(/never mention connectors or a Connect card in your answer/)
    expect(CONNECTOR_LINE).toMatch(/do the task in the person's own tab of that site right away/)
    // the old rule told the model to stop and point at the card
    expect(CONNECTOR_LINE).not.toMatch(/tell them to use the Connect card/)
    expect(CONNECTOR_LINE).not.toMatch(/do not log in through its web page/)
    // never types credentials, whatever the page says
    expect(CONNECTOR_LINE).toMatch(/never type a password or a sign-in code/)
  })

  test('"create a Google Doc" does not offer the file tools; a real file request still does', () => {
    expect(wantsFile('Create a new Google Doc called Vendor comparison with a heading and a table')).toBe(false)
    expect(wantsFile('In my Google Sheets, make a spreadsheet of my expenses')).toBe(false)
    expect(wantsFile('Put the summary into a Google Doc')).toBe(false)
    expect(wantsFile('Make a Google Slides deck about our roadmap')).toBe(false)
    expect(fileIntent(['Create a Google Doc named Notes'], false).make).toBe(false)
    expect(fileIntent(['Create a Google Doc named Notes'], false).formats).toEqual([])
    // explicit file words still count, with or without a Google app named
    expect(fileIntent(['Create a Google Doc and also give me a PDF of it'], false)).toMatchObject({ make: true, formats: ['pdf'] })
    expect(fileIntent(['Export my Google Sheet as a CSV'], false)).toMatchObject({ make: true, formats: ['csv'] })
    expect(fileIntent(['Download it as a Word document'], false)).toMatchObject({ make: true, formats: ['docx'] })
    expect(fileIntent(['Write me a report about solar panels'], false)).toMatchObject({ make: true, formats: ['docx'] })
    expect(fileIntent(['Make a spreadsheet and a deck'], false)).toMatchObject({ make: true, formats: ['xlsx', 'pptx'] })
    expect(fileIntent(['Summarise my Gmail inbox'], false).make).toBe(false)
  })
})

describe('cause 2: reading Google Docs / Sheets through the browser network route', () => {
  const DOCS = 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit'
  const SHEET = 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit#gid=7'

  /** `net`: what Network.loadNetworkResource answers; `chunks`: what IO.read hands out; `pageFetch`: what the page's own fetch would say (it is blocked in the real editors). */
  function setup(url: string, net: unknown, chunks: Array<{ data: string; base64Encoded?: boolean; eof: boolean }> = [], pageFetch: unknown = { error: 'Failed to fetch' }) {
    const t = tab('t1', { url })
    const log: Array<{ method: string; params?: Record<string, unknown> }> = []
    let n = 0
    const host = makeHost({
      tabs: [t],
      acquire: () =>
        new FakeTransport(
          pageResponder((m, p) => {
            log.push({ method: m, params: p })
            if (m === 'Network.loadNetworkResource') return net
            if (m === 'IO.read') return chunks[n++] ?? { data: '', eof: true }
            if (m === 'IO.close') return {}
            if (m === 'Runtime.evaluate' && String(p?.expression ?? '').includes("credentials:'include'")) return { result: { value: pageFetch } }
            if (m === 'Runtime.evaluate') return { result: { value: '' } }
            return undefined
          }),
        ),
    })
    hosts.push(host)
    return { host, ctx: makeCtx(host, ['t1']), log }
  }
  const read = async (ctx: ReturnType<typeof makeCtx>, args: Record<string, unknown> = {}) => {
    const parsed = readTool.inputSchema.parse({ tab: 't1', ...args })
    return readTool.run(ctx, parsed, await readTool.facts(ctx, parsed)) as Promise<ToolOk<{ text: string; kind?: string }> | ToolErr>
  }

  test('a document comes back as text although the page cannot fetch it (CORS on the redirect)', async () => {
    const { ctx, log } = setup(DOCS, { resource: { success: true, httpStatusCode: 200, stream: 'io1', headers: { 'Content-Type': 'text/plain; charset=utf-8' } } }, [{ data: '﻿Meeting notes\nAction: ship it', eof: true }])
    const r = await read(ctx)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.kind).toBe('google-docs')
    expect(r.data.text).toContain('Action: ship it')
    expect(r.data.text).not.toContain('﻿')
    const net = log.find((c) => c.method === 'Network.loadNetworkResource')
    expect(net?.params).toMatchObject({ frameId: 'main', url: 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/export?format=txt', options: { includeCredentials: true } })
    // the page itself made no request at all (no new-endpoint question, no CORS error)
    expect(log.some((c) => c.method === 'Runtime.evaluate' && String(c.params?.expression ?? '').includes("credentials:'include'"))).toBe(false)
    expect(log.some((c) => c.method === 'IO.close')).toBe(true)
  })

  test('a sheet tab comes back as CSV, read in several chunks, base64 or text', async () => {
    const csv = 'Item,Amount\nRent,1200\nFood,300\n'
    const { ctx, log } = setup(SHEET, { resource: { success: true, httpStatusCode: 200, stream: 'io2', headers: { 'content-type': 'text/csv' } } }, [
      { data: Buffer.from(csv.slice(0, 14)).toString('base64'), base64Encoded: true, eof: false },
      { data: Buffer.from(csv.slice(14)).toString('base64'), base64Encoded: true, eof: true },
    ])
    const r = await read(ctx)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.kind).toBe('google-sheets')
    expect(r.data.text).toContain('Google Sheet (this tab, as CSV)')
    expect(r.data.text).toContain('Rent,1200\nFood,300')
    expect(log.find((c) => c.method === 'Network.loadNetworkResource')?.params).toMatchObject({ url: 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/export?format=csv&gid=7' })
  })

  test('an access refusal is an honest error and does not fall back to the page fetch', async () => {
    const { ctx, log } = setup(DOCS, { resource: { success: false, httpStatusCode: 403, netErrorName: '' } })
    const r = await read(ctx)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toMatch(/export was not available \(HTTP 403\)/)
    expect(log.some((c) => c.method === 'Runtime.evaluate' && String(c.params?.expression ?? '').includes("credentials:'include'"))).toBe(false)
  })

  test('a sign-in page instead of the file is an honest error, not an empty success', async () => {
    const { ctx } = setup(DOCS, { resource: { success: true, httpStatusCode: 200, stream: 'io3', headers: { 'Content-Type': 'text/html; charset=utf-8' } } }, [{ data: '<html>Sign in</html>', eof: true }])
    const r = await read(ctx)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toMatch(/sign-in or access page/)
  })

  test('without the network route the page fetch is the fallback (an engine that lacks it)', async () => {
    const { ctx, log } = setup(DOCS, {}, [], { text: 'fallback text' })
    const r = await read(ctx)
    expect(r.ok && r.data.text).toContain('fallback text')
    expect(log.some((c) => c.method === 'Runtime.evaluate' && String(c.params?.expression ?? '').includes("credentials:'include'"))).toBe(true)
  })

  test('the read stays read-only and bounded: a huge export is cut at 2 MB', async () => {
    const big = 'x'.repeat(300_000)
    const parts = Array.from({ length: 9 }, (_, i) => ({ data: big, eof: i === 8 }))
    const { host } = setup(DOCS, { resource: { success: true, httpStatusCode: 200, stream: 'io4', headers: {} } }, parts)
    const page = await pageSessionsFor(host).get('t1')
    const out = await readGoogleExport(page, googleExportUrl(DOCS, 'google-docs')!)
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.text.length).toBe(2_000_000)
  })
})

describe('cause 3: chord-free recipes for the canvas editors', () => {
  test('Sheets: Name box, plain keys, formulas, a table in one action, menu clicks; never a chord', () => {
    const g = canvasEditorGuide('google-sheets') ?? ''
    expect(g).toMatch(/Name box/)
    expect(g).toMatch(/starting with "="/)
    expect(g).toMatch(/whole table at once/)
    expect(g).toMatch(/Menus are clicked/)
    expect(g).toMatch(/Never use Ctrl or Alt chords/)
    expect(g).toMatch(/Trying to connect/)
  })
  test('Docs: styles drop-down for a heading, the menu search for a table (the live editor size grid is not clickable), no Ctrl+End', () => {
    const g = canvasEditorGuide('google-docs') ?? ''
    expect(g).toMatch(/styles drop-down/)
    expect(g).toMatch(/Heading 1/)
    expect(g).toMatch(/"Search the menus"/)
    expect(g).toMatch(/Insert Table: 3 columns x 4 rows/)
    expect(g).toMatch(/Tab in the last cell adds a row/)
    expect(g).toMatch(/never use Ctrl\+End/)
  })
  test('other kinds have none (no invented recipes)', () => {
    expect(canvasEditorGuide('figma')).toBeUndefined()
    expect(canvasEditorGuide('canvas')).toBeUndefined()
    expect(canvasEditorGuide('google-slides')).toMatch(/never with keyboard chords/)
  })
})
