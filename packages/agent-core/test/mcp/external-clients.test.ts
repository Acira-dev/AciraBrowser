// SPDX-License-Identifier: AGPL-3.0-only
// Connecting external agents (AC-15c + competitor item 5): the discovery file (current port, no stale configs), the stdio bridge ("Acira is not
// running" instead of a bare connection error, port and token read at use), one-click config for Claude Desktop (bridge), Gemini CLI, Windsurf,
// Zed, OpenClaw and VS Code besides Claude Code / Codex / Cursor, the .mcpb extension, and the consent + backup rules for writing another
// program's config. Everything runs against a temporary HOME; nothing touches the real one.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyConnect,
  configPath,
  disconnect,
  HARNESSES,
  harnessKind,
  manualSnippets,
  planConnect,
  retargetAddress,
  scanConnection,
  type HarnessId,
  type PathContext,
} from '../../src/mcp/config-writer'
import { DiscoveryFile } from '../../src/mcp/discovery'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { buildMcpb, mcpbManifest, MCPB_CLIENT, readStoredZip } from '../../src/mcp/mcpb'
import { createPlatform, type Platform } from '../../src/mcp/platform'
import { FAKE_TOOLS, memoryStore } from './helpers'

const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'mcp', 'bridge', 'acira-mcp-bridge.cjs')
const URL_ = 'http://127.0.0.1:47821/mcp'
const TOKEN = 'T0kenT0kenT0kenT0kenT0kenT0kenT0kenT0kenT0k'
const PANEL = { senderIsPanel: true }

let home: string
let ctx: PathContext
const platforms: Platform[] = []
const clients: Client[] = []
const blockers: net.Server[] = []

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'acira-ext-'))
  ctx = { home, platform: 'win32', env: { APPDATA: path.join(home, 'AppData', 'Roaming') }, bridge: { command: process.execPath, args: [BRIDGE] } }
})
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => undefined)
  for (const p of platforms.splice(0)) await p.dispose()
  for (const b of blockers.splice(0)) await new Promise<void>((r) => b.close(() => r()))
})

const read = (id: HarnessId) => readFileSync(configPath(id, ctx), 'utf8')
const backups = (id: HarnessId) => readdirSync(path.dirname(configPath(id, ctx))).filter((f) => f.startsWith(`${path.basename(configPath(id, ctx))}.acira-backup-`))

describe('the discovery file', () => {
  it('is written when the endpoint starts and updated when it stops; tokens of bridge clients survive a restart', async () => {
    const file = path.join(home, '.acira', 'mcp.json')
    const d = new DiscoveryFile(file)
    expect(d.read()).toBeUndefined()
    d.markRunning('http://127.0.0.1:47821/mcp', 47821)
    expect(d.read()).toMatchObject({ version: 1, app: 'Acira', running: true, endpoint: 'http://127.0.0.1:47821/mcp', port: 47821, pid: process.pid, clients: {} })
    d.setClientToken('Claude Desktop', 'tok-1')
    d.markStopped()
    expect(d.read()).toMatchObject({ running: false, clients: { 'Claude Desktop': { token: 'tok-1' } } })
    expect(d.read()!.port).toBeUndefined()
    d.markRunning('http://127.0.0.1:47823/mcp', 47823)
    expect(d.read()).toMatchObject({ running: true, port: 47823, clients: { 'Claude Desktop': { token: 'tok-1' } } })
    d.removeClientToken('Claude Desktop')
    expect(d.read()!.clients).toEqual({})
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    // a second Acira cannot mark the first one's endpoint as stopped
    const other = new DiscoveryFile(file, Date.now, process.pid + 1)
    other.markStopped()
    expect(d.read()!.running).toBe(true)
  })

  it('the endpoint publishes its current port, follows a port change, and a revoked pairing leaves the file', async () => {
    const file = path.join(home, 'disc.json')
    const { platform, call, blockerFor } = await mk({ discoveryFile: file, ports: 'moving' })
    await call('mcp.toggle', { enabled: true })
    const p1 = platform.endpoint.port!
    expect(new DiscoveryFile(file).read()).toMatchObject({ running: true, port: p1, endpoint: `http://127.0.0.1:${p1}/mcp` })
    await call('mcp.toggle', { enabled: false })
    expect(new DiscoveryFile(file).read()).toMatchObject({ running: false })
    await blockerFor(p1)
    await call('mcp.toggle', { enabled: true })
    const p2 = platform.endpoint.port!
    expect(p2).not.toBe(p1)
    expect(new DiscoveryFile(file).read()).toMatchObject({ running: true, port: p2 })
  })
})

