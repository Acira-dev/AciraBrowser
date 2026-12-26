// SPDX-License-Identifier: AGPL-3.0-only
// The IPC surface the panel uses: shapes, sender checks, validation, one-click Connect end to end.
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { configPath, type PathContext } from '../../src/mcp/config-writer'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { createPlatform, type Platform } from '../../src/mcp/platform'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { FAKE_TOOLS, memoryStore } from './helpers'

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'echo-server.mjs')
const PANEL = { senderIsPanel: true }
const platforms: Platform[] = []
afterEach(async () => {
  for (const p of platforms.splice(0)) await p.dispose()
})

async function mk(over: Partial<Parameters<typeof createPlatform>[0]> = {}) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'acira-ipc-'))
  const pathCtx: PathContext = { home, platform: 'win32', env: { APPDATA: path.join(home, 'AppData', 'Roaming') } }
  const store = memoryStore()
  const rt = createLocalRuntime({ store, onStartRun: () => ({ runId: 'run_s', chatId: 'chat_s' }) })
  const platform = createPlatform({ store, runtime: rt, browserTools: () => FAKE_TOOLS, activeProfileId: () => 'p-home', ports: [0], pathCtx, ...over })
  platforms.push(platform)
  await platform.start()
  const call = async (name: string, payload: unknown, ctx: { senderIsPanel?: boolean } | null = PANEL): Promise<any> => {
    const r = await platform.invoke(name, payload, ctx ?? undefined)
    if (typeof r === 'symbol') throw new Error(`not handled: ${name}`)
    return r
  }
  await call('connectors.directory.settings', { localServers: true }) // the advanced switch (off by default): these tests add programs on this computer
  return { platform, call, home, pathCtx, store, rt }
}

describe('routing and sender checks', () => {
  it('handles exactly its own channels and leaves the rest alone', async () => {
    const { platform } = await mk()
    expect(typeof (await platform.invoke('rules.list', {}, PANEL))).toBe('symbol')
    expect(typeof (await platform.invoke('send', {}, PANEL))).toBe('symbol')
  })
  it('everything that grants authority needs the panel as sender', async () => {
    const { call } = await mk()
    for (const [name, payload] of [
      ['mcp.toggle', { enabled: true }],
      ['mcp.pair', { client: 'x' }],
      ['mcp.revoke', { pairingId: 'p' }],
      ['mcp.leaseAnswer', { pairingId: 'p', approve: true }],
      ['mcp.connect', { harness: 'cursor', step: 'write', confirmed: true }],
      ['connectors.add', { name: 'x', transport: 'stdio', command: 'x' }],
      ['connectors.remove', { id: 'c' }],
      ['connectors.toggle', { id: 'c', enabled: true }],
      ['schedules.upsert', { startAtLogin: true }],
      ['schedules.delete', { id: 's' }],
      ['schedules.answer', { kind: 'missed', scheduleRunId: 'r', action: 'dismiss' }],
      ['skills.save', { name: 'x', prompt: 'y' }],
      ['skills.delete', { id: 'k' }],
      ['skills.run', { id: 'k' }],
      ['memory.answer', { id: 'm', save: true }],
      ['memory.delete', { id: 'm' }],
      ['memory.update', { add: 'x' }],
    ] as const) {
      expect(await call(name, payload, null), name).toMatchObject({ ok: false, code: 'untrusted_sender' })
      expect(await call(name, payload, { senderIsPanel: false }), name).toMatchObject({ ok: false, code: 'untrusted_sender' })
    }
  })
  it('rejects malformed payloads with invalid_payload, never throws', async () => {
    const { call } = await mk()
    expect(await call('mcp.toggle', { enabled: 'yes' })).toMatchObject({ ok: false, code: 'invalid_payload' })
    expect(await call('connectors.add', { name: 'x', transport: 'ftp' })).toMatchObject({ ok: false, code: 'invalid_payload' })
    expect(await call('schedules.upsert', { schedule: { title: 1 } })).toMatchObject({ ok: false, code: 'invalid_payload' })
    expect(await call('memory.update', { nonsense: true })).toMatchObject({ ok: false, code: 'invalid_payload' })
  })
})

