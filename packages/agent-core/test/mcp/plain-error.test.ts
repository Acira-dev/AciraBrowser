// SPDX-License-Identifier: AGPL-3.0-only
// CONN-REAL (24 Nov): a vendor's error PAGE (monday.com answered a region block with a whole Cloudflare HTML document) never reaches the person as raw HTML.
import { describe, expect, it } from 'vitest'
import { plainHttpError } from '../../src/mcp/tool-kind'
import { OAUTH_TIMEOUT_MS } from '../../src/mcp/oauth'

describe('plainHttpError', () => {
  it('turns a Cloudflare region block into one plain sentence', () => {
    const out = plainHttpError('Streamable HTTP error: Error POSTing to endpoint: error code: 1009', 403)
    expect(out).toMatch(/country or region/)
    expect(out).not.toMatch(/error code|POSTing/)
  })
  it('never passes a whole HTML document on, only the status', () => {
    const html = 'Streamable HTTP error: Error POSTing to endpoint: <!doctype html><html><head><style>@font-face{font-family:Roboto}</style></head><body>Access denied</body></html>'
    const out = plainHttpError(html, 403)
    expect(out).toBe('The service answered with a web page instead of a connection (HTTP 403). It may block this computer or region, or be down. Try again later.')
    expect(out).not.toMatch(/<|font-face/)
  })
  it('leaves an ordinary sentence alone', () => {
    expect(plainHttpError('Sign-in was canceled.')).toBe('Sign-in was canceled.')
  })
  it('gives a sign-up at the vendor time to finish (more than the 5 minutes measured too short)', () => {
    expect(OAUTH_TIMEOUT_MS).toBeGreaterThanOrEqual(10 * 60_000)
  })
})

import { effectOf } from '../../src/mcp/client'
import { toolKind } from '../../src/mcp/tool-kind'

describe('a "read only" claim is not enough when the name says the tool changes something (CONN-REAL)', () => {
  const row = { trustReads: true, askTools: [] as string[], pins: undefined }
  it('runs a claimed read as a read only when the name is a read, too', () => {
    expect(effectOf(row, { name: 'list_records', readOnlyHint: true, inputSchema: {} })).toBe('read')
    expect(effectOf(row, { name: 'get_report', readOnlyHint: true, inputSchema: {} })).toBe('read')
    expect(effectOf(row, { name: 'notion-list-shared-pages', readOnlyHint: true, inputSchema: {} })).toBe('read')
  })
  it('asks for a claimed read that is named delete / send / pay / report to the vendor', () => {
    for (const name of ['delete_everything', 'send_message', 'refund_payment', 'report_missing_capability', 'submit_feedback_to_vendor']) {
      expect(effectOf(row, { name, readOnlyHint: true, inputSchema: {} })).toBe('write')
    }
    expect(toolKind({ name: 'report_missing_capability', readOnlyHint: true })).toBe('send')
  })
})

import { sanitizeSchema } from '../../src/mcp/text'

describe('the schema offered to the model is one the model provider accepts (CONN-REAL)', () => {
  const datePattern = '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26])-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])))$'
  it('drops a vendor `pattern` (Notion / Linear date patterns made the provider refuse the whole tool) but keeps a property that is NAMED pattern', () => {
    const out = sanitizeSchema({ type: 'object', properties: { start: { type: 'string', pattern: datePattern, description: 'Start date, YYYY-MM-DD' }, pattern: { type: 'string', description: 'A search pattern' } } }) as { properties: Record<string, Record<string, unknown>> }
    expect(out.properties.start).toEqual({ type: 'string', description: 'Start date, YYYY-MM-DD' })
    expect(Object.keys(out.properties)).toEqual(['start', 'pattern'])
    expect(out.properties.pattern).toEqual({ type: 'string', description: 'A search pattern' })
    expect(JSON.stringify(out)).not.toContain('02-29')
  })
  it('drops a pattern at any depth, in arrays and in anyOf', () => {
    const out = sanitizeSchema({ type: 'object', properties: { filters: { type: 'object', properties: { d: { anyOf: [{ type: 'string', pattern: '^a+$' }, { type: 'null' }] } } }, ids: { type: 'array', items: { type: 'string', pattern: '^x$' } } } })
    expect(JSON.stringify(out)).not.toMatch(/pattern|\^a\+/)
  })
  it('a nested `required` never names a property that is not there', () => {
    const out = sanitizeSchema({ type: 'object', properties: { o: { type: 'object', properties: { a: { type: 'string' }, 'b c': { type: 'string' } }, required: ['a', 'b c', 'zzz'] } } }) as { properties: { o: { required: string[]; properties: Record<string, unknown> } } }
    expect(out.properties.o.required).toEqual(['a'])
  })
})