describe('one-click config for every supported agent (temp HOME)', () => {
  const HTTP: Array<{ id: HarnessId; keyPath: string[]; urlKey: string; extra?: Record<string, unknown>; file: string[] }> = [
    { id: 'claude-code', keyPath: ['mcpServers'], urlKey: 'url', extra: { type: 'http' }, file: ['.claude.json'] },
    { id: 'cursor', keyPath: ['mcpServers'], urlKey: 'url', extra: { type: 'http' }, file: ['.cursor', 'mcp.json'] },
    { id: 'vscode', keyPath: ['servers'], urlKey: 'url', extra: { type: 'http' }, file: ['AppData', 'Roaming', 'Code', 'User', 'mcp.json'] },
    { id: 'gemini-cli', keyPath: ['mcpServers'], urlKey: 'httpUrl', file: ['.gemini', 'settings.json'] },
    { id: 'windsurf', keyPath: ['mcpServers'], urlKey: 'serverUrl', file: ['.codeium', 'windsurf', 'mcp_config.json'] },
    { id: 'zed', keyPath: ['context_servers'], urlKey: 'url', file: ['AppData', 'Roaming', 'Zed', 'settings.json'] },
    { id: 'openclaw', keyPath: ['mcp', 'servers'], urlKey: 'url', extra: { transport: 'streamable-http' }, file: ['.openclaw', 'openclaw.json'] },
  ]
  const dig = (doc: any, keyPath: string[]) => keyPath.reduce((a, k) => a?.[k], doc)

  it('knows every agent, in order, and which ones hold an address', () => {
    expect(HARNESSES.slice(0, 9).map((h) => h.id)).toEqual(['claude-code', 'claude-desktop', 'codex', 'cursor', 'vscode', 'gemini-cli', 'windsurf', 'zed', 'openclaw'])
    expect(HARNESSES.slice(0, 9).filter((h) => harnessKind(h.id) === 'bridge').map((h) => h.id)).toEqual(['claude-desktop'])
  })

  for (const c of HTTP) {
    it(`${c.id}: exact file, entry shape, other settings kept, backup made, disconnect removes only acira`, async () => {
      expect(configPath(c.id, ctx)).toBe(path.join(home, ...c.file))
      const plan0 = await planConnect(c.id, ctx, URL_)
      expect(plan0.kind).toBe('http')
      expect(plan0.keepsAddressCurrent).toBe(true)
      expect(plan0.entryText).toContain('<new token')
      expect(plan0.entryText).toContain(URL_)
      expect(plan0.entryText).not.toMatch(/[A-Za-z0-9_-]{43}/)
      // pre-existing settings and another server must survive
      mkdirSync(path.dirname(configPath(c.id, ctx)), { recursive: true })
      const seed = { theme: 'dark', ...nestedSeed(c.keyPath, { other: { url: 'https://x.example/mcp' } }) }
      writeFileSync(configPath(c.id, ctx), JSON.stringify(seed, null, 2))
      const res = await applyConnect(c.id, { url: URL_, token: TOKEN }, ctx, () => 1234)
      expect(res.created).toBe(false)
      expect(res.backup).toMatch(/\.acira-backup-1234$/)
      expect(JSON.parse(readFileSync(res.backup!, 'utf8'))).toEqual(seed) // the original, byte-for-byte meaning
      const doc = JSON.parse(read(c.id))
      expect(doc.theme).toBe('dark')
      expect(dig(doc, c.keyPath).other).toEqual({ url: 'https://x.example/mcp' })
      expect(dig(doc, c.keyPath).acira).toEqual({ [c.urlKey]: URL_, headers: { Authorization: `Bearer ${TOKEN}` }, ...(c.extra ?? {}) })
      // rescan: connected, then stale when the port moved or the token stopped working
      const tokenOk = (t: string) => t === TOKEN
      expect((await scanConnection(c.id, { url: URL_, tokenOk }, ctx)).state).toBe('connected')
      expect((await scanConnection(c.id, { url: 'http://127.0.0.1:47823/mcp', tokenOk }, ctx)).state).toBe('stale')
      expect((await scanConnection(c.id, { url: URL_, tokenOk: () => false }, ctx)).state).toBe('stale')
      // the address follows a port change, nothing else in the entry or file changes
      const moved = await retargetAddress(c.id, 'http://127.0.0.1:47823/mcp', tokenOk, ctx, () => 5678)
      expect(moved.changed).toBe(true)
      expect(moved.backup).toMatch(/\.acira-backup-5678$/)
      const doc2 = JSON.parse(read(c.id))
      expect(dig(doc2, c.keyPath).acira).toEqual({ [c.urlKey]: 'http://127.0.0.1:47823/mcp', headers: { Authorization: `Bearer ${TOKEN}` }, ...(c.extra ?? {}) })
      expect(dig(doc2, c.keyPath).other).toEqual({ url: 'https://x.example/mcp' })
      expect((await scanConnection(c.id, { url: 'http://127.0.0.1:47823/mcp', tokenOk }, ctx)).state).toBe('connected')
      // a token that no longer authenticates is NOT rewritten (it is not ours to touch)
      expect((await retargetAddress(c.id, URL_, () => false, ctx)).changed).toBe(false)
      const gone = await disconnect(c.id, ctx)
      expect(gone.removed).toBe(true)
      const doc3 = JSON.parse(read(c.id))
      expect(dig(doc3, c.keyPath).acira).toBeUndefined()
      expect(dig(doc3, c.keyPath).other).toEqual({ url: 'https://x.example/mcp' })
      expect(doc3.theme).toBe('dark')
      expect(backups(c.id).length).toBeGreaterThanOrEqual(2)
    })
  }

  it('codex (TOML): address updated in place, token kept, rest of the file untouched', async () => {
    mkdirSync(path.dirname(configPath('codex', ctx)), { recursive: true })
    writeFileSync(configPath('codex', ctx), 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "x"\n')
    await applyConnect('codex', { url: URL_, token: TOKEN }, ctx)
    const moved = await retargetAddress('codex', 'http://127.0.0.1:47823/mcp', (t) => t === TOKEN, ctx)
    expect(moved.changed).toBe(true)
    const text = read('codex')
    expect(text).toContain('model = "gpt-5"')
    expect(text).toContain('[mcp_servers.other]')
    expect(text).toContain('url = "http://127.0.0.1:47823/mcp"')
    expect(text).toContain(`Bearer ${TOKEN}`)
    expect(text).not.toContain('47821')
  })

  it('Zed / VS Code: comments are dropped on rewrite, the plan says so, and the backup keeps them', async () => {
    mkdirSync(path.dirname(configPath('zed', ctx)), { recursive: true })
    const original = '// my zed settings\n{\n  "theme": "One Dark", // dark\n  "context_servers": {}\n}\n'
    writeFileSync(configPath('zed', ctx), original)
    const plan = await planConnect('zed', ctx, URL_)
    expect(plan.rewritesFormatting).toBe(true)
    expect(plan.blocked).toBeUndefined()
    const res = await applyConnect('zed', { url: URL_, token: TOKEN }, ctx)
    expect(readFileSync(res.backup!, 'utf8')).toBe(original)
    expect(JSON.parse(read('zed')).theme).toBe('One Dark')
    expect(read('zed')).not.toContain('// my zed settings')
  })

  it('a config Acira cannot parse (JSON5 with unquoted keys) is never touched; the plan says to use the snippet', async () => {
    mkdirSync(path.dirname(configPath('openclaw', ctx)), { recursive: true })
    const json5 = '{ agents: { defaults: { workspace: "~/w" } }, }\n'
    writeFileSync(configPath('openclaw', ctx), json5)
    const plan = await planConnect('openclaw', ctx, URL_)
    expect(plan.blocked).toMatch(/cannot rewrite safely|by hand/)
    await expect(applyConnect('openclaw', { url: URL_, token: TOKEN }, ctx)).rejects.toBeTruthy()
    expect(read('openclaw')).toBe(json5)
    expect(backups('openclaw')).toHaveLength(0)
  })

  it('Claude Desktop (bridge): the config holds only the launcher; no address and no token anywhere in it', async () => {
    const plan = await planConnect('claude-desktop', ctx, URL_)
    expect(plan.kind).toBe('bridge')
    expect(plan.keepsAddressCurrent).toBe(false)
    expect(plan.disclosure).toMatch(/no address and no token/)
    expect(configPath('claude-desktop', ctx)).toBe(path.join(home, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'))
    await applyConnect('claude-desktop', { url: URL_, token: TOKEN }, ctx)
    const text = read('claude-desktop')
    expect(JSON.parse(text).mcpServers.acira).toEqual({ command: process.execPath, args: [BRIDGE, '--client', 'Claude Desktop'] })
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain('127.0.0.1')
    expect(text).not.toMatch(/Authorization/)
    // retargeting never touches it (nothing to retarget)
    expect((await retargetAddress('claude-desktop', 'http://127.0.0.1:1/mcp', () => true, ctx)).changed).toBe(false)
    // current while the discovery file holds a working token for this client name
    expect((await scanConnection('claude-desktop', { tokenOk: () => false, bridgeOk: () => true }, ctx)).state).toBe('connected')
    expect((await scanConnection('claude-desktop', { tokenOk: () => false, bridgeOk: () => false }, ctx)).state).toBe('stale')
    // without the bridge program there is nothing to launch: blocked, not half-written
    const noBridge: PathContext = { ...ctx, bridge: undefined }
    expect((await planConnect('claude-desktop', noBridge, URL_)).blocked).toMatch(/bridge program/)
    await expect(applyConnect('claude-desktop', { url: URL_, token: TOKEN }, noBridge)).rejects.toThrow(/bridge/)
  })

  it('snippets: one per agent, valid JSON where JSON, token and address in the right field, and the not-running hint on shell/TOML', () => {
    const s = manualSnippets(URL_, TOKEN, { command: 'node', args: ['/x/bridge.cjs'] })
    expect(s.byHarness['gemini-cli'].split('\n').at(-1)).toBe(`gemini mcp add --transport http --header "Authorization: Bearer ${TOKEN}" acira ${URL_}`)
    expect(JSON.parse(s.windsurf).mcpServers.acira.serverUrl).toBe(URL_)
    expect(JSON.parse(s.vscode).servers.acira).toEqual({ url: URL_, headers: { Authorization: `Bearer ${TOKEN}` }, type: 'http' })
    expect(JSON.parse(s.zed).context_servers.acira).toEqual({ url: URL_, headers: { Authorization: `Bearer ${TOKEN}` } })
    expect(JSON.parse(s.openclaw).mcp.servers.acira).toEqual({ url: URL_, transport: 'streamable-http', headers: { Authorization: `Bearer ${TOKEN}` } })
    expect(JSON.parse(s.claudeDesktop!).mcpServers.acira).toEqual({ command: 'node', args: ['/x/bridge.cjs', '--client', 'Claude Desktop'] })
    expect(s.claudeDesktop).not.toContain(TOKEN)
    for (const k of ['claudeCode', 'codex', 'geminiCli'] as const) expect(s[k].split('\n')[0]).toMatch(/^# .*Acira is not running.*start the Acira browser/)
    expect(s.hint).toMatch(/Acira is not running/)
    expect(Object.keys(s.byHarness).sort()).toEqual(HARNESSES.map((h) => h.id).sort())
  })
})

function nestedSeed(keyPath: string[], leaf: Record<string, unknown>): Record<string, unknown> {
  return keyPath.reduceRight<Record<string, unknown>>((acc, k) => ({ [k]: acc }), leaf)
}

// ---------------------------------------------------------------------------------------------------------------------------------
async function mk(o: { discoveryFile?: string; ports?: 'moving' | number[] } = {}) {
  const store = memoryStore()
  const rt = createLocalRuntime({ store, onStartRun: () => ({ runId: 'run_s', chatId: 'chat_s' }) })
  let ports: number[] = [0]
  if (o.ports === 'moving') {
    // a free port to prefer, then "any": when the preferred one is taken the endpoint comes up elsewhere
    const probe = net.createServer()
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()))
    const free = (probe.address() as net.AddressInfo).port
    await new Promise<void>((r) => probe.close(() => r()))
    ports = [free, 0]
  } else if (o.ports) ports = o.ports
  // Q-SEC (deterministic under load): the platform's own log lines are events a test can wait on (e.g. a consented agent config retargeted after a port change)
  const logs: string[] = []
  const logWaiters: Array<{ msg: string; n: number; resolve: () => void }> = []
  const log = (_level: string, msg: string): void => {
    logs.push(msg)
    for (const w of [...logWaiters]) if (logs.filter((x) => x === w.msg).length >= w.n) logWaiters.splice(logWaiters.indexOf(w), 1), w.resolve()
  }
  const countLogged = (msg: string): number => logs.filter((x) => x === msg).length
  const logged = (msg: string, n: number, ms = 30_000): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (countLogged(msg) >= n) return resolve()
      logWaiters.push({ msg, n, resolve })
      setTimeout(() => reject(new Error('no log line: ' + msg)), ms).unref?.()
    })
  const platform = createPlatform({
    store,
    runtime: rt,
    log,
    browserTools: () => FAKE_TOOLS,
    activeProfileId: () => 'p-home',
    ports,
    pathCtx: ctx,
    ...(o.discoveryFile ? { discoveryFile: o.discoveryFile } : {}),
    ...(ctx.bridge ? { bridge: ctx.bridge } : {}),
    version: '9.9.9',
  })
  platforms.push(platform)
  await platform.start()
  const call = async (name: string, payload: unknown, panel = true): Promise<any> => {
    const r = await platform.invoke(name, payload, panel ? PANEL : undefined)
    if (typeof r === 'symbol') throw new Error(`not handled: ${name}`)
    return r
  }
  const blockerFor = async (port: number) => {
    const b = net.createServer()
    await new Promise<void>((r) => b.listen(port, '127.0.0.1', () => r()))
    blockers.push(b)
  }
  return { platform, call, store, blockerFor, logged, countLogged }
}

