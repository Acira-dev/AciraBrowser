// SPDX-License-Identifier: AGPL-3.0-only
// Installing the Acira skill into coding agents (Claude Code skill folder; Codex / Gemini CLI / OpenCode instructions file): exact plan, consent,
// backup, only Acira's own file or marked block touched, update, remove, and the IPC steps. Temporary HOME only.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type PathContext } from '../../src/mcp/config-writer'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { createPlatform, type Platform } from '../../src/mcp/platform'
import { ACIRA_AWAIT_TOOL, ACIRA_RUN_TASK, ACIRA_STATUS_TOOL, SERVER_INSTRUCTIONS } from '../../src/mcp/tool-defs'
import {
  applySkillInstall,
  isSkillTarget,
  planSkillInstall,
  removeSkillInstall,
  scanSkill,
  skillBlock,
  skillBody,
  skillFile,
  skillFilePath,
  SKILL_TARGETS,
  type SkillTargetId,
} from '../../src/mcp/skill-install'
import { FAKE_TOOLS, memoryStore } from './helpers'

let home: string
let ctx: PathContext
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'acira-skill-'))
  ctx = { home, platform: 'win32', env: { APPDATA: path.join(home, 'AppData', 'Roaming') } }
})
const put = (id: SkillTargetId, text: string) => {
  const f = skillFilePath(id, ctx)
  mkdirSync(path.dirname(f), { recursive: true })
  writeFileSync(f, text)
  return f
}
const siblings = (f: string) => readdirSync(path.dirname(f))

describe('where the skill goes', () => {
  it('Claude Code: its skills folder; Codex / Gemini CLI / OpenCode: the instructions file the agent already reads', () => {
    expect(skillFilePath('claude-code', ctx)).toBe(path.join(home, '.claude', 'skills', 'acira-browser', 'SKILL.md'))
    expect(skillFilePath('codex', ctx)).toBe(path.join(home, '.codex', 'AGENTS.md'))
    expect(skillFilePath('gemini-cli', ctx)).toBe(path.join(home, '.gemini', 'GEMINI.md'))
    expect(skillFilePath('opencode', ctx)).toBe(path.join(home, '.config', 'opencode', 'AGENTS.md'))
    const moved: PathContext = { home, platform: 'linux', env: { CLAUDE_CONFIG_DIR: path.join(home, 'cc'), CODEX_HOME: path.join(home, 'cx'), XDG_CONFIG_HOME: path.join(home, 'xdg') } }
    expect(skillFilePath('claude-code', moved)).toBe(path.join(home, 'cc', 'skills', 'acira-browser', 'SKILL.md'))
    expect(skillFilePath('codex', moved)).toBe(path.join(home, 'cx', 'AGENTS.md'))
    expect(skillFilePath('opencode', moved)).toBe(path.join(home, 'xdg', 'opencode', 'AGENTS.md'))
    expect(SKILL_TARGETS.map((t) => t.id)).toEqual(['claude-code', 'codex', 'gemini-cli', 'opencode'])
    expect(isSkillTarget('codex')).toBe(true)
    expect(isSkillTarget('cursor')).toBe(false)
  })
})

