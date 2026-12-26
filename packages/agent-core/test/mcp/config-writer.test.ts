// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyConnect,
  configPath,
  disconnect,
  installPaths,
  manualSnippets,
  planConnect,
  readTomlEntry,
  removeTomlEntry,
  scanConnection,
  stripJsonc,
  type HarnessId,
  type PathContext,
} from '../../src/mcp/config-writer'

const URL_ = 'http://127.0.0.1:47821/mcp'
const TOKEN = 'T0kenT0kenT0kenT0kenT0kenT0kenT0kenT0kenT0k'

let ctx: PathContext
let home: string

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'acira-cfg-'))
  ctx = { home, platform: 'win32', env: { APPDATA: path.join(home, 'AppData', 'Roaming') } }
})

describe('config paths', () => {
  it('matches the harness catalog', () => {
    expect(configPath('claude-code', ctx)).toBe(path.join(home, '.claude.json'))
    expect(configPath('claude-code', { ...ctx, env: { CLAUDE_CONFIG_DIR: path.join(home, 'cc') } })).toBe(path.join(home, 'cc', '.claude.json'))
    expect(configPath('cursor', ctx)).toBe(path.join(home, '.cursor', 'mcp.json'))
    expect(configPath('vscode', ctx)).toBe(path.join(home, 'AppData', 'Roaming', 'Code', 'User', 'mcp.json'))
    expect(configPath('codex', ctx)).toBe(path.join(home, '.codex', 'config.toml'))
    expect(configPath('codex', { ...ctx, env: { CODEX_HOME: path.join(home, 'cx') } })).toBe(path.join(home, 'cx', 'config.toml'))
    expect(configPath('vscode', { ...ctx, platform: 'darwin' })).toBe(path.join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json'))
  })
})

describe('plan (what the confirm dialog shows)', () => {
  it('shows the exact file and entry with a placeholder, never a token', async () => {
    const p = await planConnect('claude-code', ctx, URL_)
    expect(p.file).toBe(path.join(home, '.claude.json'))
    expect(p.fileExists).toBe(false)
    expect(p.entryText).toContain('"type": "http"')
    expect(p.entryText).toContain(URL_)
    expect(p.entryText).toContain('<new token')
    expect(p.entryText).not.toMatch(/[A-Za-z0-9_-]{43}/)
    expect(p.disclosure).toContain('plain text')
    const c = await planConnect('codex', ctx, URL_)
    expect(c.entryText).toContain('[mcp_servers.acira]')
    expect(c.entryText).toContain('http_headers')
  })
  it('flags an existing entry, comments, and files it cannot edit safely', async () => {
    mkdirSync(path.join(home, '.cursor'))
    writeFileSync(path.join(home, '.cursor', 'mcp.json'), '{"mcpServers":{"acira":{"url":"x"}}}')
    expect((await planConnect('cursor', ctx, URL_)).existingEntry).toBe(true)
    mkdirSync(path.join(home, 'AppData', 'Roaming', 'Code', 'User'), { recursive: true })
    writeFileSync(configPath('vscode', ctx), '{\n // my servers\n "servers": {},\n}\n')
    const v = await planConnect('vscode', ctx, URL_)
    expect(v.rewritesFormatting).toBe(true)
    expect(v.blocked).toBeUndefined()
    mkdirSync(path.join(home, '.codex'))
    writeFileSync(configPath('codex', ctx), 'mcp_servers = { a = { url = "x" } }\n')
    expect((await planConnect('codex', ctx, URL_)).blocked).toBeTruthy()
    writeFileSync(configPath('claude-code', ctx), '{ not json')
    expect((await planConnect('claude-code', ctx, URL_)).blocked).toBeTruthy()
  })
})

describe('apply / disconnect', () => {
  it('claude-code: creates the file, preserves everything else, backs up, replaces on re-connect', async () => {
    const file = configPath('claude-code', ctx)
    writeFileSync(file, JSON.stringify({ numStartups: 7, projects: { 'C:/x': { allowedTools: [] } }, mcpServers: { other: { type: 'stdio', command: 'x' } } }))
    const r = await applyConnect('claude-code', { url: URL_, token: TOKEN }, ctx, () => 111)
    expect(r.backup).toBe(`${file}.acira-backup-111`)
    expect(existsSync(r.backup!)).toBe(true)
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    expect(doc.numStartups).toBe(7)
    expect(doc.projects['C:/x']).toBeTruthy()
    expect(doc.mcpServers.other.command).toBe('x')
    expect(doc.mcpServers.acira).toEqual({ url: URL_, headers: { Authorization: `Bearer ${TOKEN}` }, type: 'http' })
    // re-connect with a rotated token replaces the entry, does not duplicate it
    await applyConnect('claude-code', { url: URL_, token: 'N'.repeat(43) }, ctx, () => 222)
    const doc2 = JSON.parse(readFileSync(file, 'utf8'))
    expect(Object.keys(doc2.mcpServers).sort()).toEqual(['acira', 'other'])
    expect(doc2.mcpServers.acira.headers.Authorization).toBe(`Bearer ${'N'.repeat(43)}`)
    // no temp files left behind
    expect(readdirSync(home).filter((f) => f.includes('acira-tmp'))).toEqual([])
    const d = await disconnect('claude-code', ctx, () => 333)
    expect(d.removed).toBe(true)
    const doc3 = JSON.parse(readFileSync(file, 'utf8'))
    expect(doc3.mcpServers.acira).toBeUndefined()
    expect(doc3.mcpServers.other).toBeTruthy()
  })

  it('vscode: writes `servers`, keeps `inputs`, tolerates JSONC (comments are dropped, backup exists)', async () => {
    const file = configPath('vscode', ctx)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '{\n  // keep me\n  "inputs": [{"id":"k"}],\n  "servers": {"s": {"url": "https://x.test/mcp", "type": "http"}},\n}\n')
    const r = await applyConnect('vscode', { url: URL_, token: TOKEN }, ctx, () => 5)
    expect(r.backup).toBeTruthy()
    expect(readFileSync(r.backup!, 'utf8')).toContain('// keep me')
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    expect(doc.inputs).toEqual([{ id: 'k' }])
    expect(doc.servers.s.url).toBe('https://x.test/mcp')
    expect(doc.servers.acira.type).toBe('http')
  })

  it('cursor: creates ~/.cursor/mcp.json when absent', async () => {
    const r = await applyConnect('cursor', { url: URL_, token: TOKEN }, ctx)
    expect(r.created).toBe(true)
    expect(r.backup).toBeUndefined()
    expect(JSON.parse(readFileSync(r.file, 'utf8')).mcpServers.acira.url).toBe(URL_)
  })

  it('codex: appends a TOML table, keeps the rest of the file byte for byte, replaces on re-connect', async () => {
    const file = configPath('codex', ctx)
    mkdirSync(path.dirname(file), { recursive: true })
    const original = '# my codex\nmodel = "o3"\n\n[mcp_servers.other]\ncommand = "npx"\nargs = ["-y", "x"]\n'
    writeFileSync(file, original)
    await applyConnect('codex', { url: URL_, token: TOKEN }, ctx, () => 1)
    const t = readFileSync(file, 'utf8')
    expect(t.startsWith(original)).toBe(true)
    expect(t).toContain('[mcp_servers.acira]')
    expect(t).toContain(`http_headers = { Authorization = "Bearer ${TOKEN}" }`)
    expect(readTomlEntry(t)).toEqual({ url: URL_, token: TOKEN })
    await applyConnect('codex', { url: 'http://127.0.0.1:47823/mcp', token: 'Z'.repeat(43) }, ctx, () => 2)
    const t2 = readFileSync(file, 'utf8')
    expect(t2.match(/\[mcp_servers\.acira\]/g)).toHaveLength(1)
    expect(t2).toContain('47823')
    expect(t2.startsWith(original)).toBe(true)
    const d = await disconnect('codex', ctx, () => 3)
    expect(d.removed).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(original)
  })

  it('removeTomlEntry removes sub-tables too and nothing else', () => {
    const raw = '[a]\nx = 1\n\n[mcp_servers.acira]\nurl = "u"\n[mcp_servers.acira.http_headers]\nA = "b"\n\n[mcp_servers.keep]\ncommand = "c"\n'
    const { text, removed } = removeTomlEntry(raw)
    expect(removed).toBe(true)
    expect(text).toContain('[a]')
    expect(text).toContain('[mcp_servers.keep]')
    expect(text).not.toContain('acira')
  })

  it('refuses to write over a file it cannot parse', async () => {
    writeFileSync(configPath('claude-code', ctx), '{ broken')
    await expect(applyConnect('claude-code', { url: URL_, token: TOKEN }, ctx)).rejects.toBeTruthy()
    expect(readFileSync(configPath('claude-code', ctx), 'utf8')).toBe('{ broken')
  })
})

