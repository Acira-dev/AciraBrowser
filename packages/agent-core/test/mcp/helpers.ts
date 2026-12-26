// SPDX-License-Identifier: AGPL-3.0-only
import http from 'node:http'
import { z } from 'zod'
import type { AciraTool, ActionFacts, Repo, RunEvent, Store, ToolResult } from '../../src/contracts'

export function memoryStore(): Store & { eventLog: RunEvent[]; tables: Map<string, Map<string, any>> } {
  const tables = new Map<string, Map<string, any>>()
  const eventLog: RunEvent[] = []
  const repo = <T extends { id: string }>(table: string): Repo<T> => {
    let t = tables.get(table)
    if (!t) tables.set(table, (t = new Map()))
    const m = t
    return {
      get: (id) => (m.has(id) ? structuredClone(m.get(id)) : undefined),
      list: (filter) =>
        [...m.values()]
          .filter((r) => !filter || Object.entries(filter).every(([k, v]) => (r as any)[k] === v))
          .map((r) => structuredClone(r)),
      put: (row) => void m.set(row.id, structuredClone(row)),
      delete: (id) => void m.delete(id),
    }
  }
  return {
    tables,
    eventLog,
    repo,
    appendEvent: (e) => void eventLog.push(e),
    events: (runId) => eventLog.filter((e) => e.runId === runId),
    saveFrame: () => '',
    transaction: (fn) => fn(),
  }
}

const baseFacts = (tool: string): ActionFacts => ({ tool, kind: 'read', effect: 'read' })

export function fakeTool(name: string, effect: 'read' | 'write' = 'read'): AciraTool {
  return {
    name,
    description: `fake ${name}`,
    inputSchema: z.object({ url: z.string().optional(), tab: z.string().optional(), action: z.string().optional() }).strict(),
    effect,
    async facts() {
      return baseFacts(name)
    },
    async run(): Promise<ToolResult> {
      return { ok: true, delivery: 'done', data: { text: 'ran' } }
    },
  }
}

export const FAKE_TOOLS = [fakeTool('tabs', 'write'), fakeTool('navigate', 'write'), fakeTool('snapshot', 'read'), fakeTool('read', 'read'), fakeTool('act', 'write')]

export interface RawResponse {
  status: number
  headers: http.IncomingHttpHeaders
  body: string
}

/** Raw HTTP so tests can set Host/Origin freely (fetch forbids them). */
export function rawRequest(opts: {
  port: number
  method?: string
  path?: string
  headers?: Record<string, string>
  body?: string | Buffer
}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: opts.port, method: opts.method ?? 'POST', path: opts.path ?? '/mcp', headers: opts.headers },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    req.on('error', reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

export const INITIALIZE_BODY = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test-client', version: '1.0.0' } },
})

export function until<T>(fn: () => T | undefined | false, timeoutMs = 3000): Promise<T> {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      const v = fn()
      if (v) return resolve(v as T)
      if (Date.now() - start > timeoutMs) return reject(new Error('until: timed out'))
      setTimeout(tick, 10)
    }
    tick()
  })
}