describe('mcp.* (Connect an agent)', () => {
  it('toggle starts the loopback server; status shows endpoint and rows; turning it off stops it', async () => {
    const { call } = await mk()
    expect((await call('mcp.status', {})).running).toBe(false)
    const on = await call('mcp.toggle', { enabled: true })
    expect(on).toMatchObject({ ok: true, running: true, enabled: true })
    expect(on.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    expect(on.harnesses.map((h: any) => h.harness)).toEqual(['claude-code', 'claude-desktop', 'codex', 'cursor', 'vscode', 'gemini-cli', 'windsurf', 'zed', 'openclaw', 'opencode', 'antigravity', 'vscode-insiders', 'cline', 'goose', 'kiro', 'roo-code', 'amazon-q', 'trae', 'librechat', 'witsy', 'enconvo', 'boltai', 'tome'])
    expect(on.snippetTemplate.claudeCode).toContain('claude mcp add --transport http acira')
    expect(on.snippetTemplate.claudeCode).toContain('<your token>')
    const off = await call('mcp.toggle', { enabled: false })
    expect(off).toMatchObject({ ok: true, running: false, enabled: false })
  })

  it('pair returns the token once with ready snippets; rotating invalidates the old one; revoke removes it', async () => {
    const { call, platform } = await mk()
    expect(await call('mcp.pair', { client: 'Other' })).toMatchObject({ ok: false, code: 'not_running' })
    await call('mcp.toggle', { enabled: true })
    const p = await call('mcp.pair', { client: 'Other' })
    expect(p.ok).toBe(true)
    expect(p.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(p.snippets.claudeCode).toContain(p.token)
    expect(platform.endpoint.pairings.peek(p.token)).toBe(true)
    const r = await call('mcp.pair', { pairingId: p.pairing.id })
    expect(r.token).not.toBe(p.token)
    expect(platform.endpoint.pairings.peek(p.token)).toBe(false)
    expect(platform.endpoint.pairings.peek(r.token)).toBe(true)
    // status never carries a token or digest
    expect(JSON.stringify(await call('mcp.status', { scan: true }))).not.toContain(r.token)
    expect(await call('mcp.revoke', { pairingId: p.pairing.id })).toMatchObject({ ok: true })
    expect(platform.endpoint.pairings.peek(r.token)).toBe(false)
    expect(await call('mcp.revoke', { pairingId: 'nope' })).toMatchObject({ ok: false, code: 'unknown_pairing' })
  })

  it('one-click Connect: plan (no token) -> confirm -> write -> Connected -> re-connect rotates -> Disconnect revokes', async () => {
    const { call, platform, pathCtx } = await mk()
    await call('mcp.toggle', { enabled: true })
    const file = configPath('claude-code', pathCtx)

    const plan = await call('mcp.connect', { harness: 'claude-code', step: 'plan' }, null) // reading the plan needs no authority
    expect(plan.ok).toBe(true)
    expect(plan.plan.file).toBe(file)
    expect(plan.plan.entryText).toContain('<new token')
    expect(JSON.stringify(plan)).not.toMatch(/[A-Za-z0-9_-]{43}/)
    expect(plan.plan.entryText).toContain(platform.endpoint.endpoint!)
    expect(existsSync(file)).toBe(false)

    expect(await call('mcp.connect', { harness: 'claude-code', step: 'write' })).toMatchObject({ ok: false, code: 'not_confirmed' })
    expect(existsSync(file)).toBe(false)
    expect(await call('mcp.connect', { harness: 'nope', step: 'plan' })).toMatchObject({ ok: false, code: 'unknown_agent' })

    const w = await call('mcp.connect', { harness: 'claude-code', step: 'write', confirmed: true })
    expect(w).toMatchObject({ ok: true, created: true, file })
    const entry = JSON.parse(readFileSync(file, 'utf8')).mcpServers.acira
    const token = String(entry.headers.Authorization).replace('Bearer ', '')
    expect(entry).toMatchObject({ url: platform.endpoint.endpoint, type: 'http' })
    expect(platform.endpoint.pairings.peek(token)).toBe(true)
    expect(JSON.stringify(w)).not.toContain(token) // the token goes to the agent's file, not back to the panel

    const st = await call('mcp.status', { scan: true })
    expect(st.harnesses.find((h: any) => h.harness === 'claude-code').state).toBe('connected')
    expect(st.pairings.filter((p: any) => p.client === 'Claude Code')).toHaveLength(1)

    // connect again: same pairing, new token, old one dead, file updated
    await call('mcp.connect', { harness: 'claude-code', step: 'write', confirmed: true })
    const token2 = String(JSON.parse(readFileSync(file, 'utf8')).mcpServers.acira.headers.Authorization).replace('Bearer ', '')
    expect(token2).not.toBe(token)
    expect(platform.endpoint.pairings.peek(token)).toBe(false)
    expect(platform.endpoint.pairings.peek(token2)).toBe(true)
    expect((await call('mcp.status', {})).pairings.filter((p: any) => p.client === 'Claude Code' && !p.revokedAt)).toHaveLength(1)

    const d = await call('mcp.connect', { harness: 'claude-code', step: 'disconnect' })
    expect(d).toMatchObject({ ok: true, removed: true })
    expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers.acira).toBeUndefined()
    expect(platform.endpoint.pairings.peek(token2)).toBe(false)
  })

  it('a native confirm dialog that says no writes nothing and leaves no token behind', async () => {
    const { call, platform, pathCtx } = await mk({ confirmConfigWrite: async () => false })
    await call('mcp.toggle', { enabled: true })
    const r = await call('mcp.connect', { harness: 'codex', step: 'write', confirmed: true })
    expect(r).toMatchObject({ ok: false, code: 'declined' })
    expect(existsSync(configPath('codex', pathCtx))).toBe(false)
    expect(platform.endpoint.pairings.list()).toHaveLength(0)
  })

  it('a file it cannot parse is refused and no live token is left over', async () => {
    const { call, platform, pathCtx } = await mk()
    await call('mcp.toggle', { enabled: true })
    const file = configPath('cursor', pathCtx)
    const fs = await import('node:fs')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{ nope')
    const r = await call('mcp.connect', { harness: 'cursor', step: 'write', confirmed: true })
    expect(r).toMatchObject({ ok: false, code: 'blocked' })
    expect(platform.endpoint.pairings.list().filter((p) => !p.revokedAt)).toHaveLength(0)
    expect(readFileSync(file, 'utf8')).toBe('{ nope')
  })

  it('lease answer needs sites; unknown request is reported', async () => {
    const { call } = await mk()
    expect(await call('mcp.leaseAnswer', { approve: true })).toMatchObject({ ok: false, code: 'invalid_payload' })
    // RULED 13 Dec 2026 (the team, MCP10): a card is one request: a press needs its requestId (none = refused); an unknown or no-longer-waiting id does nothing
    expect(await call('mcp.leaseAnswer', { pairingId: 'p', approve: true })).toMatchObject({ ok: false, code: 'invalid_payload' })
    expect(await call('mcp.leaseAnswer', { pairingId: 'p', requestId: 'lease_req_gone', approve: true })).toMatchObject({ ok: false, code: 'unknown_request' })
  })
})

describe('connectors.*', () => {
  it('add shows the exact command and starts nothing; the user confirms that exact text; then it is ready with tools', async () => {
    const { call, platform } = await mk()
    const added = await call('connectors.add', { name: 'Echo', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { ECHO_MARK: 'x' } })
    expect(added.ok).toBe(true)
    const c = added.connector
    expect(c.state).toBe('needs_confirmation')
    expect(c.commandLine).toContain('echo-server.mjs')
    expect(JSON.stringify(added)).not.toContain('"x"')
    expect(platform.connectors.tools()).toHaveLength(0)
    expect(await call('connectors.toggle', { id: c.id, enabled: true })).toMatchObject({ ok: false, code: 'not_confirmed' })
    expect(await call('connectors.toggle', { id: c.id, confirmCommandLine: 'rm -rf /' })).toMatchObject({ ok: false, code: 'mismatch' })
    const on = await call('connectors.toggle', { id: c.id, confirmCommandLine: c.commandLine })
    expect(on.connector.state).toBe('ready')
    expect(on.connector.tools.length).toBeGreaterThan(3)
    const trusted = await call('connectors.toggle', { id: c.id, trustReads: true })
    expect(trusted.connector.trustReads).toBe(true)
    const list = await call('connectors.list', {})
    expect(list.connectors).toHaveLength(1)
    expect(await call('connectors.remove', { id: c.id })).toMatchObject({ ok: true })
    expect((await call('connectors.list', {})).connectors).toHaveLength(0)
  })
  it('per-tool on/off (AC-07c): panel-only, unknown names dropped, the switched-off tool leaves the registry and stays off after a refresh', async () => {
    const { call, platform } = await mk()
    const added = await call('connectors.add', { name: 'Echo', transport: 'stdio', command: process.execPath, args: [FIXTURE] })
    const c = added.connector
    const on = await call('connectors.toggle', { id: c.id, confirmCommandLine: c.commandLine })
    const names: string[] = on.connector.tools.map((t: any) => t.toolName)
    expect(on.connector.tools.every((t: any) => t.enabled === true)).toBe(true)
    expect(on.connector.disabledTools).toEqual([])
    expect(platform.connectors.tools().map((t) => t.name)).toContain('echo__boom')

    expect(await call('connectors.toggle', { id: c.id, disabledTools: ['boom'] }, null)).toMatchObject({ ok: false, code: 'untrusted_sender' })
    expect(await call('connectors.toggle', { id: c.id, disabledTools: [1] })).toMatchObject({ ok: false, code: 'invalid_payload' })
    const off = await call('connectors.toggle', { id: c.id, disabledTools: ['boom', 'not-a-tool'] })
    expect(off.connector.disabledTools).toEqual(['boom'])
    expect(off.connector.tools.find((t: any) => t.toolName === 'boom').enabled).toBe(false)
    expect(off.connector.tools.filter((t: any) => t.enabled).map((t: any) => t.toolName).sort()).toEqual(names.filter((n) => n !== 'boom').sort())
    expect(platform.connectors.tools().map((t) => t.name)).not.toContain('echo__boom')
    // a new listing keeps it off
    await platform.connectors.refresh(c.id)
    expect(platform.connectors.tools().map((t) => t.name)).not.toContain('echo__boom')
    expect((await call('connectors.list', {})).connectors[0].disabledTools).toEqual(['boom'])
    const back = await call('connectors.toggle', { id: c.id, disabledTools: [] })
    expect(back.connector.tools.every((t: any) => t.enabled)).toBe(true)
    expect(platform.connectors.tools().map((t) => t.name)).toContain('echo__boom')
  })
  it('refuses Acira\'s own endpoint as a connector URL', async () => {
    const { call } = await mk()
    await call('mcp.toggle', { enabled: true })
    const self = (await call('mcp.status', {})).endpoint
    expect(await call('connectors.add', { name: 'loop', transport: 'http', url: self })).toMatchObject({ ok: false, code: 'self_url' })
  })
})

describe('schedules.*, skills.*, memory.*', () => {
  it('schedules: save, list with plain-words description, run now, validation, start at login', async () => {
    const { call } = await mk()
    const s = await call('schedules.upsert', { schedule: { title: 'Morning', prompt: 'Summarize', spec: { kind: 'weekdays', hour: 8, minute: 0 } } })
    expect(s.ok).toBe(true)
    expect(s.schedule).toMatchObject({ profileId: 'p-home', posture: 'ask_first', enabled: true })
    const list = await call('schedules.list', {})
    expect(list.schedules[0].description).toBe('Every weekday at 08:00')
    const ran = await call('schedules.upsert', { runNow: s.schedule.id })
    expect(ran).toMatchObject({ ok: true })
    expect(ran.chatId).toBe('chat_s') // the panel takes the person to the chat of the run it just started
    expect(await call('schedules.upsert', { schedule: { title: 'x', prompt: 'y', rrule: 'FREQ=MONTHLY' } })).toMatchObject({ ok: false, code: 'invalid_schedule' })
    expect(await call('schedules.upsert', { startAtLogin: true })).toMatchObject({ ok: true, startAtLogin: true })

  })

  it('schedule proposal card: Cancel keeps nothing, Save stores it', async () => {
    const m = await mk()
    const a = m.platform.scheduler.propose({ title: 'A', prompt: 'x', spec: { kind: 'daily', hour: 7, minute: 0 }, profileId: 'p-home' }, { runId: 'r', chatId: 'c' })
    expect((await m.call('schedules.list', {})).proposals).toHaveLength(1)
    expect(await m.call('schedules.answer', { kind: 'proposal', proposalId: a.proposalId, save: false })).toMatchObject({ ok: true })
    expect((await m.call('schedules.list', {})).schedules).toHaveLength(0)
    const b = m.platform.scheduler.propose({ title: 'B', prompt: 'x', spec: { kind: 'daily', hour: 7, minute: 0 }, profileId: 'p-home' }, { runId: 'r', chatId: 'c' })
    const saved = await m.call('schedules.answer', { kind: 'proposal', proposalId: b.proposalId, save: true, confirmPrompt: 'x', edits: { title: 'B2' } })
    expect(saved.schedule.title).toBe('B2')
    expect(await m.call('schedules.answer', { kind: 'proposal', proposalId: b.proposalId, save: true })).toMatchObject({ ok: false, code: 'not_found' })
    void fixedOffsetTz
  })

  it('skills: list is a plain array for the composer; save, run, delete', async () => {
    const { call, rt } = await mk()
    const saved = await call('skills.save', { name: 'Order status', prompt: 'Check my order', startUrl: 'https://shop.example/orders' })
    expect(saved.ok).toBe(true)
    const list = await call('skills.list', undefined)
    expect(Array.isArray(list)).toBe(true)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ name: 'Order status', id: saved.skill.id })
    expect(await call('skills.list', { prefix: 'zzz' })).toEqual([])
    expect(await call('skills.save', { name: 'Order status', prompt: 'dup' })).toMatchObject({ ok: false, code: 'invalid' })
    expect(await call('skills.save', { fromRunId: 'nope', name: 'x' })).toMatchObject({ ok: false, code: 'no_run' })
    expect(await call('skills.run', { id: saved.skill.id })).toMatchObject({ ok: true, runId: 'run_s', chatId: 'chat_s' })
    expect(rt).toBeTruthy()
    expect(await call('skills.run', { id: 'nope' })).toMatchObject({ ok: false, code: 'not_found' })
    expect(await call('skills.delete', { id: saved.skill.id })).toMatchObject({ ok: true })
    expect(await call('skills.list', {})).toEqual([])
  })

  it('memory: proposals answered Save/No, edited, pinned, deleted, per-chat switch', async () => {
    const { call, platform } = await mk()
    const p = platform.memory.propose('Prefers aisle seats', { runId: 'r', chatId: 'c1' })
    const listed = await call('memory.list', {})
    expect(listed.proposals).toHaveLength(1)
    expect(listed.memories).toHaveLength(0)
    const saved = await call('memory.answer', { id: p.id, save: true })
    expect(saved.memory.text).toBe('Prefers aisle seats')
    expect(await call('memory.answer', { id: p.id, save: true })).toMatchObject({ ok: false, code: 'not_found' })
    expect((await call('memory.update', { id: saved.memory.id, text: 'Prefers window seats' })).memory.text).toBe('Prefers window seats')
    expect((await call('memory.update', { add: 'Lives in Lyon' })).memory.source).toBe('user')
    expect((await call('memory.update', { chatId: 'c1', disabled: true })).disabledChats).toEqual(['c1'])
    expect(platform.memoryForPrompt('c1')).toBe('')
    expect(platform.memoryForPrompt('c2')).toContain('window seats')
    expect(await call('memory.delete', { id: saved.memory.id })).toMatchObject({ ok: true })
    expect((await call('memory.list', {})).memories).toHaveLength(1)
  })
})