describe('the panel IPC (mcp.connect) for the new agents', { timeout: 30_000 }, () => {
  it('Gemini CLI: plan -> write needs the confirm; the entry is written with a fresh token; the port is remembered as consented; a port change updates only the address', async () => {
    const file = path.join(home, 'disc.json')
    const { platform, call, blockerFor, logged, countLogged } = await mk({ discoveryFile: file, ports: 'moving' })
    await call('mcp.toggle', { enabled: true })
    const p1 = platform.endpoint.port!
    const plan = await call('mcp.connect', { harness: 'gemini-cli', step: 'plan' }, false)
    expect(plan.plan).toMatchObject({ harness: 'gemini-cli', kind: 'http', keepsAddressCurrent: true })
    expect((await call('mcp.connect', { harness: 'gemini-cli', step: 'write' })).code).toBe('not_confirmed')
    expect((await call('mcp.connect', { harness: 'gemini-cli', step: 'write', confirmed: true }, false)).code).toBe('untrusted_sender')
    expect(existsSync(configPath('gemini-cli', ctx))).toBe(false)
    const out = await call('mcp.connect', { harness: 'gemini-cli', step: 'write', confirmed: true })
    expect(out).toMatchObject({ ok: true, kind: 'http' })
    const entry1 = JSON.parse(read('gemini-cli')).mcpServers.acira
    expect(entry1.httpUrl).toBe(`http://127.0.0.1:${p1}/mcp`)
    expect(platform.endpoint.pairings.peek(entry1.headers.Authorization.replace('Bearer ', ''))).toBe(true)
    // the token of an http agent is NOT copied into the discovery file
    expect(JSON.stringify(new DiscoveryFile(file).read())).not.toContain(entry1.headers.Authorization.replace('Bearer ', ''))

    // Acira restarts and the usual port is busy: the config follows
    const retargeted = countLogged('agent config address updated')
    await call('mcp.toggle', { enabled: false })
    await blockerFor(p1)
    await call('mcp.toggle', { enabled: true })
    const p2 = platform.endpoint.port!
    expect(p2).not.toBe(p1)
    // the rewrite is asynchronous (fire-and-forget on the port change): wait for the platform's own "updated" line, then check the file
    await logged('agent config address updated', retargeted + 1)
    expect(JSON.parse(read('gemini-cli')).mcpServers.acira.httpUrl).toBe(`http://127.0.0.1:${p2}/mcp`)
    const entry2 = JSON.parse(read('gemini-cli')).mcpServers.acira
    expect(entry2.headers).toEqual(entry1.headers)
    // after Disconnect the config is no longer kept current
    await call('mcp.connect', { harness: 'gemini-cli', step: 'disconnect' })
    expect(JSON.parse(read('gemini-cli')).mcpServers.acira).toBeUndefined()
  })

  it('Claude Desktop: the token goes to the discovery file (not the config), the scan says connected, Disconnect and revoke take it away', async () => {
    const file = path.join(home, 'disc.json')
    const { platform, call } = await mk({ discoveryFile: file })
    await call('mcp.toggle', { enabled: true })
    expect((await call('mcp.connect', { harness: 'claude-desktop', step: 'write', confirmed: true })).ok).toBe(true)
    const cfg = read('claude-desktop')
    const tok = new DiscoveryFile(file).read()!.clients['Claude Desktop']!.token
    expect(tok).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(cfg).not.toContain(tok)
    expect(platform.endpoint.pairings.peek(tok)).toBe(true)
    const scan = (await call('mcp.status', { scan: true })).harnesses.find((h: any) => h.harness === 'claude-desktop')
    expect(scan).toMatchObject({ state: 'connected', kind: 'bridge' })
    await call('mcp.connect', { harness: 'claude-desktop', step: 'disconnect' })
    expect(new DiscoveryFile(file).read()!.clients).toEqual({})
    expect(platform.endpoint.pairings.peek(tok)).toBe(false)
  })

  it('without a bridge program or a discovery file the bridge agent cannot be connected, and nothing is written', async () => {
    const saved = ctx.bridge
    ctx = { ...ctx, bridge: undefined }
    const { call } = await mk()
    await call('mcp.toggle', { enabled: true })
    const r = await call('mcp.connect', { harness: 'claude-desktop', step: 'write', confirmed: true })
    expect(r.ok).toBe(false)
    expect(existsSync(configPath('claude-desktop', ctx))).toBe(false)
    ctx = { ...ctx, bridge: saved }
  })
})

