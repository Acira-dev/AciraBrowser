// SPDX-License-Identifier: AGPL-3.0-only
// The discovery file (AC-15c): where an external agent's launcher finds the CURRENT address of Acira's local endpoint.
// The endpoint listens on 127.0.0.1:47821 when it can and a fallback port when it cannot, and it only exists while Acira runs, so an address
// written once into an agent's own config goes stale. This file is rewritten every time the endpoint starts or stops:
//   { version, app, running, endpoint, port, pid, startedAt, updatedAt, clients: { "<client name>": { token } } }
// `clients` holds the access token ONLY of agents that connect through the Acira bridge program (stdio launchers such as Claude Desktop,
// whose config therefore contains no address and no token at all). HTTP agents (Claude Code, Codex, Cursor, ...) keep their own token in their
// own config as before; this file never lists those. The file is mode 0600 in the user's own directory, written atomically, and only a
// pairing that Acira created can appear in it; revoking the pairing removes it.
//
// Default location: ~/.acira/mcp.json. Tests and isolated runs pass another path.

import { randomBytes } from 'node:crypto'
import { promises as fsp, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface DiscoveryDoc {
  version: 1
  app: 'Acira'
  running: boolean
  endpoint?: string
  port?: number
  pid?: number
  startedAt?: number
  updatedAt: number
  clients: Record<string, { token: string }>
}

export function defaultDiscoveryPath(home: string = os.homedir()): string {
  return path.join(home, '.acira', 'mcp.json')
}

export class DiscoveryFile {
  constructor(
    readonly file: string,
    private readonly now: () => number = Date.now,
    private readonly pid: number = process.pid,
  ) {}

  read(): DiscoveryDoc | undefined {
    try {
      const v = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<DiscoveryDoc>
      if (v && typeof v === 'object' && v.version === 1) return { ...v, clients: v.clients && typeof v.clients === 'object' ? v.clients : {} } as DiscoveryDoc
    } catch {
      /* missing or unreadable: start fresh */
    }
    return undefined
  }

  private write(doc: DiscoveryDoc): void {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp-${randomBytes(4).toString('hex')}`
    try {
      writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, this.file)
    } catch (e) {
      rmSync(tmp, { force: true })
      throw e
    }
  }

  /** The endpoint is up on this port (called after it bound). Keeps the clients' tokens. */
  markRunning(endpoint: string, port: number): void {
    const prev = this.read()
    this.write({ version: 1, app: 'Acira', running: true, endpoint, port, pid: this.pid, startedAt: this.now(), updatedAt: this.now(), clients: prev?.clients ?? {} })
  }

  /** The endpoint closed (Acira quit or the person turned it off). */
  markStopped(): void {
    const prev = this.read()
    if (!prev) return
    // Only the process that wrote "running" may write "stopped": a second Acira must not mark the first one's endpoint down.
    if (prev.running && prev.pid !== undefined && prev.pid !== this.pid) return
    const { endpoint: _e, port: _p, pid: _pid, startedAt: _s, ...rest } = prev
    this.write({ ...rest, running: false, updatedAt: this.now() })
  }

  setClientToken(client: string, token: string): void {
    const prev = this.read() ?? { version: 1 as const, app: 'Acira' as const, running: false, updatedAt: this.now(), clients: {} }
    this.write({ ...prev, updatedAt: this.now(), clients: { ...prev.clients, [client]: { token } } })
  }

  removeClientToken(client: string): void {
    const prev = this.read()
    if (!prev || !(client in prev.clients)) return
    const { [client]: _gone, ...rest } = prev.clients
    this.write({ ...prev, updatedAt: this.now(), clients: rest })
  }

  /** True when `token` is the one stored for `client`. */
  hasToken(client: string, token: string): boolean {
    return this.read()?.clients[client]?.token === token
  }

  async remove(): Promise<void> {
    await fsp.rm(this.file, { force: true })
  }
}
