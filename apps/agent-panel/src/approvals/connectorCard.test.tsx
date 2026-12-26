// SPDX-License-Identifier: AGPL-3.0-only
// FIX-MENU (23 Nov, defect 3): the connector approval card says what the tool is and what goes to it in plain words: "<Connector> · <tool title>", the arguments as "city: Paris", an annotated read-only tool
// as "Read from <connector>", any other as "Use <connector>: <tool>" (never a claim to change something nobody knows about); a record written before the list existed keeps its old words.
import { describe, expect, it } from 'vitest'
import type { ApprovalRequest } from '@contracts'
import { renderApproval } from './templates'

const card = (actionClass: ApprovalRequest['actionClass'], values: ApprovalRequest['values']) => renderApproval({ tpl: 't', actionClass, values, origin: 'mcp:probe-mcp' })

describe('the connector card', () => {
  it('an unannotated tool: "Use <connector>: <tool>", the connector and tool as one row, the arguments as a short list (never raw JSON)', () => {
    const c = card('connector_write', { connector: 'probe-mcp.lookup_city', connectorName: 'probe-mcp', toolTitle: 'Lookup city', args: '{"city":"Paris"}', argList: 'city: Paris' })
    expect(c.title).toBe('Use probe-mcp: Lookup city')
    expect(c.summary).toBe('Use probe-mcp: Lookup city')
    expect(c.rows.find(r => r.label === 'Tool')!.value).toBe('probe-mcp · Lookup city')
    expect(c.rows.find(r => r.label === 'Sends')!.value).toBe('city: Paris')
    expect(JSON.stringify(c)).not.toContain('{"city"')
    expect(`${c.title} ${c.summary}`).not.toMatch(/change/i)
  })

  it('a tool the server annotates read-only: "Read from <connector>" (the policy still asks; only the words are about what it is)', () => {
    const c = card('connector_write', { connector: 'probe-mcp.lookup_city', connectorName: 'probe-mcp', toolTitle: 'City lookup', toolRead: true, argList: 'city: Paris' })
    expect(c.title).toBe('Read from probe-mcp')
    expect(c.rows.find(r => r.label === 'Tool')!.value).toBe('probe-mcp · City lookup')
    expect(card('connector_read', { connectorName: 'probe-mcp', toolTitle: 'City lookup', toolRead: true }).title).toBe('Read from probe-mcp')
  })

  it('more arguments than fit: "… and N more"; several arguments read as one list', () => {
    const c = card('connector_write', { connectorName: 'probe-mcp', toolTitle: 'Create note', argList: 'text: hello\nunits: metric\nlevel: 3\nflag: true', argMore: 2 })
    expect(c.rows.find(r => r.label === 'Sends')!.value).toBe('text: hello; units: metric; level: 3; flag: true; … and 2 more')
  })

  it('a record written before the readable list existed keeps its raw words', () => {
    const c = card('connector_write', { connector: 'probe-mcp.lookup_city', args: '{"city":"Paris"}' })
    expect(c.summary).toBe('Use probe-mcp.lookup_city')
    expect(c.title).toBe('Change something in a connected app')
    expect(c.rows.find(r => r.label === 'Sends')!.value).toBe('{"city":"Paris"}')
  })
})
