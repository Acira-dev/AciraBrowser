// SPDX-License-Identifier: AGPL-3.0-only
// R101 S2 (E2 / E10): the acknowledgement of a hosted coding agent also says what the agent's OWN settings let it run without asking, and where it keeps its own record.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectAgents } from '../../src/acp/detect'
import { ownSettingsLines, parseLooseJson, transcriptDir, type OwnRead } from '../../src/acp/own-config'

const HOME = join(tmpdir(), 'person-home')
const files = (map: Record<string, string>) => ({
  read: (p: string): OwnRead => (p in map ? (map[p] === '<<unreadable>>' ? { error: true } : { text: map[p] as string }) : { missing: true }),
  list: (dir: string): string[] => Object.keys(map).filter((p) => p.startsWith(dir + (dir.endsWith('/') || dir.endsWith('\\') ? '' : '\\')) || p.startsWith(dir + '/')).map((p) => p.slice(dir.length + 1)).filter((n) => !/[\\/]/.test(n)),
})
const texts = (lines: Array<{ sentence: string }>): string[] => lines.map((l) => l.sentence)

describe('Codex', () => {
  const cfg = [
    'model = "gpt-6.1-sol"',
    'approval_policy = "never"   # comment',
    'sandbox_mode = "danger-full-access"',
    '',
    '[mcp_servers.github]',
    'command = "npx"',
    '[mcp_servers.github.env]',
    'TOKEN = "x"',
    '[mcp_servers."my docs"]',
    'url = "https://docs.test"',
    '[projects."C:\\\\work"]',
    'trust_level = "trusted"',
    '[profiles.safe]',
    'approval_policy = "never"',
  ].join('\n')
  const rules = ['prefix_rule(pattern=["git", "status"], decision="allow")', 'prefix_rule(pattern=["rm"], decision="forbidden")', 'prefix_rule(', '  pattern = ["npm", "test"],', '  decision = "allow",', ')'].join('\n')

  it('lists the approval setting, the sandbox, the connected programs and the approved commands, then where its record is', () => {
    const dir = join(HOME, '.codex')
    const lines = ownSettingsLines('codex', 'Codex CLI', { env: {}, home: HOME, ...files({ [join(dir, 'config.toml')]: cfg, [join(dir, 'rules', 'default.rules')]: rules }) })
    const t = texts(lines)
    expect(t[0]).toBe('This agent’s own settings let it run these without asking:')
    expect(t).toContain('· Everything: its approval setting is “never”, so it acts without asking.')
    expect(t).toContain('· Anything on this computer: its sandbox is switched off (“danger-full-access”).')
    expect(t).toContain('· Its own connected program “github”, which it starts itself.')
    expect(t).toContain('· Its own connected program “my docs”, which it starts itself.')
    expect(t).toContain('· git status')
    expect(t).toContain('· npm test')
    expect(t.join('\n')).not.toContain('rm')
    expect(t.join('\n')).not.toContain('safe') // a profile's setting is not what runs by default
    expect(lines.every((l) => /^say\.acp\.own\./.test(l.say.id))).toBe(true)
    expect(t[t.length - 1]).toMatch(/^Codex CLI keeps its own record of every task, including the text of the pages it reads, in ~[\\/]\.codex[\\/]sessions\. Acira asked it not to keep its prompt history, but cannot delete or switch off this record\.$/)
  })
  it('CODEX_HOME moves both the settings and the record', () => {
    const dir = join(tmpdir(), 'elsewhere')
    const lines = ownSettingsLines('codex', 'Codex CLI', { env: { CODEX_HOME: dir }, home: HOME, ...files({ [join(dir, 'config.toml')]: 'approval_policy = "never"' }) })
    expect(texts(lines)[1]).toContain('approval setting is “never”')
    expect(texts(lines).at(-1)).toContain(join(dir, 'sessions'))
  })
  it('the strict settings are not listed', () => {
    const dir = join(HOME, '.codex')
    const lines = ownSettingsLines('codex', 'Codex CLI', { env: {}, home: HOME, ...files({ [join(dir, 'config.toml')]: 'approval_policy = "untrusted"\nsandbox_mode = "read-only"' }) })
    expect(texts(lines)[0]).toBe('Its own settings do not pre-approve anything.')
  })
})

