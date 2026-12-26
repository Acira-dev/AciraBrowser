// SPDX-License-Identifier: AGPL-3.0-only
// S3 security review (SEC-M2): the stdio bridge reads Acira's discovery file and sends the agent's access token to the address in it.
// A discovery file that points at anything other than Acira's own local endpoint (damaged, tampered, written by another program) must be
// treated as "Acira is not running": the token goes nowhere, and the agent gets the normal "start Acira" sentence.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'mcp', 'bridge', 'acira-mcp-bridge.cjs')
const SECRET = 'tok_' + 'a'.repeat(40)

let dir = ''
let squatter: http.Server | undefined
const seen: Array<{ url: string; auth: string }> = []
const clients: Client[] = []

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'acira-bridge-sec-'))
  seen.length = 0
})
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => undefined)
  await new Promise<void>((r) => (squatter ? (squatter.closeAllConnections?.(), squatter.close(() => r())) : r()))
  squatter = undefined
  rmSync(dir, { recursive: true, force: true })
})

/** A listener that records everything it is sent: whatever a hostile program would see if the bridge talked to it. */
async function listen(host: string): Promise<number> {
  squatter = http.createServer((req, res) => {
    seen.push({ url: req.url ?? '', auth: String(req.headers.authorization ?? '') })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise<void>((r) => squatter!.listen(0, host, r))
  return (squatter!.address() as { port: number }).port
}

async function bridgeFor(endpoint: string) {
  const file = path.join(dir, 'mcp.json')
  writeFileSync(file, JSON.stringify({ version: 1, app: 'Acira', running: true, endpoint, port: 1, pid: process.pid, startedAt: 1, updatedAt: 1, clients: { 'Claude Desktop': { token: SECRET } } }))
  const c = new Client({ name: 'sec-test', version: '1.0.0' })
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [BRIDGE, '--client', 'Claude Desktop', '--discovery', file], stderr: 'ignore' }))
  clients.push(c)
  return c
}
const textOf = (r: any) => (r.content as Array<{ text?: string }>).map((x) => x.text ?? '').join('')

describe('the bridge only sends the token to Acira\'s own local endpoint', () => {
  it('a discovery file pointing at another path, another loopback address, a URL with credentials or a query is "not running"; nothing is sent', async () => {
    const port = await listen('0.0.0.0')
    for (const endpoint of [`http://127.0.0.1:${port}/evil`, `http://127.0.0.2:${port}/mcp`, `http://u:p@127.0.0.1:${port}/mcp`, `http://127.0.0.1:${port}/mcp?x=1`, `https://127.0.0.1:${port}/mcp`, 'http://203.0.113.9:47821/mcp', 'http://evil.example:47821/mcp']) {
      const c = await bridgeFor(endpoint)
      const tools = await c.listTools()
      expect(tools.tools.map((t) => t.name), endpoint).toEqual(['acira_not_running'])
      const r = await c.callTool({ name: 'tabs', arguments: { action: 'list' } })
      expect(r.isError).toBe(true)
      expect(textOf(r)).toMatch(/Acira is not running/)
      await c.close()
    }
    expect(seen, 'the token must not reach any of them').toEqual([])
  })

  it('the real shape (http, 127.0.0.1, numeric port, /mcp) is still used', async () => {
    const port = await listen('127.0.0.1')
    const c = await bridgeFor(`http://127.0.0.1:${port}/mcp`)
    await c.listTools().catch(() => undefined) // the stand-in is not an MCP server; only the request matters here
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((s) => s.url === '/mcp' && s.auth === `Bearer ${SECRET}`)).toBe(true)
  })
})
