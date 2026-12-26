// SPDX-License-Identifier: AGPL-3.0-only
// The one place a connector's program is started: a stdio connector (`npx -y some-server`) is started by the MCP SDK's StdioClientTransport. The bundle aliases the SDK's `cross-spawn` to
// src/mcp/spawn-direct.ts, which never starts cmd.exe (founder ruling, 3 Dec 2026): a Windows .cmd / .bat file (npx.cmd) is refused, a native program starts. The command and its arguments
// must come ONLY from the connector the person typed in the panel and confirmed: never from a model, a page, a skill, a schedule, memory, an external agent or the connector catalog.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ConnectorManager } from '../../src/mcp/client'
import { memoryStore } from './helpers'

const SRC = join(__dirname, '..', '..', 'src')
const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const p = join(dir, name); return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(name) ? [p] : [] })
const rel = (p: string): string => p.slice(SRC.length + 1).replace(/\\/g, '/')
const sources = walk(SRC).map((p) => ({ file: rel(p), text: readFileSync(p, 'utf8') }))
const client = sources.find((s) => s.file === 'mcp/client.ts')!.text
const ipc = sources.find((s) => s.file === 'mcp/ipc.ts')!.text
const sitesOf = (pattern: RegExp): string[] => sources.filter((s) => pattern.test(s.text)).map((s) => s.file).sort()

const managers: ConnectorManager[] = []
afterEach(async () => { for (const m of managers.splice(0)) await m.dispose() })