describe('Gemini CLI', () => {
  it('lists an approval mode that never asks, allowed tools, auto accept, trusted and plain connected programs, and policy rules', () => {
    const dir = join(HOME, '.gemini')
    const settings = `{
      // comments and trailing commas are allowed in this file
      "general": { "defaultApprovalMode": "yolo" },
      "tools": { "allowed": ["run_shell_command(git status)", "web_fetch"], "autoAccept": true, },
      "mcpServers": { "files": { "command": "x", "trust": true }, "search": { "url": "https://s.test" } },
    }`
    const policy = '[[rule]]\ntoolName = "run_shell_command"\ncommandPrefix = "ls"\ndecision = "allow"\npriority = 100\n\n[[rule]]\ntoolName = "write_file"\ndecision = "deny"\n'
    const lines = ownSettingsLines('gemini', 'Gemini CLI', { env: {}, home: HOME, ...files({ [join(dir, 'settings.json')]: settings, [join(dir, 'policies', 'mine.toml')]: policy }) })
    const t = texts(lines)
    expect(t).toContain('· Everything: its approval setting is “yolo”, so it acts without asking.')
    expect(t).toContain('· Any call it judges safe: its “auto accept” setting is on.')
    expect(t).toContain('· run_shell_command(git status)')
    expect(t).toContain('· web_fetch')
    expect(t).toContain('· Every tool of its connected program “files”.')
    expect(t).toContain('· Its own connected program “search”, which it starts itself.')
    expect(t).toContain('· And 1 more.') // seven entries: six are shown
    expect(t.at(-1)).toContain('.gemini')
  })
  it('policy files: an allow rule is listed, a deny rule is not', () => {
    const policy = ['[[rule]]', 'toolName = "run_shell_command"', 'commandPrefix = "ls"', 'decision = "allow"', 'priority = 100', '', '[[rule]]', 'toolName = "write_file"', 'decision = "deny"', ''].join(String.fromCharCode(10))
    const t = texts(ownSettingsLines('gemini', 'Gemini CLI', { env: {}, home: HOME, ...files({ [join(HOME, '.gemini', 'policies', 'mine.toml')]: policy }) }))
    expect(t).toContain('· run_shell_command: ls')
    expect(t.join(String.fromCharCode(10))).not.toContain('write_file')
  })
  it('a settings file that is not valid JSON is said to be unreadable, not guessed at', () => {
    const lines = ownSettingsLines('gemini', 'Gemini CLI', { env: {}, home: HOME, ...files({ [join(HOME, '.gemini', 'settings.json')]: '{ not json' }) })
    expect(texts(lines)[0]).toBe('Its own settings file could not be read, so Acira cannot tell what it lets run without asking.')
  })
})

describe('opencode', () => {
  it('lists permissions set to allow (also per pattern) and its connected programs', () => {
    const f = join(HOME, '.config', 'opencode', 'opencode.json')
    const cfg = '{"permission":{"edit":"allow","bash":{"git *":"allow","rm *":"deny","*":"ask"},"webfetch":"ask"},"mcp":{"docs":{"type":"local","command":["x"]},"off":{"enabled":false}}}'
    const lines = ownSettingsLines('opencode', 'opencode', { env: {}, home: HOME, ...files({ [f]: cfg }) })
    const t = texts(lines)
    expect(t).toContain('· edit')
    expect(t).toContain('· bash: git *')
    expect(t.join('\n')).not.toContain('rm *')
    expect(t.join('\n')).not.toContain('webfetch')
    expect(t).toContain('· Its own connected program “docs”, which it starts itself.')
    expect(t.join('\n')).not.toContain('“off”')
    expect(t.at(-1)).toMatch(/\.local[\\/]share[\\/]opencode/)
  })
  it('"permission": "allow" is everything', () => {
    const lines = ownSettingsLines('opencode', 'opencode', { env: {}, home: HOME, ...files({ [join(HOME, '.config', 'opencode', 'opencode.json')]: '{"permission":"allow"}' }) })
    expect(texts(lines)[1]).toContain('approval setting is “allow”')
  })
})