describe('the Claude Desktop extension (.mcpb)', () => {
  it('is a zip with a manifest and the bridge program; no token, no address; the pairing is made when it is offered', async () => {
    const file = path.join(home, 'disc.json')
    const { platform, call } = await mk({ discoveryFile: file })
    await call('mcp.toggle', { enabled: true })
    expect((await call('mcp.connect', { harness: 'cursor', step: 'mcpb', confirmed: true })).code).toBe('unknown_agent')
    expect((await call('mcp.connect', { harness: 'claude-desktop', step: 'mcpb' })).code).toBe('not_confirmed')
    expect((await call('mcp.connect', { harness: 'claude-desktop', step: 'mcpb', confirmed: true }, false)).code).toBe('untrusted_sender')
    const out = await call('mcp.connect', { harness: 'claude-desktop', step: 'mcpb', confirmed: true })
    expect(out.ok).toBe(true)
    expect(out.mcpb).toMatchObject({ fileName: 'acira.mcpb', client: MCPB_CLIENT })
    const zip = Buffer.from(out.mcpb.base64, 'base64')
    const files = readStoredZip(zip)
    expect(files.map((f) => f.name)).toEqual(['manifest.json', 'server/index.js'])
    const manifest = JSON.parse(files[0]!.data.toString('utf8'))
    expect(manifest).toMatchObject({ manifest_version: '0.3', name: 'acira', version: '9.9.9', server: { type: 'node', entry_point: 'server/index.js' } })
    expect(manifest.server.mcp_config.args).toEqual(['${__dirname}/server/index.js', '--client', MCPB_CLIENT])
    expect(files[1]!.data.toString('utf8')).toBe(readFileSync(BRIDGE, 'utf8'))
    const tok = new DiscoveryFile(file).read()!.clients[MCPB_CLIENT]!.token
    expect(zip.toString('latin1')).not.toContain(tok)
    expect(zip.toString('utf8')).not.toMatch(/127\.0\.0\.1:\d+/)
    // a second request rotates the token rather than piling up pairings
    const again = await call('mcp.connect', { harness: 'claude-desktop', step: 'mcpb', confirmed: true })
    expect(again.ok).toBe(true)
    expect(platform.endpoint.pairings.list().filter((p) => p.client === MCPB_CLIENT && !p.revokedAt)).toHaveLength(1)
    expect(platform.endpoint.pairings.peek(tok)).toBe(false)
    // a real unzip tool accepts it (bsdtar on Windows/macOS, tar elsewhere); skipped where there is none
    const f = path.join(home, 'acira.mcpb')
    writeFileSync(f, zip)
    const t = spawnSync('tar', ['-tf', f], { encoding: 'utf8' })
    if (t.status === 0) expect(t.stdout.split(/\r?\n/).filter(Boolean).sort()).toEqual(['manifest.json', 'server/index.js'])
  })

  it('mcpbManifest has the fields Claude Desktop needs', () => {
    const m = mcpbManifest('1.2.3') as any
    for (const k of ['manifest_version', 'name', 'display_name', 'version', 'description', 'author', 'server']) expect(m[k], k).toBeTruthy()
    expect(buildMcpb({ bridgeSource: '// x', version: '1.2.3' }).subarray(0, 4).toString('hex')).toBe('504b0304')
  })
})

