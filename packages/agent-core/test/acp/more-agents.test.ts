// SPDX-License-Identifier: AGPL-3.0-only
// R101 BE-2: opencode and Hermes beside Claude Code, Codex and Gemini (BrowserOS's popular ACP agents). Both speak ACP through a plain `acp`
// subcommand, so they need no adapter: detection, the launch command, the "limited isolation, ask first" posture and the provider id.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectAgents } from '../../src/acp/detect'
import { resolveAdapterLaunch } from '../../src/acp/launch'
import { ACP_AGENT_IDS, ACP_AGENTS, acpProviderId, isolationFor, parseAcpProviderId } from '../../src/acp/types'

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'acp-more-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const ran: string[] = []
const run = (over: Record<string, string>) => async (file: string, args: string[]) => {
  const key = `${file.split(/[\\/]/).pop()} ${args.join(' ')}`
  ran.push(key)
  for (const [k, v] of Object.entries(over)) if (key.includes(k)) return { code: 0, stdout: v, stderr: '', timedOut: false }
  return { code: 1, stdout: '', stderr: '', timedOut: false }
}

describe('opencode and Hermes', () => {
  it('are agents Acira can host, addressed as acp:<id>', () => {
    expect(ACP_AGENT_IDS).toEqual(['claude', 'codex', 'gemini', 'opencode', 'hermes'])
    for (const id of ['opencode', 'hermes'] as const) {
      expect(parseAcpProviderId(acpProviderId(id))).toBe(id)
      expect(ACP_AGENTS[id].cli).toBe(id)
      expect(ACP_AGENTS[id].adapter).toEqual({ kind: 'native', args: ['acp'] })
    }
    expect(parseAcpProviderId('acp:cursor-agent')).toBeUndefined()
  })

  it('start with `acp` and nothing else (no Gemini flags), from the CLI Acira found', () => {
    for (const id of ['opencode', 'hermes'] as const) {
      expect(resolveAdapterLaunch(ACP_AGENTS[id], { adaptersDir: tmp(), cliPath: `/usr/bin/${id}` })).toEqual({ command: `/usr/bin/${id}`, args: ['acp'], env: {}, source: 'native' })
      expect(resolveAdapterLaunch(ACP_AGENTS[id], { adaptersDir: tmp() })).toBeUndefined() // not installed: nothing to start
    }
    // Gemini keeps its own flag handling
    expect(resolveAdapterLaunch(ACP_AGENTS.gemini, { adaptersDir: tmp(), cliPath: '/usr/bin/gemini', geminiFlag: '--acp', geminiAllowMcp: true })!.args).toEqual(['--acp', '--allowed-mcp-server-names', 'acira'])
  })

  it('are detected from PATH with their own version; ready without a set-up step; isolation is limited until the person says OK', async () => {
    const bin = tmp()
    for (const f of ['opencode', 'hermes']) writeFileSync(join(bin, f), '')
    const d = await detectAgents({ adaptersDir: tmp(), env: { PATH: bin }, platform: 'linux', run: run({ 'opencode --version': '1.4.2', 'hermes --version': 'hermes-agent 0.21.3' }) as never })
    expect(d.opencode.view).toMatchObject({ installed: true, version: '1.4.2', adapter: 'not_needed', status: 'ready', isolation: 'limited', login: 'unknown' })
    expect(d.hermes.view).toMatchObject({ installed: true, version: '0.21.3', adapter: 'not_needed', status: 'ready', isolation: 'limited' })
    expect(d.opencode.view.isolationNote).toMatch(/Limited isolation/)
    expect(d.opencode.view.guidance).toMatch(/cannot tell whether you are signed in/)
    // nothing was started in ACP mode just to look at it
    expect(ran.some((c) => /\bacp\b/.test(c))).toBe(false)
    expect(isolationFor(ACP_AGENTS.opencode, '1.4.2').level).toBe('limited')
  })

  it('say they are not installed, and how to get them, when they are missing', async () => {
    const d = await detectAgents({ adaptersDir: tmp(), env: { PATH: tmp() }, platform: 'linux', run: run({}) as never })
    expect(d.opencode.view).toMatchObject({ status: 'not_installed', installed: false })
    expect(d.hermes.view.guidance).toMatch(/not installed/)
    expect(d.hermes.view.installUrl).toMatch(/^https:\/\//)
  })
})

describe('Gemini sign-in', () => {
  it('counts the cached Google login file its docs name, by its existence only', async () => {
    const bin = tmp()
    const home = tmp()
    writeFileSync(join(bin, 'gemini'), '')
    const r = run({ 'gemini --version': '0.38.1', 'gemini --help': '--acp --allowed-mcp-server-names' })
    const without = await detectAgents({ adaptersDir: tmp(), env: { PATH: bin, HOME: home }, platform: 'linux', run: r as never })
    expect(without.gemini.view.login).toBe('unknown')
    mkdirSync(join(home, '.gemini'), { recursive: true })
    writeFileSync(join(home, '.gemini', 'oauth_creds.json'), '{"refresh_token":"UNREAD-TOKEN-CONTENT-7731"}')
    const withFile = await detectAgents({ adaptersDir: tmp(), env: { PATH: bin, HOME: home }, platform: 'linux', run: r as never })
    expect(withFile.gemini.view).toMatchObject({ login: 'signed_in', status: 'ready' })
    expect(JSON.stringify(withFile.gemini.view)).not.toContain('UNREAD-TOKEN-CONTENT-7731')
  })
})