describe('rescan', () => {
  const tokenOk = (t: string) => t === TOKEN

  it('walks not_found -> not_connected -> connected -> stale (rotated) -> not_connected', async () => {
    const ids: HarnessId[] = ['claude-code', 'codex', 'cursor', 'vscode']
    for (const id of ids) {
      expect((await scanConnection(id, { url: URL_, tokenOk }, ctx)).state).toBe('not_found')
      mkdirSync(installPaths(id, ctx)[0]!, { recursive: true })
      mkdirSync(path.dirname(configPath(id, ctx)), { recursive: true })
      const s0 = await scanConnection(id, { url: URL_, tokenOk }, ctx)
      expect(s0.detected).toBe(true)
      expect(s0.state).toBe('not_connected')
      await applyConnect(id, { url: URL_, token: TOKEN }, ctx)
      expect((await scanConnection(id, { url: URL_, tokenOk }, ctx)).state).toBe('connected')
      // token rotated in Acira: the entry on disk no longer authenticates
      expect((await scanConnection(id, { url: URL_, tokenOk: () => false }, ctx)).state).toBe('stale')
      // port moved
      expect((await scanConnection(id, { url: 'http://127.0.0.1:47823/mcp', tokenOk }, ctx)).state).toBe('stale')
      await disconnect(id, ctx)
      expect((await scanConnection(id, { url: URL_, tokenOk }, ctx)).state).toBe('not_connected')
    }
  })
})

describe('snippets and jsonc', () => {
  it('manual claude snippet matches the documented command', () => {
    const s = manualSnippets(URL_, TOKEN)
    // the documented command, last line; the line above it is the "Acira is not running" comment
    expect(s.claudeCode.split(/\r?\n/).at(-1)).toBe(`claude mcp add --transport http acira ${URL_} --header "Authorization: Bearer ${TOKEN}"`)
    expect(s.claudeCode.split(/\r?\n/)[0]).toMatch(/^# .*Acira is not running/)
    expect(JSON.parse(s.json).mcpServers.acira.type).toBe('http')
  })
  it('stripJsonc keeps // inside strings', () => {
    expect(JSON.parse(stripJsonc('{ "u": "http://x//y", /* c */ "a": [1,2,], // t\n}'))).toEqual({ u: 'http://x//y', a: [1, 2] })
  })
})