describe('the bridge program', { timeout: 30_000 }, () => {
  async function bridge(discovery: string, client: string) {
    const c = new Client({ name: 'bridge-test', version: '1.0.0' })
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [BRIDGE, '--client', client, '--discovery', discovery], stderr: 'ignore' }))
    clients.push(c)
    return c
  }
  const textOf = (r: any) => (r.content as Array<{ text?: string }>).map((x) => x.text ?? '').join('')

  it('says "Acira is not running - start it" instead of failing: initialize works, one stub tool, every call returns the sentence', async () => {
    const c = await bridge(path.join(home, 'nope.json'), 'Claude Desktop')
    expect(c.getServerVersion()?.name).toBe('acira-bridge')
    const tools = await c.listTools()
    expect(tools.tools.map((t) => t.name)).toEqual(['acira_not_running'])
    expect(tools.tools[0]!.description).toMatch(/Acira is not running - start it/)
    const r = await c.callTool({ name: 'tabs', arguments: { action: 'list' } })
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/Acira is not running - start it/)
  })

  it('finds Acira through the discovery file, uses the token stored for ITS client name, follows a port change and says so when Acira goes away', async () => {
    const file = path.join(home, 'disc.json')
    const { platform, call, blockerFor } = await mk({ discoveryFile: file, ports: 'moving' })
    await call('mcp.toggle', { enabled: true })
    const c = await bridge(file, MCPB_CLIENT)

    // Acira runs but this agent was never connected: it is told how
    const before = await c.callTool({ name: 'acira_not_running', arguments: {} })
    expect(textOf(before)).toMatch(/not connected in Acira/)

    await call('mcp.connect', { harness: 'claude-desktop', step: 'mcpb', confirmed: true })
    const list = await c.listTools()
    expect(list.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['acira_status', 'acira_await_approval', 'tabs']))
    const status = JSON.parse(textOf(await c.callTool({ name: 'acira_status', arguments: {} })))
    expect(status).toMatchObject({ status: 'ok', client: MCPB_CLIENT })
    expect(platform.endpoint.status().sessions.some((s) => s.client === MCPB_CLIENT)).toBe(true)

    // Acira is turned off: a clear sentence, no stack trace, no hang
    const p1 = platform.endpoint.port!
    await call('mcp.toggle', { enabled: false })
    const down = await c.callTool({ name: 'acira_status', arguments: {} })
    expect(down.isError).toBe(true)
    expect(textOf(down)).toMatch(/Acira is not running - start it/)

    // ...and comes back on another port: the same bridge process finds it
    await blockerFor(p1)
    await call('mcp.toggle', { enabled: true })
    expect(platform.endpoint.port).not.toBe(p1)
    const back = JSON.parse(textOf(await c.callTool({ name: 'acira_status', arguments: {} })))
    expect(back.status).toBe('ok')
  })

  it('a token Acira refuses (removed or replaced) is reported plainly, not as a mystery', async () => {
    const file = path.join(home, 'disc.json')
    const { call } = await mk({ discoveryFile: file })
    await call('mcp.toggle', { enabled: true })
    await call('mcp.connect', { harness: 'claude-desktop', step: 'mcpb', confirmed: true })
    const d = new DiscoveryFile(file)
    d.setClientToken(MCPB_CLIENT, 'wrong-token-wrong-token-wrong-token-wrong-0')
    const c = await bridge(file, MCPB_CLIENT)
    const r = await c.callTool({ name: 'acira_status', arguments: {} })
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/refused this agent's access token/)
  })
})
