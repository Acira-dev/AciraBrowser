// SPDX-License-Identifier: AGPL-3.0-only
// One-click Connect for the second batch of agents (OpenCode, Antigravity, VS Code Insiders, Cline, Goose, Kiro, Roo Code, Amazon Q, Trae,
// LibreChat, Witsy, Enconvo, BoltAI, Tome): exact file per platform, exact entry shape, the rest of the file kept, backup, scan, address update,
// disconnect, and the YAML text surgery (Goose, LibreChat). Everything runs against a temporary HOME; nothing touches the real one.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyConnect,
  configPath,
  disconnect,
  HARNESSES,
  harnessKind,
  manualSnippets,
  planConnect,
  readYamlEntry,
  removeYamlEntry,
  retargetAddress,
  scanConnection,
  upsertYamlEntry,
  type HarnessId,
  type PathContext,
} from '../../src/mcp/config-writer'

const URL_ = 'http://127.0.0.1:47821/mcp'
const URL2 = 'http://127.0.0.1:48000/mcp'
const TOKEN = 'T0kenT0kenT0kenT0kenT0kenT0kenT0kenT0kenT0k'
const BRIDGE = { command: process.execPath, args: ['C:\\acira\\bridge\\acira-mcp-bridge.cjs'] }
const BEARER = { Authorization: `Bearer ${TOKEN}` }

let home: string
let ctx: PathContext
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'acira-more-'))
  ctx = { home, platform: 'win32', env: { APPDATA: path.join(home, 'AppData', 'Roaming') }, bridge: BRIDGE }
})

const put = (id: HarnessId, text: string, c: PathContext = ctx) => {
  const f = configPath(id, c)
  mkdirSync(path.dirname(f), { recursive: true })
  writeFileSync(f, text)
  return f
}
const read = (id: HarnessId, c: PathContext = ctx) => readFileSync(configPath(id, c), 'utf8')
const backups = (id: HarnessId) => readdirSync(path.dirname(configPath(id, ctx))).filter((f) => f.startsWith(`${path.basename(configPath(id, ctx))}.acira-backup-`))
const scan = (id: HarnessId, o: { tokenOk?: (t: string) => boolean; bridgeOk?: (c: string) => boolean } = {}, c: PathContext = ctx) =>
  scanConnection(id, { url: URL_, tokenOk: o.tokenOk ?? ((t) => t === TOKEN), bridgeOk: o.bridgeOk ?? (() => true) }, c)
const dig = (doc: any, keyPath: string[]) => keyPath.reduce((a, k) => a?.[k], doc)
const nameOf = (id: HarnessId) => HARNESSES.find((h) => h.id === id)!.name

describe('the catalog of agents', () => {
  it('lists the 14 new agents after the 9 popular ones, with the expected kind', () => {
    const ids = HARNESSES.map((h) => h.id)
    expect(ids.slice(9)).toEqual(['opencode', 'antigravity', 'vscode-insiders', 'cline', 'goose', 'kiro', 'roo-code', 'amazon-q', 'trae', 'librechat', 'witsy', 'enconvo', 'boltai', 'tome'])
    expect(new Set(ids).size).toBe(ids.length)
    const bridge = HARNESSES.filter((h) => harnessKind(h.id) === 'bridge').map((h) => h.id)
    expect(bridge).toEqual(['claude-desktop', 'goose', 'amazon-q', 'trae', 'witsy', 'enconvo', 'boltai', 'tome'])
  })
})