describe('the text', () => {
  it('is a valid Agent Skill (frontmatter name + description) and names only tools Acira really publishes', () => {
    const f = skillFile()
    expect(f).toMatch(/^---\nname: acira-browser\ndescription: ".{40,}"\n---\n/)
    const body = skillBody()
    for (const tool of [ACIRA_RUN_TASK, ACIRA_STATUS_TOOL.name, ACIRA_AWAIT_TOOL.name, 'tabs', 'snapshot', 'act']) expect(body).toContain(`\`${tool}\``)
    // the same handling as the server's own instructions: lease, approvals, untrusted text, Stop
    for (const word of ['awaiting_lease', 'awaiting_approval', 'acira_await_approval', 'cancelled', 'UNTRUSTED']) {
      expect(SERVER_INSTRUCTIONS + ACIRA_AWAIT_TOOL.description).toContain(word)
      expect(body).toContain(word)
    }
    expect(body).toMatch(/model quota/)
    // static and plain: no URLs, no tokens, no scripts, nothing to follow
    expect(body).not.toMatch(/https?:\/\//)
    expect(body).not.toMatch(/<script|data:|[A-Za-z0-9_-]{40,}/)
  })

  it('the instructions block carries begin and end markers and the same body', () => {
    const b = skillBlock()
    expect(b.startsWith('<!-- acira:begin v1')).toBe(true)
    expect(b.trimEnd().endsWith('<!-- acira:end -->')).toBe(true)
    expect(b).toContain(skillBody().trimEnd())
  })
})

describe('Claude Code (skill folder)', () => {
  it('plan shows the exact file and text; apply creates it; scan says installed; remove deletes it and the empty folder', async () => {
    const plan = await planSkillInstall('claude-code', ctx)
    expect(plan).toMatchObject({ harness: 'claude-code', kind: 'skill', file: skillFilePath('claude-code', ctx), fileExists: false, state: 'not_installed', text: skillFile() })
    expect(plan.blocked).toBeUndefined()
    expect(plan.disclosure).toMatch(/static/)
    expect(await scanSkill('claude-code', ctx)).toMatchObject({ detected: false, state: 'not_installed' })
    mkdirSync(path.join(home, '.claude'), { recursive: true })
    expect((await scanSkill('claude-code', ctx)).detected).toBe(true)

    const res = await applySkillInstall('claude-code', ctx, () => 1)
    expect(res).toMatchObject({ created: true, updated: false })
    expect(res.backup).toBeUndefined()
    expect(readFileSync(res.file, 'utf8')).toBe(skillFile())
    expect(await scanSkill('claude-code', ctx)).toMatchObject({ state: 'installed', detected: true })

    const d = await removeSkillInstall('claude-code', ctx, () => 2)
    expect(d.removed).toBe(true)
    expect(existsSync(d.file)).toBe(false)
    // the backup of what was removed sits in the folder on purpose
    expect(siblings(d.file).filter((n) => n.includes('acira-backup'))).toHaveLength(1)
    expect((await scanSkill('claude-code', ctx)).state).toBe('not_installed')
    expect((await removeSkillInstall('claude-code', ctx)).removed).toBe(false)
  })

  it('an older copy shows as outdated and Update rewrites it with a backup', async () => {
    const f = put('claude-code', skillFile().replace('Prefer it for multi-step jobs.', 'OLD TEXT'))
    expect((await scanSkill('claude-code', ctx)).state).toBe('outdated')
    const res = await applySkillInstall('claude-code', ctx, () => 5)
    expect(res.updated).toBe(true)
    expect(readFileSync(f, 'utf8')).toBe(skillFile())
    expect(readFileSync(res.backup!, 'utf8')).toContain('OLD TEXT')
  })

  it('a SKILL.md that Acira did not write is never overwritten or removed', async () => {
    const mine = '---\nname: acira-browser\ndescription: my own\n---\nmy own steps\n'
    const f = put('claude-code', mine)
    const plan = await planSkillInstall('claude-code', ctx)
    expect(plan.state).toBe('foreign')
    expect(plan.blocked).toMatch(/did not write/)
    await expect(applySkillInstall('claude-code', ctx)).rejects.toThrow(/did not write/)
    await expect(removeSkillInstall('claude-code', ctx)).rejects.toThrow(/did not write/)
    expect(readFileSync(f, 'utf8')).toBe(mine)
    expect(siblings(f)).toEqual(['SKILL.md'])
  })
})

describe('instructions-file agents (Codex, Gemini CLI, OpenCode)', () => {
  for (const id of ['codex', 'gemini-cli', 'opencode'] as const) {
    it(`${id}: no file yet is created with just the block; remove deletes the file Acira made`, async () => {
      const f = skillFilePath(id, ctx)
      const res = await applySkillInstall(id, ctx)
      expect(res.created).toBe(true)
      expect(readFileSync(f, 'utf8')).toBe(skillBlock())
      expect((await scanSkill(id, ctx)).state).toBe('installed')
      expect((await removeSkillInstall(id, ctx)).removed).toBe(true)
      expect(existsSync(f)).toBe(false)
    })

    it(`${id}: the user's own text is kept byte for byte; the block is appended after a blank line and removed exactly`, async () => {
      const mine = '# My rules\n\n- Always use tabs.\n- Never touch prod.\n'
      const f = put(id, mine)
      const plan = await planSkillInstall(id, ctx)
      expect(plan).toMatchObject({ kind: 'instructions', fileExists: true, state: 'not_installed', text: skillBlock() })
      const res = await applySkillInstall(id, ctx, () => 11)
      expect(readFileSync(res.backup!, 'utf8')).toBe(mine)
      const after = readFileSync(f, 'utf8')
      expect(after.startsWith(`${mine}\n<!-- acira:begin`)).toBe(true)
      expect(after.endsWith('<!-- acira:end -->\n')).toBe(true)
      expect((await scanSkill(id, ctx)).state).toBe('installed')

      // installing again replaces the same block (one block only)
      await applySkillInstall(id, ctx, () => 12)
      expect(readFileSync(f, 'utf8')).toBe(after)
      expect(readFileSync(f, 'utf8').match(/acira:begin/g)).toHaveLength(1)

      expect((await removeSkillInstall(id, ctx, () => 13)).removed).toBe(true)
      expect(readFileSync(f, 'utf8')).toBe(mine)
    })
  }

  it('text on both sides of an old block is kept when it is updated in place; an older block shows as outdated', async () => {
    const f = put('codex', 'before\n\n<!-- acira:begin v0 (old) -->\nold text\n<!-- acira:end -->\n\nafter\n')
    expect((await scanSkill('codex', ctx)).state).toBe('outdated')
    await applySkillInstall('codex', ctx, () => 1)
    const text = readFileSync(f, 'utf8')
    expect(text.startsWith('before\n\n<!-- acira:begin v1')).toBe(true)
    expect(text.endsWith('<!-- acira:end -->\n\nafter\n')).toBe(true)
    expect(text).not.toContain('old text')
    expect((await scanSkill('codex', ctx)).state).toBe('installed')
    await removeSkillInstall('codex', ctx, () => 2)
    expect(readFileSync(f, 'utf8')).toBe('before\n\nafter\n')
  })

  it('keeps Windows line endings in a CRLF file', async () => {
    const mine = '# Rules\r\n\r\n- one\r\n'
    const f = put('gemini-cli', mine)
    await applySkillInstall('gemini-cli', ctx, () => 1)
    const text = readFileSync(f, 'utf8')
    expect(text.replace(/\r\n/g, '')).not.toContain('\n')
    expect(text.startsWith(`${mine}\r\n<!-- acira:begin`)).toBe(true)
    expect((await scanSkill('gemini-cli', ctx)).state).toBe('installed')
    await removeSkillInstall('gemini-cli', ctx, () => 2)
    expect(readFileSync(f, 'utf8')).toBe(mine)
  })

  it('a begin marker without its end (or the other way round) is never edited', async () => {
    for (const broken of ['intro\n<!-- acira:begin v1 -->\nhalf a block\n', 'intro\n<!-- acira:end -->\n', 'x\n<!-- acira:end -->\ny\n<!-- acira:begin v1 -->\n']) {
      const f = put('codex', broken)
      expect((await planSkillInstall('codex', ctx)).blocked).toMatch(/marker/)
      await expect(applySkillInstall('codex', ctx)).rejects.toThrow(/marker/)
      await expect(removeSkillInstall('codex', ctx)).rejects.toThrow(/marker/)
      expect(readFileSync(f, 'utf8')).toBe(broken)
      expect(siblings(f).filter((n) => n.includes('acira'))).toEqual([])
    }
  })
})

describe('IPC: mcp.connect skill steps', () => {
  const platforms: Platform[] = []
  afterEach(async () => {
    for (const p of platforms.splice(0)) await p.dispose()
  })
  async function mk(over: Partial<Parameters<typeof createPlatform>[0]> = {}) {
    const store = memoryStore()
    const rt = createLocalRuntime({ store, onStartRun: () => ({ runId: 'run_s', chatId: 'chat_s' }) })
    const platform = createPlatform({ store, runtime: rt, browserTools: () => FAKE_TOOLS, activeProfileId: () => 'p-home', ports: [0], pathCtx: ctx, ...over })
    platforms.push(platform)
    await platform.start()
    const call = async (name: string, payload: unknown, who: { senderIsPanel?: boolean } | null = { senderIsPanel: true }): Promise<any> => {
      const r = await platform.invoke(name, payload, who ?? undefined)
      if (typeof r === 'symbol') throw new Error(`not handled: ${name}`)
      return r
    }
    return { call }
  }

  it('plan needs no authority and writes nothing; write and remove need the panel, a confirmation and (if present) the native dialog', async () => {
    const dialogs: string[] = []
    const { call } = await mk({ confirmConfigWrite: async (plan) => (dialogs.push(`${plan.name}|${plan.file}|${plan.entryText.slice(0, 12)}`), true) })
    const file = skillFilePath('claude-code', ctx)

    const plan = await call('mcp.connect', { harness: 'claude-code', step: 'skill_plan' }, null)
    expect(plan.ok).toBe(true)
    expect(plan.skill).toMatchObject({ file, state: 'not_installed', text: skillFile(), kind: 'skill' })
    expect(existsSync(file)).toBe(false)

    expect(await call('mcp.connect', { harness: 'claude-code', step: 'skill_write', confirmed: true }, null)).toMatchObject({ ok: false, code: 'untrusted_sender' })
    expect(await call('mcp.connect', { harness: 'claude-code', step: 'skill_write', confirmed: true }, { senderIsPanel: false })).toMatchObject({ ok: false, code: 'untrusted_sender' })
    expect(await call('mcp.connect', { harness: 'claude-code', step: 'skill_write' })).toMatchObject({ ok: false, code: 'not_confirmed' })
    expect(await call('mcp.connect', { harness: 'cursor', step: 'skill_plan' })).toMatchObject({ ok: false, code: 'unknown_agent' })
    expect(existsSync(file)).toBe(false)
    expect(dialogs).toEqual([])

    const w = await call('mcp.connect', { harness: 'claude-code', step: 'skill_write', confirmed: true })
    expect(w).toMatchObject({ ok: true, created: true, file })
    expect(readFileSync(file, 'utf8')).toBe(skillFile())
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0]).toContain('Claude Code (Acira skill)')
    expect(dialogs[0]).toContain(file)

    // the status scan reports it for the agents that have a skill target, and nothing for the others
    await call('mcp.toggle', { enabled: true })
    const st = await call('mcp.status', { scan: true })
    expect(st.harnesses.find((h: any) => h.harness === 'claude-code').skill).toMatchObject({ state: 'installed', kind: 'skill' })
    expect(st.harnesses.find((h: any) => h.harness === 'codex').skill).toMatchObject({ state: 'not_installed', kind: 'instructions' })
    expect(st.harnesses.find((h: any) => h.harness === 'cursor').skill).toBeUndefined()

    expect(await call('mcp.connect', { harness: 'claude-code', step: 'skill_remove' }, null)).toMatchObject({ ok: false, code: 'untrusted_sender' })
    expect(await call('mcp.connect', { harness: 'claude-code', step: 'skill_remove' })).toMatchObject({ ok: false, code: 'not_confirmed' })
    const r = await call('mcp.connect', { harness: 'claude-code', step: 'skill_remove', confirmed: true })
    expect(r).toMatchObject({ ok: true, removed: true, file })
    expect(existsSync(file)).toBe(false)
  })

  it('a native dialog that says no writes nothing; a file Acira did not write is reported, not replaced', async () => {
    const no = await mk({ confirmConfigWrite: async () => false })
    expect(await no.call('mcp.connect', { harness: 'codex', step: 'skill_write', confirmed: true })).toMatchObject({ ok: false, code: 'declined' })
    expect(existsSync(skillFilePath('codex', ctx))).toBe(false)

    const mine = '---\nname: acira-browser\n---\nmy own\n'
    const f = put('claude-code', mine)
    const r = await no.call('mcp.connect', { harness: 'claude-code', step: 'skill_write', confirmed: true })
    expect(r).toMatchObject({ ok: false, code: 'blocked' })
    expect(readFileSync(f, 'utf8')).toBe(mine)
  })
})