describe('the stdio connector\'s command comes only from the panel, and only a confirmed one runs', () => {
  it('there is exactly one place a child is started for a connector, and its command and args are the saved row\'s', () => {
    expect(sitesOf(/new StdioClientTransport\(/)).toEqual(['mcp/client.ts'])
    expect(client.match(/new StdioClientTransport\(/g)).toHaveLength(1)
    const at = client.indexOf('new StdioClientTransport(')
    const options = client.slice(at, client.indexOf('\n    })', at) + 7)
    expect(options).toMatch(/command: row\.command!,/)
    expect(options).toMatch(/args: row\.args \?\? \[\],/)
    expect(options).toMatch(/env: \{ \.\.\.getDefaultEnvironment\(\), \.\.\.\(secret\.env \?\? \{\}\) \},/) // the SDK's default environment plus what the person typed for THIS connector
    expect(options).not.toMatch(/process\.env|shell|input|prompt|model|page/i)
  })

  it('the row\'s command and args are written in one place (add), from the panel payload', () => {
    expect(client.match(/row\.command = /g)).toHaveLength(1)
    expect(client.match(/row\.args = /g)).toHaveLength(1)
    expect(client).toMatch(/const command = \(input\.command \?\? ''\)\.trim\(\)[\s\S]{0,200}row\.command = command\s*\n\s*row\.args = \(input\.args \?\? \[\]\)\.map\(String\)\.slice\(0, 64\)/)
    // nothing else assigns a command or args to a stored connector row
    for (const s of sources) if (s.file !== 'mcp/client.ts') expect(s.text, s.file).not.toMatch(/\brow\.(command|args)\s*=|transport:\s*'stdio'\s*,\s*command/)
  })

  it('who can call add: the panel only (the sender check is its first line), with a strict schema; the catalog and the managed platforms add http connectors only', () => {
    expect(ipc).toMatch(/'connectors\.add': async \(p, ctx\) => \{\s*\n\s*if \(ctx\?\.senderIsPanel !== true\) return untrusted\(\)/)
    expect(ipc).toMatch(/transport: z\.enum\(\['http', 'stdio'\]\),\s*\n[\s\S]{0,400}command: z\.string\(\)\.max\(1024\)\.optional\(\),\s*\n\s*args: z\.array\(z\.string\(\)\.max\(2048\)\)\.max\(64\)\.optional\(\),[\s\S]{0,700}\.strict\(\)/)
    expect(sitesOf(/connectors\.add\(/)).toEqual(['mcp/integrations/platforms/manager.ts', 'mcp/ipc.ts'])
    const manager = sources.find((s) => s.file === 'mcp/integrations/platforms/manager.ts')!.text
    const adds = manager.split('\n').filter((line) => /connectors\.add\(/.test(line))
    expect(adds.length).toBeGreaterThanOrEqual(3)
    for (const a of adds) { expect(a).toMatch(/transport: 'http'/); expect(a).not.toMatch(/command|stdio/) }
    // the catalog branch of the panel's add builds http inputs only
    const catalog = ipc.slice(ipc.indexOf("'catalogId' in p"), ipc.indexOf('const r = z', ipc.indexOf("'catalogId' in p")))
    expect(catalog).not.toMatch(/stdio|command/)
    // no tool, skill, schedule, memory or external-agent code reaches the connector service's add
    for (const s of sources) if (!/^mcp\/(client|ipc)\.ts$|^mcp\/integrations\/platforms\/manager\.ts$/.test(s.file)) expect(s.text, s.file).not.toMatch(/\.connectors\??\.add\(|connectors\.add\(/)
  })

  it('a stdio connector is only started after the person confirmed that exact command line, and any change to it lapses the confirmation', async () => {
    expect(client).toMatch(/private confirmed\(row: ConnectorRow\): boolean \{\s*\n\s*return !!row\.confirmedHash && row\.confirmedHash === specHash\(row\)/)
    expect(client).toMatch(/const base = \{ t: c\.transport, u: c\.url \?\? '', c: c\.command \?\? '', a: c\.args \?\? \[\]/) // the hash covers the command and every argument
    expect(client).toMatch(/if \(!row \|\| !row\.enabled \|\| !this\.confirmed\(row\)\) throw new ConnectorError\('not_confirmed', 'This connector is not running\.'\)/) // the connect path
    const store = memoryStore()
    const m = new ConnectorManager({ store, secrets: { available: () => true, encrypt: (p) => `enc:${p}`, decrypt: (c) => c.slice(4) }, registry: { registerTool() {}, unregisterTool() {} } })
    managers.push(m)
    const v = m.add({ name: 'echo', transport: 'stdio', command: process.execPath, args: ['-e', 'process.exit(0)'] })
    await expect(m.setEnabled(v.id, true)).rejects.toMatchObject({ code: 'not_confirmed' }) // typed, not started
    // the stored row is changed behind the panel's back (a different program): the old confirmation is void
    const repo = store.repo<{ id: string; command?: string; args?: string[]; confirmedHash?: string; enabled: boolean }>('connectors')
    await m.confirm(v.id, v.commandLine).catch(() => undefined)
    const confirmed = repo.get(v.id)!
    expect(confirmed.confirmedHash).toBeTruthy()
    repo.put({ ...confirmed, command: 'C:\\Windows\\System32\\calc.exe', args: [] })
    await expect(m.setEnabled(v.id, false)).resolves.toBeDefined()
    await expect(m.setEnabled(v.id, true)).rejects.toMatchObject({ code: 'not_confirmed' }) // a changed command is not the confirmed one
  })

  it('cross-spawn is only reached through the MCP SDK\'s stdio transport: no other module of agent-core requires it', () => {
    expect(sitesOf(/from ['"]cross-spawn|require\(['"]cross-spawn|import\(['"]cross-spawn/)).toEqual([]) // acp/launch.ts only names it in a comment (its own escaping is tested in acp/spawn-argv.test.ts)
    expect(sitesOf(/@modelcontextprotocol\/sdk\/client\/stdio/)).toEqual(['mcp/client.ts'])
  })

  it('the bundle starts the SDK\'s program through spawn-direct (never cross-spawn\'s command prompt)', async () => {
    const build = readFileSync(join(__dirname, '..', '..', 'scripts', 'build.mjs'), 'utf8')
    expect(build).toMatch(/alias: \{ 'cross-spawn': path\.join\(root, 'src\/mcp\/spawn-direct\.ts'\) \}/)
    const direct = readFileSync(join(SRC, 'mcp', 'spawn-direct.ts'), 'utf8').split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n')
    expect(direct).toMatch(/shell: false/)
    expect(direct).not.toMatch(/cmd\.exe|ComSpec|shell: true/)
    const { default: spawn, SHIM_REFUSAL, refusedOnWindows } = await import('../../src/mcp/spawn-direct')
    const was = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      expect(() => spawn('C:\\nvm\\npx.cmd', ['-y', 'x'])).toThrow(SHIM_REFUSAL)
      expect(() => spawn('C:\\tools\\run.BAT', [])).toThrow(SHIM_REFUSAL)
      for (const name of ['cmd', 'CMD.EXE', 'C:\\Windows\\System32\\cmd.exe', 'powershell.exe', 'pwsh', 'wscript', 'mshta.exe', 'x.cmd.', 'x.cmd  ', 'x.bat. .']) expect(() => spawn(name, ['/c', 'npx']), name).toThrow(SHIM_REFUSAL)
      for (const name of ['npx', 'node.exe', 'C:\\tools\\server.exe', 'cmdr.exe']) expect(refusedOnWindows(name), name).toBe(false)
    } finally { Object.defineProperty(process, 'platform', was) }
  })
})
