// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectAgents, geminiFlagsFrom, parseClaudeStatus, parseCodexStatus, versionOf } from '../../src/acp/detect'
import { childEnvironment, findOnPath, mergePath, realBinaryOf, resolveAdapterLaunch, splitCommandLine, spawnSpecFor, WINDOWS_SHIM_REFUSAL } from '../../src/acp/launch'
import { ACP_AGENTS } from '../../src/acp/types'

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'acp-t-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('launch helpers', () => {
  it('finds a command on PATH, with the Windows shim extensions, and returns undefined otherwise', () => {
    const exists = (p: string): boolean => p === 'C:\\npm\\claude.cmd' || p === '/usr/bin/codex'
    expect(findOnPath('claude', { env: { Path: 'C:\\Windows;C:\\npm' }, platform: 'win32', exists })).toBe('C:\\npm\\claude.cmd')
    expect(findOnPath('codex', { env: { PATH: '/bin:/usr/bin' }, platform: 'linux', exists })).toBe('/usr/bin/codex')
    expect(findOnPath('gemini', { env: { PATH: '/bin:/usr/bin' }, platform: 'linux', exists })).toBeUndefined()
    expect(findOnPath('x', { env: {}, platform: 'linux', exists })).toBeUndefined()
  })

  it('resolves the real claude.exe behind the npm shim on Windows', () => {
    const exists = (p: string): boolean => p === 'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'
    expect(realBinaryOf('claude', 'C:\\npm\\claude.cmd', { platform: 'win32', exists })).toBe('C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe')
    expect(realBinaryOf('claude', '/usr/bin/claude', { platform: 'linux', exists })).toBe('/usr/bin/claude')
    expect(realBinaryOf('codex', 'C:\\npm\\codex.cmd', { platform: 'win32', exists: () => false })).toBe('C:\\npm\\codex.cmd')
  })

  it('refuses .cmd shims on Windows (no cmd.exe, ever), and leaves .exe and POSIX alone', () => {
    const spec = spawnSpecFor('C:\\npm\\claude.cmd', ['auth', 'status', 'a&b'], 'win32', { ComSpec: 'C:\\Windows\\System32\\cmd.exe' })
    expect(spec.refused).toBe(WINDOWS_SHIM_REFUSAL)
    expect(spec.command).toBe('C:\\npm\\claude.cmd')
    expect(spec.args).toEqual(['auth', 'status', 'a&b']) // handed to nothing: the caller does not start it
    expect(spawnSpecFor('C:\\x\\claude.exe', ['--version'], 'win32')).toEqual({ command: 'C:\\x\\claude.exe', args: ['--version'], windowsVerbatimArguments: false })
    expect(spawnSpecFor('/usr/bin/codex', ['--version'], 'linux')).toEqual({ command: '/usr/bin/codex', args: ['--version'], windowsVerbatimArguments: false })
  })

  it('splits a command line honouring quotes and keeping Windows backslashes', () => {
    expect(splitCommandLine('node "C:\\Program Files\\a.js" --x \'y z\'')).toEqual(['node', 'C:\\Program Files\\a.js', '--x', 'y z'])
    expect(() => splitCommandLine('node "oops')).toThrow(/unterminated/)
  })

  it('merges the login-shell PATH without duplicates', () => {
    expect(mergePath('/a:/b', '/b:/c', ':')).toBe('/a:/b:/c')
  })

  it('starts the child with the person\'s environment minus Acira\'s variables and secret-looking keys, and never lets an adapter open a browser', () => {
    const env = childEnvironment(
      { PATH: '/bin', HOME: '/h', ACIRA_BROWSER_TEST_DATA: '/x', ELECTRON_RUN_AS_NODE: '1', SUPABASE_URL: 'u', GITHUB_TOKEN: 't', AWS_SECRET_ACCESS_KEY: 's', ANTHROPIC_API_KEY: 'k', MY_SESSION_ID: 'x', APPDATA: 'C:\\a' },
      { CLAUDE_CODE_EXECUTABLE: '/bin/claude' },
      'win32',
    )
    expect(env.PATH).toBe('/bin')
    expect(env.HOME).toBe('/h')
    expect(env.APPDATA).toBe('C:\\a')
    expect(env.ANTHROPIC_API_KEY).toBe('k') // the person's own CLI may use its own key
    expect(env.ACIRA_BROWSER_TEST_DATA).toBeUndefined()
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(env.SUPABASE_URL).toBeUndefined()
    expect(env.GITHUB_TOKEN).toBeUndefined()
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined()
    expect(env.MY_SESSION_ID).toBeUndefined()
    expect(env.NO_BROWSER).toBe('1')
    expect(env.CLAUDE_CODE_EXECUTABLE).toBe('/bin/claude')
  })

  it('Q-SEC (security board #8b): the child environment is an ALLOWLIST: only what the CLI needs to run and sign in passes', () => {
    const base = {
      Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\u', LOCALAPPDATA: 'C:\\l', TEMP: 'C:\\t', LANG: 'en_US.UTF-8', HTTPS_PROXY: 'http://proxy:8080',
      CLAUDE_CONFIG_DIR: 'C:\\c', CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_MODEL: 'm', OPENAI_API_KEY: 'o',
      AWS_ACCESS_KEY_ID: 'AKIA0000', AWS_SECRET_ACCESS_KEY: 's', GITHUB_PAT: 'ghp_x', DATABASE_URL: 'postgres://u:p@h/db', NPM_CONFIG_USERCONFIG: 'x', NODE_OPTIONS: '--require x',
      ACIRA_CLAUDE_CODE_X: 'no', ELECTRON_RUN_AS_NODE: '1', MY_RANDOM: 'v',
    }
    const env = childEnvironment(base, {}, 'win32')
    for (const k of ['Path', 'SystemRoot', 'USERPROFILE', 'LOCALAPPDATA', 'TEMP', 'LANG', 'HTTPS_PROXY', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_USE_VERTEX', 'ANTHROPIC_MODEL', 'OPENAI_API_KEY']) expect(env[k], k).toBe((base as Record<string, string>)[k])
    for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_PAT', 'DATABASE_URL', 'NPM_CONFIG_USERCONFIG', 'NODE_OPTIONS', 'ACIRA_CLAUDE_CODE_X', 'ELECTRON_RUN_AS_NODE', 'MY_RANDOM']) expect(env[k], k).toBeUndefined()
    // AWS credentials pass only when Claude Code is set to sign in through Bedrock
    const bed = childEnvironment({ ...base, CLAUDE_CODE_USE_BEDROCK: '1' }, {}, 'win32')
    expect(bed.AWS_ACCESS_KEY_ID).toBe('AKIA0000')
    expect(bed.GITHUB_PAT).toBeUndefined()
  })

  it('resolves the adapter launch from Acira\'s own folder (never npx, never a download) and points it at the person\'s own CLI', () => {
    const adapters = tmp()
    const claude = ACP_AGENTS.claude
    expect(resolveAdapterLaunch(claude, { adaptersDir: adapters, cliPath: '/usr/bin/claude', platform: 'linux' })).toBeUndefined() // not set up yet
    const entry = join(adapters, 'claude', 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist')
    mkdirSync(entry, { recursive: true })
    writeFileSync(join(entry, 'index.js'), '')
    // the Claude adapter cannot start without Anthropic's Agent SDK: without it nothing is launched
    expect(resolveAdapterLaunch(claude, { adaptersDir: adapters, cliPath: '/usr/bin/claude', platform: 'linux' })).toBeUndefined()
    mkdirSync(join(adapters, 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk'), { recursive: true })
    writeFileSync(join(adapters, 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'), '{}')
    const l = resolveAdapterLaunch(claude, { adaptersDir: adapters, cliPath: '/usr/bin/claude', platform: 'linux', nodeExec: { file: '/usr/bin/node', env: {} } })!
    expect(l.command).toBe('/usr/bin/node')
    expect(l.args[0]).toMatch(/claude-agent-acp[\\/]dist[\\/]index\.js$/)
    expect(l.env.CLAUDE_CODE_EXECUTABLE).toBe('/usr/bin/claude')
    expect(l.source).toBe('installed')
    const g = resolveAdapterLaunch(ACP_AGENTS.gemini, { adaptersDir: adapters, cliPath: '/usr/bin/gemini', geminiFlag: '--experimental-acp' })!
    expect(g).toMatchObject({ command: '/usr/bin/gemini', args: ['--experimental-acp'], source: 'native' })
    expect(resolveAdapterLaunch(ACP_AGENTS.gemini, { adaptersDir: adapters })).toBeUndefined()
  })
})

describe('detection', () => {
  it('parses versions and login status without keeping an e-mail address', () => {
    expect(versionOf('2.1.119 (Claude Code)')).toBe('2.1.119')
    expect(versionOf('codex-cli 0.133.0')).toBe('0.133.0')
    expect(versionOf('nothing')).toBeUndefined()
    const raw = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'person@example.com', orgName: 'Org', subscriptionType: 'max' })
    const parsed = parseClaudeStatus(raw)
    expect(parsed).toEqual({ login: 'signed_in', plan: 'max' })
    expect(JSON.stringify(parsed)).not.toContain('example.com')
    expect(parseClaudeStatus(JSON.stringify({ loggedIn: false }))).toEqual({ login: 'signed_out' })
    expect(parseClaudeStatus('Not JSON')).toEqual({ login: 'unknown' })
    expect(parseCodexStatus({ code: 0, stdout: 'Logged in using ChatGPT', stderr: '', timedOut: false })).toEqual({ login: 'signed_in', plan: 'ChatGPT' })
    expect(parseCodexStatus({ code: 1, stdout: '', stderr: 'Not logged in', timedOut: false }).login).toBe('signed_out')
    expect(parseCodexStatus({ code: null, stdout: '', stderr: '', timedOut: true }).login).toBe('unknown')
  })

  it('picks the ACP flag a Gemini CLI understands from its own --help', () => {
    expect(geminiFlagsFrom('  --acp   Starts the agent in ACP mode\n  --allowed-mcp-server-names  x')).toEqual({ flag: '--acp', allowMcp: true })
    expect(geminiFlagsFrom('  --experimental-acp  Starts the agent in ACP mode')).toEqual({ flag: '--experimental-acp', allowMcp: false })
    expect(geminiFlagsFrom('  --model')).toEqual({ allowMcp: false })
  })

  const base = (over: Record<string, { code: number; stdout: string }>) => async (file: string, args: string[]) => {
    const key = `${file.split(/[\\/]/).pop()} ${args.join(' ')}`
    for (const [k, v] of Object.entries(over)) if (key.includes(k)) return { code: v.code, stdout: v.stdout, stderr: '', timedOut: false }
    return { code: 1, stdout: '', stderr: '', timedOut: false }
  }

  it('reports each CLI honestly: not installed, needs a one-click set-up, needs login, ready', async () => {
    const adapters = tmp()
    const bin = tmp()
    for (const f of ['claude', 'codex', 'npm']) writeFileSync(join(bin, f), '')
    const run = base({ 'claude --version': { code: 0, stdout: '2.1.119 (Claude Code)' }, 'claude auth status': { code: 0, stdout: '{"loggedIn":true,"subscriptionType":"pro"}' }, 'codex --version': { code: 0, stdout: 'codex-cli 0.133.0' }, 'codex login status': { code: 1, stdout: 'Not logged in' } })
    const d = await detectAgents({ adaptersDir: adapters, env: { PATH: bin }, platform: 'linux', run: run as never })
    expect(d.gemini.view).toMatchObject({ status: 'not_installed', installed: false })
    expect(d.gemini.view.guidance).toMatch(/not installed/)
    expect(d.claude.view).toMatchObject({ installed: true, version: '2.1.119', login: 'signed_in', plan: 'pro', adapter: 'needs_setup', status: 'needs_setup' })
    expect(d.codex.view).toMatchObject({ login: 'signed_out', status: 'needs_setup' })
    // after "Set up" the adapters exist: the signed-in one is ready, the signed-out one says how to sign in
    for (const pkg of ['claude-agent-acp', 'codex-acp']) {
      const tree = pkg === 'claude-agent-acp' ? 'claude' : 'codex'
      const e = join(adapters, tree, 'node_modules', '@agentclientprotocol', pkg, 'dist')
      mkdirSync(e, { recursive: true })
      writeFileSync(join(e, 'index.js'), '')
      if (tree === 'claude') {
        mkdirSync(join(adapters, 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk'), { recursive: true })
        writeFileSync(join(adapters, 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'), '{}')
      }
    }
    const d2 = await detectAgents({ adaptersDir: adapters, env: { PATH: bin }, platform: 'linux', run: run as never, selected: 'claude' })
    expect(d2.claude.view).toMatchObject({ status: 'ready', selected: true })
    expect(d2.codex.view.status).toBe('needs_login')
    expect(d2.codex.view.guidance).toMatch(/codex login/)
    expect(d2.codex.view.selected).toBe(false)
    // no npm on PATH: the one-click set-up cannot run
    rmSync(join(bin, 'npm'))
    rmSync(join(adapters, 'claude'), { recursive: true, force: true })
    rmSync(join(adapters, 'codex'), { recursive: true, force: true })
    const d3 = await detectAgents({ adaptersDir: adapters, env: { PATH: bin }, platform: 'linux', run: run as never })
    expect(d3.claude.view.status).toBe('needs_node')
  })

  it('a Gemini CLI too old for ACP says so; an API key in the environment counts as signed in', async () => {
    const bin = tmp()
    writeFileSync(join(bin, 'gemini'), '')
    const run = base({ 'gemini --version': { code: 0, stdout: '0.1.0' }, 'gemini --help': { code: 0, stdout: '--model --yolo' } })
    const old = await detectAgents({ adaptersDir: tmp(), env: { PATH: bin }, platform: 'linux', run: run as never })
    expect(old.gemini.view.status).toBe('needs_update')
    const run2 = base({ 'gemini --version': { code: 0, stdout: '0.38.1' }, 'gemini --help': { code: 0, stdout: '--acp --allowed-mcp-server-names' } })
    const ok = await detectAgents({ adaptersDir: tmp(), env: { PATH: bin, GEMINI_API_KEY: 'x' }, platform: 'linux', run: run2 as never })
    expect(ok.gemini.view).toMatchObject({ status: 'ready', login: 'signed_in', adapter: 'not_needed' })
    expect(ok.gemini.geminiFlag).toBe('--acp')
    const unknown = await detectAgents({ adaptersDir: tmp(), env: { PATH: bin }, platform: 'linux', run: run2 as never })
    expect(unknown.gemini.view.login).toBe('unknown')
    expect(unknown.gemini.view.status).toBe('ready')
    expect(unknown.gemini.view.guidance).toMatch(/cannot tell whether you are signed in/)
  })
})