describe('exact config file per platform', () => {
  const ctxFor = (platform: NodeJS.Platform): PathContext => ({ home, platform, env: platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming') } : {} })
  const app = (platform: NodeJS.Platform) => (platform === 'win32' ? path.join(home, 'AppData', 'Roaming') : platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : path.join(home, '.config'))
  const expected = (id: HarnessId, platform: NodeJS.Platform): string => {
    const a = app(platform)
    switch (id) {
      case 'opencode': return path.join(home, '.config', 'opencode', 'opencode.json')
      case 'antigravity': return path.join(home, '.gemini', 'config', 'mcp_config.json')
      case 'vscode-insiders': return path.join(a, 'Code - Insiders', 'User', 'mcp.json')
      case 'cline': return path.join(a, 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json')
      case 'goose': return platform === 'win32' ? path.join(a, 'Block', 'goose', 'config', 'config.yaml') : path.join(home, '.config', 'goose', 'config.yaml')
      case 'kiro': return path.join(home, '.kiro', 'settings', 'mcp.json')
      case 'roo-code': return path.join(a, 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'mcp_settings.json')
      case 'amazon-q': return path.join(home, '.aws', 'amazonq', 'mcp.json')
      case 'trae': return path.join(a, 'Trae', 'User', 'mcp.json')
      case 'librechat': return path.join(home, 'LibreChat', 'librechat.yaml')
      case 'witsy': return path.join(a, 'Witsy', 'settings.json')
      case 'enconvo': return path.join(home, '.config', 'enconvo', 'mcp_config.json')
      case 'boltai': return path.join(home, '.boltai', 'mcp.json')
      case 'tome': return path.join(home, '.tome', 'mcp_config.json')
      default: throw new Error(id)
    }
  }
  for (const h of HARNESSES.slice(9)) {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      it(`${h.id} on ${platform}`, () => {
        expect(configPath(h.id, ctxFor(platform))).toBe(expected(h.id, platform))
      })
    }
  }

  it('honors XDG_CONFIG_HOME (OpenCode, Goose, Cline) and LIBRECHAT_CONFIG_DIR on Linux', () => {
    const x = path.join(home, 'xdg')
    const lin: PathContext = { home, platform: 'linux', env: { XDG_CONFIG_HOME: x } }
    expect(configPath('opencode', lin)).toBe(path.join(x, 'opencode', 'opencode.json'))
    expect(configPath('goose', lin)).toBe(path.join(x, 'goose', 'config.yaml'))
    expect(configPath('cline', lin)).toBe(path.join(x, 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'))
    // LibreChat: the first file that exists wins (configured dir, then ~/LibreChat); with neither, the configured dir is the one named
    const lc = path.join(home, 'lc')
    const withDir: PathContext = { home, platform: 'linux', env: { LIBRECHAT_CONFIG_DIR: lc } }
    expect(configPath('librechat', withDir)).toBe(path.join(lc, 'LibreChat', 'librechat.yaml'))
    mkdirSync(path.join(home, 'LibreChat'), { recursive: true })
    writeFileSync(path.join(home, 'LibreChat', 'librechat.yaml'), 'version: 1\n')
    expect(configPath('librechat', withDir)).toBe(path.join(home, 'LibreChat', 'librechat.yaml'))
    mkdirSync(path.join(lc, 'LibreChat'), { recursive: true })
    writeFileSync(path.join(lc, 'LibreChat', 'librechat.yaml'), 'version: 1\n')
    expect(configPath('librechat', withDir)).toBe(path.join(lc, 'LibreChat', 'librechat.yaml'))
  })
})

const HTTP_JSON: Array<{ id: HarnessId; keyPath: string[]; entry: Record<string, unknown>; urlKey: string }> = [
  { id: 'opencode', keyPath: ['mcp', 'servers'], urlKey: 'url', entry: { type: 'remote', url: URL_, oauth: false, headers: BEARER } },
  { id: 'antigravity', keyPath: ['mcpServers'], urlKey: 'serverUrl', entry: { serverUrl: URL_, headers: BEARER } },
  { id: 'vscode-insiders', keyPath: ['servers'], urlKey: 'url', entry: { url: URL_, headers: BEARER, type: 'http' } },
  { id: 'cline', keyPath: ['mcpServers'], urlKey: 'url', entry: { type: 'streamableHttp', url: URL_, headers: BEARER, disabled: false, autoApprove: [] } },
  { id: 'kiro', keyPath: ['mcpServers'], urlKey: 'url', entry: { url: URL_, headers: BEARER } },
  { id: 'roo-code', keyPath: ['mcpServers'], urlKey: 'url', entry: { type: 'streamable-http', url: URL_, headers: BEARER } },
]

describe('JSON agents that hold the address and token', () => {
  for (const c of HTTP_JSON) {
    it(`${c.id}: exact entry, the rest of the file kept, backup, scan, address update, disconnect removes only acira`, async () => {
      const seed: any = { other: { keep: 1 } }
      let cur = seed
      for (const k of c.keyPath.slice(0, -1)) cur = cur[k] = {}
      cur[c.keyPath.at(-1)!] = { existing: { command: 'x', args: ['1'] } }
      put(c.id, JSON.stringify(seed, null, 2))

      const plan = await planConnect(c.id, ctx, URL_)
      expect(plan).toMatchObject({ harness: c.id, name: nameOf(c.id), fileExists: true, existingEntry: false, kind: 'http', keepsAddressCurrent: true, format: 'json' })
      expect(plan.blocked).toBeUndefined()
      expect(plan.file).toBe(configPath(c.id, ctx))
      expect(plan.entryText).not.toContain(TOKEN)
      expect(plan.entryText).toContain('<new token, shown once>')
      expect(plan.entryText).toContain(URL_)

      const res = await applyConnect(c.id, { url: URL_, token: TOKEN }, ctx, () => 111)
      expect(res.created).toBe(false)
      expect(res.backup).toBeTruthy()
      expect(backups(c.id)).toHaveLength(1)
      const doc = JSON.parse(read(c.id))
      expect(doc.other).toEqual({ keep: 1 })
      expect(dig(doc, c.keyPath).existing).toEqual({ command: 'x', args: ['1'] })
      expect(dig(doc, c.keyPath).acira).toEqual(c.entry)

      expect(await scan(c.id)).toMatchObject({ detected: true, state: 'connected', kind: 'http' })
      expect((await scan(c.id, { tokenOk: () => false })).state).toBe('stale')

      // the port changed: only this entry's address moves, a backup is made first
      const moved = await retargetAddress(c.id, URL2, (t) => t === TOKEN, ctx, () => 222)
      expect(moved.changed).toBe(true)
      const after = JSON.parse(read(c.id))
      expect(dig(after, c.keyPath).acira).toEqual({ ...c.entry, [c.urlKey]: URL2 })
      expect(dig(after, c.keyPath).existing).toEqual({ command: 'x', args: ['1'] })
      expect((await retargetAddress(c.id, URL2, (t) => t === TOKEN, ctx)).changed).toBe(false)
      expect((await retargetAddress(c.id, URL_, () => false, ctx)).changed).toBe(false) // a token that no longer works is left alone

      const d = await disconnect(c.id, ctx, () => 333)
      expect(d.removed).toBe(true)
      const gone = JSON.parse(read(c.id))
      expect(dig(gone, c.keyPath).acira).toBeUndefined()
      expect(dig(gone, c.keyPath).existing).toBeTruthy()
      expect(gone.other).toEqual({ keep: 1 })
    })

    it(`${c.id}: no file yet is created with just the acira entry; broken JSON is never touched`, async () => {
      const res = await applyConnect(c.id, { url: URL_, token: TOKEN }, ctx)
      expect(res.created).toBe(true)
      expect(dig(JSON.parse(read(c.id)), c.keyPath).acira).toEqual(c.entry)

      const f = put(c.id, '{ "mcpServers": [oops')
      const plan = await planConnect(c.id, ctx, URL_)
      expect(plan.blocked).toMatch(/not valid JSON|cannot rewrite safely/)
      await expect(applyConnect(c.id, { url: URL_, token: TOKEN }, ctx)).rejects.toThrow()
      expect(readFileSync(f, 'utf8')).toBe('{ "mcpServers": [oops')
    })
  }

  it('scan reports not_found without a footprint, not_connected with one, and detects the footprint of the agent', async () => {
    expect((await scan('kiro')).state).toBe('not_found')
    mkdirSync(path.join(home, '.kiro'), { recursive: true })
    expect(await scan('kiro')).toMatchObject({ detected: true, state: 'not_connected' })
    expect((await scan('antigravity')).detected).toBe(false)
    mkdirSync(path.join(home, '.gemini', 'antigravity'), { recursive: true })
    expect((await scan('antigravity')).detected).toBe(true)
  })
})

describe('OpenCode: 1.x and 2 layouts, JSONC', () => {
  it('a fresh or ambiguous file gets the OpenCode 2 layout (mcp.servers)', async () => {
    put('opencode', '{ "theme": "dark" }')
    const plan = await planConnect('opencode', ctx, URL_)
    expect(plan.note).toMatch(/OpenCode 2 layout/)
    await applyConnect('opencode', { url: URL_, token: TOKEN }, ctx)
    const doc = JSON.parse(read('opencode'))
    expect(doc.theme).toBe('dark')
    expect(doc.mcp.servers.acira).toMatchObject({ type: 'remote', url: URL_, oauth: false })
    expect(doc.mcp.servers.acira.enabled).toBeUndefined()
  })

  it('an existing 1.x file (server names directly under "mcp") keeps its layout and gets "enabled": true', async () => {
    put('opencode', JSON.stringify({ mcp: { fetch: { type: 'local', command: ['uvx', 'mcp-server-fetch'] } } }))
    const plan = await planConnect('opencode', ctx, URL_)
    expect(JSON.parse(plan.entryText).mcp.acira).toMatchObject({ type: 'remote', enabled: true })
    await applyConnect('opencode', { url: URL_, token: TOKEN }, ctx)
    const doc = JSON.parse(read('opencode'))
    expect(doc.mcp.servers).toBeUndefined()
    expect(doc.mcp.fetch.type).toBe('local')
    expect(doc.mcp.acira).toEqual({ type: 'remote', url: URL_, enabled: true, oauth: false, headers: BEARER })
    expect(await scan('opencode')).toMatchObject({ state: 'connected' })
    expect((await retargetAddress('opencode', URL2, (t) => t === TOKEN, ctx)).changed).toBe(true)
    expect(JSON.parse(read('opencode')).mcp.acira.url).toBe(URL2)
    await disconnect('opencode', ctx)
    expect(JSON.parse(read('opencode')).mcp).toEqual({ fetch: { type: 'local', command: ['uvx', 'mcp-server-fetch'] } })
  })

  it('an opencode.jsonc that is the only config is the file Acira edits; its comments are dropped with a warning and a backup', async () => {
    const dir = path.join(home, '.config', 'opencode')
    mkdirSync(dir, { recursive: true })
    const f = path.join(dir, 'opencode.jsonc')
    writeFileSync(f, '{\n  // my theme\n  "theme": "dark",\n}\n')
    expect(configPath('opencode', ctx)).toBe(f)
    const plan = await planConnect('opencode', ctx, URL_)
    expect(plan.rewritesFormatting).toBe(true)
    expect(plan.blocked).toBeUndefined()
    const res = await applyConnect('opencode', { url: URL_, token: TOKEN }, ctx, () => 5)
    expect(res.backup).toContain('opencode.jsonc.acira-backup-5')
    expect(readFileSync(res.backup!, 'utf8')).toContain('// my theme')
    expect(JSON.parse(readFileSync(f, 'utf8')).mcp.servers.acira.url).toBe(URL_)
  })
})

const BRIDGE_JSON: Array<{ id: HarnessId; keyPath: string[]; verified: boolean }> = [
  { id: 'amazon-q', keyPath: ['mcpServers'], verified: true },
  { id: 'trae', keyPath: ['mcpServers'], verified: true },
  { id: 'witsy', keyPath: ['mcpServers'], verified: true },
  { id: 'enconvo', keyPath: ['mcpServers'], verified: false },
  { id: 'boltai', keyPath: ['mcpServers'], verified: false },
  { id: 'tome', keyPath: ['mcpServers'], verified: false },
]

describe('JSON agents that launch the Acira bridge (no address, no token in their config)', () => {
  for (const c of BRIDGE_JSON) {
    it(`${c.id}: the entry is only the bridge launcher for this client; scan follows the discovery token`, async () => {
      put(c.id, JSON.stringify({ keep: true, mcpServers: { other: { command: 'x' } } }))
      const plan = await planConnect(c.id, ctx, URL_)
      expect(plan).toMatchObject({ kind: 'bridge', keepsAddressCurrent: false, existingEntry: false })
      expect(plan.blocked).toBeUndefined()
      expect(plan.disclosure).toMatch(/discovery|~\/\.acira\/mcp\.json/)
      if (!c.verified) expect(plan.note).toMatch(/BrowserOS catalog/)
      if (c.id === 'witsy') expect(plan.note).toMatch(/older mcpServers map.*command \+ args/)
      const res = await applyConnect(c.id, { url: URL_, token: TOKEN }, ctx, () => 9)
      expect(res.backup).toBeTruthy()
      const text = read(c.id)
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain('127.0.0.1')
      const doc = JSON.parse(text)
      expect(doc.keep).toBe(true)
      expect(doc.mcpServers.other).toEqual({ command: 'x' })
      expect(doc.mcpServers.acira).toEqual({ command: BRIDGE.command, args: [...BRIDGE.args, '--client', nameOf(c.id)] })

      expect(await scan(c.id, { bridgeOk: (client) => client === nameOf(c.id) })).toMatchObject({ state: 'connected', kind: 'bridge' })
      expect((await scan(c.id, { bridgeOk: () => false })).state).toBe('stale')
      // a different bridge location (Acira moved) is stale too
      const moved: PathContext = { ...ctx, bridge: { command: BRIDGE.command, args: ['D:\\new\\bridge.cjs'] } }
      expect((await scan(c.id, {}, moved)).state).toBe('stale')
      // no address inside: nothing to retarget
      expect((await retargetAddress(c.id, URL2, () => true, ctx)).changed).toBe(false)

      await disconnect(c.id, ctx)
      const gone = JSON.parse(read(c.id))
      expect(gone.mcpServers).toEqual({ other: { command: 'x' } })
      expect(gone.keep).toBe(true)
    })
  }

  it('without a bridge program the plan is blocked and nothing is written', async () => {
    const none: PathContext = { home, platform: 'win32', env: ctx.env }
    for (const id of ['amazon-q', 'goose'] as const) {
      const plan = await planConnect(id, none, URL_)
      expect(plan.blocked).toMatch(/bridge program/)
    }
    await expect(applyConnect('amazon-q', { url: URL_, token: TOKEN }, none)).rejects.toThrow(/bridge/)
    expect(existsSync(configPath('amazon-q', none))).toBe(false)
  })
})

const GOOSE_FILE = `# Goose config
GOOSE_PROVIDER: openai
GOOSE_MODEL: gpt-4o
extensions:
  developer:
    bundled: true
    enabled: true
    name: developer
    type: builtin
  # my notes about fetch
  fetch:
    cmd: uvx
    args:
    - mcp-server-fetch
    enabled: true
    type: stdio

OTHER_KEY: 1
`

describe('Goose (YAML, stdio bridge)', () => {
  it('needs Goose to have created its config first', async () => {
    const plan = await planConnect('goose', ctx, URL_)
    expect(plan.blocked).toMatch(/Run Goose once/)
    await expect(applyConnect('goose', { url: URL_, token: TOKEN }, ctx)).rejects.toThrow(/Run Goose once/)
    expect(existsSync(configPath('goose', ctx))).toBe(false)
  })

  it('adds one child to the extensions block; everything else stays byte for byte; disconnect restores the file exactly', async () => {
    put('goose', GOOSE_FILE)
    const plan = await planConnect('goose', ctx, URL_)
    expect(plan).toMatchObject({ format: 'yaml', kind: 'bridge', existingEntry: false })
    expect(plan.blocked).toBeUndefined()
    expect(plan.entryText).toContain('extensions:')
    expect(plan.entryText).toContain('--client')
    expect(plan.entryText).not.toContain(TOKEN)
    const res = await applyConnect('goose', { url: URL_, token: TOKEN }, ctx, () => 7)
    expect(res.backup).toBeTruthy()
    const text = read('goose')
    expect(text).not.toContain(TOKEN)
    expect(text).toContain('  acira:\n    enabled: true\n    type: stdio\n    name: acira\n')
    expect(text).toContain(`    cmd: ${JSON.stringify(BRIDGE.command)}\n`)
    expect(text).toContain(`      - ${JSON.stringify('--client')}\n      - "Goose"\n`)
    expect(text.indexOf('acira:')).toBeGreaterThan(text.indexOf('mcp-server-fetch'))
    expect(text.indexOf('acira:')).toBeLessThan(text.indexOf('OTHER_KEY'))
    expect(text).toContain('# my notes about fetch')
    expect(await scan('goose', { bridgeOk: (c) => c === 'Goose' })).toMatchObject({ state: 'connected', kind: 'bridge' })
    expect((await scan('goose', { bridgeOk: () => false })).state).toBe('stale')
    const moved: PathContext = { ...ctx, bridge: { command: BRIDGE.command, args: ['D:\\new\\bridge.cjs'] } }
    expect((await scan('goose', {}, moved)).state).toBe('stale')

    // connecting again replaces the same child (one acira only)
    await applyConnect('goose', { url: URL_, token: TOKEN }, ctx)
    expect(read('goose').match(/^ {2}acira:/gm)).toHaveLength(1)
    expect((await planConnect('goose', ctx, URL_)).existingEntry).toBe(true)

    const d = await disconnect('goose', ctx)
    expect(d.removed).toBe(true)
    expect(read('goose')).toBe(GOOSE_FILE)
    expect((await disconnect('goose', ctx)).removed).toBe(false)
  })

  it('creates the extensions block when the file has none, and fills an empty `extensions: {}`', async () => {
    put('goose', 'GOOSE_MODEL: gpt-4o')
    await applyConnect('goose', { url: URL_, token: TOKEN }, ctx)
    let text = read('goose')
    expect(text.startsWith('GOOSE_MODEL: gpt-4o\n\nextensions:\n  acira:\n')).toBe(true)

    put('goose', 'a: 1\nextensions: {}\nb: 2\n')
    await applyConnect('goose', { url: URL_, token: TOKEN }, ctx)
    text = read('goose')
    expect(text).toMatch(/^a: 1\nextensions:\n {2}acira:\n/)
    expect(text.endsWith('\nb: 2\n')).toBe(true)
    await disconnect('goose', ctx)
    expect(read('goose')).toBe('a: 1\nextensions: {}\nb: 2\n')
  })

  it('keeps Windows line endings', async () => {
    put('goose', GOOSE_FILE.replace(/\n/g, '\r\n'))
    await applyConnect('goose', { url: URL_, token: TOKEN }, ctx)
    const text = read('goose')
    expect(text.replace(/\r\n/g, '')).not.toContain('\n')
    expect(text).toContain('\r\n  acira:\r\n')
    await disconnect('goose', ctx)
    expect(read('goose')).toBe(GOOSE_FILE.replace(/\n/g, '\r\n'))
  })

  const UNSAFE: Array<[string, string]> = [
    ['tab indentation', 'extensions:\n\tfetch:\n\t\tcmd: x\n'],
    ['the block written inline', 'extensions: { fetch: { cmd: x } }\n'],
    ['the key twice', 'extensions:\n  a:\n    cmd: x\nextensions:\n  b:\n    cmd: y\n'],
    ['several documents', 'extensions:\n  a:\n    cmd: x\n---\nother: 1\n'],
    ['a scalar', 'extensions: nothing\n'],
  ]
  for (const [what, text] of UNSAFE) {
    it(`leaves a file with ${what} alone and says so`, async () => {
      const f = put('goose', text)
      const plan = await planConnect('goose', ctx, URL_)
      expect(plan.blocked).toMatch(/cannot edit safely/)
      await expect(applyConnect('goose', { url: URL_, token: TOKEN }, ctx)).rejects.toThrow(/cannot edit safely/)
      await expect(disconnect('goose', ctx)).rejects.toThrow(/cannot edit safely/)
      expect(readFileSync(f, 'utf8')).toBe(text)
      expect(readdirSync(path.dirname(f)).filter((n) => n.includes('acira'))).toEqual([])
    })
  }
})

const LIBRECHAT_FILE = `version: 1.2.8
cache: true
mcpServers:
  everything:
    type: sse
    url: http://localhost:3001/sse
endpoints:
  custom: []
`

describe('LibreChat (YAML, address and token)', () => {
  it('needs an existing librechat.yaml', async () => {
    const plan = await planConnect('librechat', ctx, URL_)
    expect(plan.blocked).toMatch(/could not find librechat\.yaml/)
    await expect(applyConnect('librechat', { url: URL_, token: TOKEN }, ctx)).rejects.toThrow(/librechat\.yaml/)
    expect(existsSync(configPath('librechat', ctx))).toBe(false)
  })

  it('adds a streamable-http server next to the others; scan, address update and disconnect work on that child only', async () => {
    put('librechat', LIBRECHAT_FILE)
    const plan = await planConnect('librechat', ctx, URL_)
    expect(plan).toMatchObject({ format: 'yaml', kind: 'http', keepsAddressCurrent: true })
    expect(plan.blocked).toBeUndefined()
    expect(plan.note).toMatch(/host\.docker\.internal/)
    expect(plan.entryText).not.toContain(TOKEN)
    await applyConnect('librechat', { url: URL_, token: TOKEN }, ctx, () => 3)
    const text = read('librechat')
    expect(text).toContain(`  acira:\n    type: streamable-http\n    url: ${JSON.stringify(URL_)}\n    headers:\n      Authorization: ${JSON.stringify(`Bearer ${TOKEN}`)}\n`)
    expect(text).toContain('  everything:\n    type: sse\n')
    expect(text.indexOf('acira:')).toBeLessThan(text.indexOf('endpoints:'))
    expect(readYamlEntry(text, 'mcpServers')).toEqual({ url: URL_, token: TOKEN, args: [] })

    expect(await scan('librechat')).toMatchObject({ state: 'connected', kind: 'http' })
    expect((await scan('librechat', { tokenOk: () => false })).state).toBe('stale')

    expect((await retargetAddress('librechat', URL2, (t) => t === TOKEN, ctx, () => 4)).changed).toBe(true)
    const moved = read('librechat')
    expect(moved).toContain(`url: ${JSON.stringify(URL2)}`)
    expect(moved).not.toContain(URL_)
    expect(moved).toContain('url: http://localhost:3001/sse')
    expect((await retargetAddress('librechat', URL2, (t) => t === TOKEN, ctx)).changed).toBe(false)
    expect((await retargetAddress('librechat', URL_, () => false, ctx)).changed).toBe(false)

    await disconnect('librechat', ctx)
    expect(read('librechat')).toBe(LIBRECHAT_FILE)
  })
})

describe('YAML text surgery', () => {
  const entry = ['acira:', '  type: x', '  url: "u"']

  it('quoted top key, trailing comment on the key, and comment lines inside the block are handled', () => {
    const raw = '"mcpServers": # servers\n  # first\n  a:\n    x: 1\n  # trailing comment\n\nafter: 1\n'
    const r = upsertYamlEntry(raw, 'mcpServers', entry) as { text: string }
    expect(r.text).toBe('"mcpServers": # servers\n  # first\n  a:\n    x: 1\n  acira:\n    type: x\n    url: "u"\n  # trailing comment\n\nafter: 1\n')
    expect(removeYamlEntry(r.text, 'mcpServers')).toEqual({ text: raw, removed: true })
  })

  it('a deeper indent in the existing block is followed', () => {
    const raw = 'mcpServers:\n    a:\n        x: 1\n'
    const r = upsertYamlEntry(raw, 'mcpServers', entry) as { text: string }
    expect(r.text).toBe('mcpServers:\n    a:\n        x: 1\n    acira:\n      type: x\n      url: "u"\n')
  })

  it('an acira child in the middle is replaced in place, not duplicated; neighbors untouched', () => {
    const raw = 'mcpServers:\n  a:\n    x: 1\n  acira:\n    old: 1\n    older: 2\n  b:\n    y: 2\n'
    const r = upsertYamlEntry(raw, 'mcpServers', entry) as { text: string }
    expect(r.text).toBe('mcpServers:\n  a:\n    x: 1\n  acira:\n    type: x\n    url: "u"\n  b:\n    y: 2\n')
  })

  it('an acira-like key nested deeper under another server is not mistaken for the entry', () => {
    const raw = 'mcpServers:\n  a:\n    acira:\n      x: 1\n'
    expect(removeYamlEntry(raw, 'mcpServers')).toEqual({ text: raw, removed: false })
    expect(readYamlEntry(raw, 'mcpServers')).toBeUndefined()
  })

  it('an empty or missing file becomes just the block', () => {
    expect(upsertYamlEntry(undefined, 'extensions', entry)).toEqual({ text: 'extensions:\n  acira:\n    type: x\n    url: "u"\n' })
    expect(upsertYamlEntry('  \n', 'extensions', entry)).toEqual({ text: 'extensions:\n  acira:\n    type: x\n    url: "u"\n' })
  })

  it('reads quoted values, single quotes, flow lists and comments back', () => {
    const raw = `mcpServers:\n  acira:\n    cmd: 'C:\\x y\\node.exe' # launcher\n    args: ["a b", "--client", "G"]\n    url: "http://127.0.0.1:1/mcp"\n`
    expect(readYamlEntry(raw, 'mcpServers')).toEqual({ command: 'C:\\x y\\node.exe', args: ['a b', '--client', 'G'], url: 'http://127.0.0.1:1/mcp' })
  })
})

describe('manual snippets for every agent', () => {
  it('has a snippet for each of the 23 agents; token only where the agent holds it; YAML and bridge shapes', () => {
    const s = manualSnippets(URL_, TOKEN, BRIDGE)
    expect(Object.keys(s.byHarness).sort()).toEqual(HARNESSES.map((h) => h.id).sort())
    for (const h of HARNESSES) expect(s.byHarness[h.id].length, h.id).toBeGreaterThan(20)
    for (const id of ['opencode', 'antigravity', 'vscode-insiders', 'cline', 'kiro', 'roo-code', 'librechat'] as const) {
      expect(s.byHarness[id], id).toContain(TOKEN)
      expect(s.byHarness[id], id).toContain(URL_)
    }
    for (const id of ['goose', 'amazon-q', 'trae', 'witsy', 'enconvo', 'boltai', 'tome'] as const) {
      expect(s.byHarness[id], id).not.toContain(TOKEN)
      expect(s.byHarness[id], id).toContain('--client')
    }
    expect(JSON.parse(s.byHarness.opencode).mcp.servers.acira.type).toBe('remote')
    expect(s.byHarness.goose.startsWith('extensions:\n  acira:\n')).toBe(true)
    expect(s.byHarness.librechat.startsWith('mcpServers:\n  acira:\n')).toBe(true)
    expect(JSON.parse(s.byHarness.trae).mcpServers.acira.args.at(-1)).toBe('Trae')
    expect(JSON.parse(s.byHarness['vscode-insiders']).servers.acira.type).toBe('http')
  })

  it('without a bridge program the bridge agents say so and the others still work', () => {
    const s = manualSnippets(URL_, TOKEN)
    expect(s.byHarness['amazon-q']).toMatch(/bridge program was not found/)
    expect(s.byHarness.goose).toMatch(/bridge program was not found/)
    expect(s.byHarness.kiro).toContain(TOKEN)
  })
})