// K37-1 (review review, 24 Dec 2026): a skill started from the message box of a chat where something still works. skills.run / runLibrary start a run of their own in that chat (runtime.startRun
// asks nobody), so the handler refuses it with the code a message there gets, and nothing is started. A free chat, and a skill without a chat, are never refused.
describe('K37-1: a skill started in a chat that is still working', () => {
  async function world() {
    const starts: Array<{ chat?: string }> = []
    const own = new Set<string>(), agents = new Set<string>()
    const store = memoryStore()
    const rt = Object.assign(
      createLocalRuntime({
        store,
        onStartRun: (input) => {
          const chat = input.principal?.kind === 'agent' ? input.principal.chatId : undefined
          starts.push({ chat })
          return { runId: `run_${starts.length}`, chatId: chat ?? 'chat_new' }
        },
      }),
      // the runtime's own answer: a run of this chat is still going (a hosted coding agent's run is one of them)
      { chatBusy: (chatId: string) => own.has(chatId) || agents.has(chatId) },
    )
    const w = await mk({ store, runtime: rt, codingAgentIn: (chatId: string) => agents.has(chatId) })
    const saved = await w.call('skills.save', { name: 'Order status', prompt: 'Check my order', startUrl: 'https://shop.example/orders' })
    expect(saved.ok).toBe(true)
    return { call: w.call, starts, own, agents, id: saved.skill.id as string }
  }

  it("a task of Acira's own still works there: refused as busy, with the sentence that is true, and nothing is started", async () => {
    const w = await world()
    w.own.add('chat-1')
    const r = await w.call('skills.run', { id: w.id, chatId: 'chat-1' })
    expect(r).toMatchObject({ ok: false, code: 'acp_busy', message: 'A task is still working in this chat. Wait for it to finish, or press Stop.' })
    expect(r.message).not.toMatch(/coding agent/i)
    expect(w.starts).toEqual([])
  })

  it("the person's coding agent works there: the same code, and only then the sentence names it; a ready-made skill goes the same way", async () => {
    const w = await world()
    w.agents.add('chat-2')
    expect(await w.call('skills.run', { id: w.id, chatId: 'chat-2' })).toMatchObject({ ok: false, code: 'acp_busy', message: 'The coding agent is still working in this chat. Wait for it to finish, or press Stop.' })
    expect(await w.call('skills.run', { libraryId: 'summarize-article', params: {}, chatId: 'chat-2' })).toMatchObject({ ok: false, code: 'acp_busy' })
    expect(w.starts).toEqual([])
  })

  it('a free chat: the skill starts in it, whatever works in other chats; and a chat that has become free takes it again', async () => {
    const w = await world()
    w.own.add('chat-1')
    w.agents.add('chat-2')
    expect(await w.call('skills.run', { id: w.id, chatId: 'chat-3' })).toMatchObject({ ok: true, chatId: 'chat-3' })
    expect(w.starts).toEqual([{ chat: 'chat-3' }])
    w.own.delete('chat-1')
    expect(await w.call('skills.run', { id: w.id, chatId: 'chat-1' })).toMatchObject({ ok: true, chatId: 'chat-1' })
    expect(w.starts).toHaveLength(2)
  })

  it('a skill without a chat is never refused: it gets a chat of its own', async () => {
    const w = await world()
    w.own.add('chat-1')
    w.agents.add('chat-2')
    expect(await w.call('skills.run', { id: w.id })).toMatchObject({ ok: true, chatId: 'chat_new' })
    expect(w.starts).toHaveLength(1)
    expect(w.starts[0]!.chat).toBeUndefined()
  })

  it('a runtime that cannot say whether a chat is busy refuses nothing (as before)', async () => {
    const { call } = await mk()
    const saved = await call('skills.save', { name: 'Order status', prompt: 'Check my order' })
    expect(await call('skills.run', { id: saved.skill.id, chatId: 'chat-9' })).toMatchObject({ ok: true })
  })
})