describe('the list', () => {
  it('shows six, then how many more; an entry that appears twice is one', () => {
    const dir = join(HOME, '.codex')
    const rules = Array.from({ length: 10 }, (_v, i) => `prefix_rule(pattern=["tool${i}"], decision="allow")`).join('\n') + '\nprefix_rule(pattern=["tool0"], decision="allow")'
    const lines = ownSettingsLines('codex', 'Codex CLI', { env: {}, home: HOME, ...files({ [join(dir, 'rules', 'a.rules')]: rules }) })
    const t = texts(lines)
    expect(t.filter((x) => x.startsWith('· tool'))).toHaveLength(6)
    expect(t).toContain('· And 4 more.')
  })
  it('nothing to find when there is no settings file at all', () => {
    expect(texts(ownSettingsLines('codex', 'Codex CLI', { env: {}, home: HOME, ...files({}) }))[0]).toBe('Its own settings do not pre-approve anything.')
  })
  it('a file that cannot be read is said so; what was found elsewhere is still listed', () => {
    const dir = join(HOME, '.codex')
    const lines = ownSettingsLines('codex', 'Codex CLI', { env: {}, home: HOME, ...files({ [join(dir, 'config.toml')]: '<<unreadable>>', [join(dir, 'rules', 'a.rules')]: 'prefix_rule(pattern=["ls"], decision="allow")' }) })
    const t = texts(lines)
    expect(t).toContain('· ls')
    expect(t).toContain('Its own settings file could not be read, so Acira cannot tell what it lets run without asking.')
  })
  it('control characters and long names in a setting cannot shape the line', () => {
    const f = join(HOME, '.config', 'opencode', 'opencode.json')
    const lines = ownSettingsLines('opencode', 'opencode', { env: {}, home: HOME, ...files({ [f]: JSON.stringify({ permission: { ['x\u200b\n' + 'y'.repeat(300)]: 'allow' } }) }) })
    const item = texts(lines)[1] as string
    expect(item).not.toMatch(/[\n\u200b]/)
    expect(item.length).toBeLessThan(90)
  })
  it('Claude Code and Hermes add nothing here', () => {
    expect(ownSettingsLines('claude', 'Claude Code', { env: {}, home: HOME, ...files({}) })).toEqual([])
    expect(ownSettingsLines('hermes', 'Hermes Agent', { env: {}, home: HOME, ...files({}) })).toEqual([])
    expect(transcriptDir('claude', { env: {}, home: HOME })).toBeUndefined()
  })
  it('parseLooseJson keeps comment-like text inside strings', () => {
    expect(parseLooseJson('{"a":"http://x//y /* z */", /* c */ "b":[1,2,],}')).toEqual({ a: 'http://x//y /* z */', b: [1, 2] })
  })
})

describe('read-only', () => {
  it('the module has no way to write: no write, create, rename or remove call is imported', () => {
    const src = readFileSync(new URL('../../src/acp/own-config.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/writeFile|appendFile|mkdir|rename|unlink|rmSync|rm\(|copyFile|createWriteStream|chmod/)
    expect(src).toMatch(/import \{ readdirSync, readFileSync \} from 'node:fs'/)
  })
})

describe('on the acknowledgement of the connect flow', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  it('detectAgents puts the lines before the closing "not verified" line, for a limited agent; the real files are only read', async () => {
    const root = mkdtempSync(join(tmpdir(), 'acp-own-'))
    dirs.push(root)
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'codex.cmd'), '')
    const home = join(root, 'home')
    mkdirSync(join(home, '.codex'), { recursive: true })
    const cfgPath = join(home, '.codex', 'config.toml')
    writeFileSync(cfgPath, 'approval_policy = "never"\n')
    const before = readFileSync(cfgPath, 'utf8')
    const run = async (_f: string, args: string[]) => ({ code: 0, stdout: args[0] === '--version' ? 'codex-cli 0.167.0' : 'Logged in using ChatGPT', stderr: '', timedOut: false })
    const d = await detectAgents({ adaptersDir: root, env: { PATH: bin }, platform: 'win32', run: run as never, home })
    const lines = d.codex.view.isolationLines ?? []
    const ids = lines.map((l) => l.say.id)
    expect(ids[0]).toBe('say.acp.iso.codex.can')
    expect(ids[1]).toBe('say.acp.iso.codex.does')
    expect(ids.slice(2, 4)).toEqual(['say.acp.own.head', 'say.acp.own.approval'])
    expect(ids.at(-2)).toMatch(/^say.acp.own.transcripts/)
    expect(ids.at(-1)).toBe('say.acp.iso.unverified')
    expect(d.codex.view.acknowledged).toBe(false)
    expect(readFileSync(cfgPath, 'utf8')).toBe(before) // never edited
  })
})
