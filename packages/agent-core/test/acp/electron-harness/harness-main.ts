// @ts-nocheck: runs inside Electron (types are not part of this package)
// SPDX-License-Identifier: AGPL-3.0-only
// The main process of a throwaway Electron app that simulates the INSTALLED layout (see run.mjs): fuses burned as in the installer (RunAsNode OFF),
// the app loaded from app.asar only, the adapters shipped in resources/acp-adapters. It exercises the real code of src/acp (utility-process spawner,
// bundled adapters, the Agent SDK download) and writes what happened to ACIRA_HARNESS_OUT. It sends NO task and makes NO model request.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { installClaudeSdk, materializeBundled, readManifest } from '../../../src/acp/bootstrap'
import { AcpClient, type AcpMcpServerHttp } from '../../../src/acp/client'
import { adapterContextOf, detectAgents } from '../../../src/acp/detect'
import { childEnvironment, findOnPath, resolveAdapterLaunch } from '../../../src/acp/launch'
import { defaultSpawner, electronMain, killPidTree } from '../../../src/acp/proc'
import { locateBundledAdapters } from '../../../src/acp/service'
import { ACP_AGENTS, type AcpAgentId } from '../../../src/acp/types'

const OUT = process.env.ACIRA_HARNESS_OUT ?? ''
const DATA = process.env.ACIRA_HARNESS_DATA ?? ''
const FAKE = process.env.ACIRA_HARNESS_FAKE ?? ''
const LOG = process.env.ACIRA_HARNESS_FAKE_LOG ?? ''

const result: { versions: Record<string, unknown>; resourcesPath: string; steps: Array<Record<string, unknown>> } = { versions: { electron: process.versions.electron, node: process.versions.node }, resourcesPath: process.resourcesPath, steps: [] }
const flush = (): void => {
  try {
    writeFileSync(OUT, JSON.stringify(result, null, 2))
  } catch {
    /* nothing to do */
  }
}
let lastClient: AcpClient | undefined
async function step(name: string, fn: () => Promise<Record<string, unknown>>): Promise<void> {
  const t0 = Date.now()
  try {
    result.steps.push({ name, ok: true, ...(await fn()), ms: Date.now() - t0 })
  } catch (e) {
    result.steps.push({ name, ok: false, error: String((e as { message?: string })?.message ?? e).slice(0, 400), stderr: lastClient?.stderr.slice(-1500), ms: Date.now() - t0 })
  }
  flush()
}

const dummyMcp: AcpMcpServerHttp = { type: 'http', name: 'acira', url: 'http://127.0.0.1:9/mcp', headers: [{ name: 'Authorization', value: 'Bearer harness-not-a-real-token' }] }

function makeClient(o: { command: string; args: string[]; nodeScript?: string; env?: Record<string, string>; cwd: string }, sink: { updates: string[]; denied: string[]; permissions: string[] }): AcpClient {
  const client = new AcpClient({
    command: o.command,
    args: o.args,
    ...(o.nodeScript ? { nodeScript: o.nodeScript } : {}),
    env: childEnvironment(process.env, o.env ?? {}),
    cwd: o.cwd,
    spawner: defaultSpawner(join(DATA, 'acp-adapters')),
    clientInfo: { name: 'acira', title: 'Acira', version: 'harness' },
    handlers: {
      onUpdate: (_s, u) => {
        if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') sink.updates.push(String(u.content.text))
      },
      onPermission: (r) => {
        sink.permissions.push(String(r.toolCall.name ?? r.toolCall.title ?? '?'))
        return undefined
      },
      onDenied: (k, m) => void sink.denied.push(`${k}:${m}`),
      onExit: () => undefined,
    },
  })
  lastClient = client
  return client
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function main(): Promise<void> {
  mkdirSync(DATA, { recursive: true })
  const bundledDir = locateBundledAdapters({ resourcesPath: process.resourcesPath })
  result.versions.bundledDir = bundledDir ?? null
  result.versions.utilityProcessAvailable = !!electronMain()
  flush()

  await step('fuse: RunAsNode is OFF (Electron cannot be used as Node)', async () => {
    const child = spawn(process.execPath, ['-e', 'process.stdout.write("RUNS_AS_NODE")'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (d) => (out += String(d)))
    await Promise.race([new Promise((r) => child.once('close', r)), sleep(6_000)])
    killPidTree(child.pid)
    return { runsAsNode: out.includes('RUNS_AS_NODE') }
  })

  await step('utility process: a fake ACP agent (Node script) completes a full turn over the wrapper', async () => {
    const sink = { updates: [] as string[], denied: [] as string[], permissions: [] as string[] }
    const cwd = join(DATA, 'cwd1')
    mkdirSync(cwd, { recursive: true })
    const c = makeClient({ command: process.execPath, args: [FAKE], nodeScript: FAKE, env: { FAKE_SCENARIO: JSON.stringify([{ say: 'hello from the utility process' }, { fsRead: '/x' }]), FAKE_LOG: LOG }, cwd }, sink)
    try {
      c.start()
      const init = await c.initialize(30_000)
      const { sessionId } = await c.newSession({ cwd, mcpServers: [dummyMcp] }, 30_000)
      const r = await c.prompt(sessionId, 'hi')
      return { agent: init.agentInfo?.name, stopReason: r.stopReason, text: sink.updates.join(''), denied: sink.denied }
    } finally {
      c.kill()
    }
  })

  await step('utility process: Stop kills the process AND the process it started', async () => {
    const sink = { updates: [] as string[], denied: [] as string[], permissions: [] as string[] }
    const cwd = join(DATA, 'cwd2')
    mkdirSync(cwd, { recursive: true })
    const c = makeClient({ command: process.execPath, args: [FAKE], nodeScript: FAKE, env: { FAKE_SCENARIO: JSON.stringify([{ spawnChild: true }, { hang: true }]), FAKE_LOG: `${LOG}.kill` }, cwd }, sink)
    c.start()
    await c.initialize(30_000)
    const { sessionId } = await c.newSession({ cwd, mcpServers: [dummyMcp] }, 30_000)
    void c.prompt(sessionId, 'hi').catch(() => undefined)
    let childPid = 0
    for (let i = 0; i < 100 && !childPid; i++) {
      await sleep(100)
      try {
        const lines = (await import('node:fs')).readFileSync(`${LOG}.kill`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
        childPid = lines.find((l: { type: string }) => l.type === 'child')?.pid ?? 0
      } catch {
        /* not yet */
      }
    }
    const pid = c.pid
    const before = { agent: pid ? alive(pid) : false, grandchild: childPid ? alive(childPid) : false }
    const t0 = Date.now()
    c.kill()
    let after = { agent: true, grandchild: true }
    for (let i = 0; i < 60; i++) {
      after = { agent: pid ? alive(pid) : false, grandchild: childPid ? alive(childPid) : false }
      if (!after.agent && !after.grandchild) break
      await sleep(50)
    }
    return { before, after, killedInMs: Date.now() - t0 }
  })

  const cli = (id: AcpAgentId): string | undefined => findOnPath(ACP_AGENTS[id].cli)

  const REAL = process.env.ACIRA_HARNESS_REAL === '1' // the real adapters start the person's own CLIs: opt-in only (never without the founder's OK)
  if (REAL) await step('bundled Codex adapter (from resources/acp-adapters): initialize + session/new, no task', async () => {
    if (!bundledDir) throw new Error('no resources/acp-adapters in this layout')
    const codex = cli('codex')
    if (!codex) return { skipped: 'codex is not installed on this computer' }
    const det = (await detectAgents({ adaptersDir: join(DATA, 'acp-adapters'), bundledDir }))['codex']
    const launch = resolveAdapterLaunch(ACP_AGENTS.codex, adapterContextOf(det, join(DATA, 'acp-adapters'), undefined, bundledDir))
    if (!launch?.nodeScript) throw new Error(`no launch: status=${det.view.status}`)
    const sink = { updates: [] as string[], denied: [] as string[], permissions: [] as string[] }
    const cwd = join(DATA, 'cwd3')
    mkdirSync(cwd, { recursive: true })
    const c = makeClient({ command: launch.command, args: launch.args, nodeScript: launch.nodeScript, env: launch.env, cwd }, sink)
    try {
      c.start()
      const init = await c.initialize(90_000)
      const { sessionId } = await c.newSession({ cwd, mcpServers: [dummyMcp] }, 90_000)
      return { source: launch.source, entryInResources: launch.nodeScript.startsWith(String(bundledDir)), agent: `${init.agentInfo?.name} ${init.agentInfo?.version}`, mcpHttp: init.agentCapabilities?.mcpCapabilities?.http, sessionOpened: !!sessionId, status: det.view.status }
    } finally {
      c.kill()
    }
  })

  if (REAL) await step('Claude Code: Agent SDK downloaded from the npm registry (verified), then the adapter runs: initialize + session/new, no task', async () => {
    if (!bundledDir) throw new Error('no resources/acp-adapters in this layout')
    const claude = cli('claude')
    if (!claude) return { skipped: 'claude is not installed on this computer' }
    const adaptersDir = join(DATA, 'acp-adapters')
    const manifest = readManifest(bundledDir)
    if (!manifest) throw new Error('no manifest')
    const before = (await detectAgents({ adaptersDir, bundledDir }))['claude'].view.status
    await materializeBundled(bundledDir, adaptersDir)
    const t0 = Date.now()
    await installClaudeSdk(manifest, adaptersDir, (url, init) => fetch(url, init as RequestInit) as never)
    const dlMs = Date.now() - t0
    const det = (await detectAgents({ adaptersDir, bundledDir }))['claude']
    const launch = resolveAdapterLaunch(ACP_AGENTS.claude, adapterContextOf(det, adaptersDir, undefined, bundledDir))
    if (!launch?.nodeScript) throw new Error(`no launch: status=${det.view.status}`)
    const sink = { updates: [] as string[], denied: [] as string[], permissions: [] as string[] }
    const cwd = join(DATA, 'cwd4')
    mkdirSync(cwd, { recursive: true })
    const c = makeClient({ command: launch.command, args: launch.args, nodeScript: launch.nodeScript, env: launch.env, cwd }, sink)
    try {
      c.start()
      const init = await c.initialize(90_000)
      const { sessionId } = await c.newSession({ cwd, mcpServers: [dummyMcp], _meta: { claudeCode: { options: { tools: [], settingSources: [], strictMcpConfig: true, allowDangerouslySkipPermissions: false } } } }, 90_000)
      return { statusBefore: before, statusAfter: det.view.status, sdkDownloadMs: dlMs, sdkOnDisk: existsSync(join(adaptersDir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json')), agent: `${init.agentInfo?.name} ${init.agentInfo?.version}`, mcpHttp: init.agentCapabilities?.mcpCapabilities?.http, sessionOpened: !!sessionId, cliExecutable: launch.env.CLAUDE_CODE_EXECUTABLE ? 'the personal installation' : 'none' }
    } finally {
      c.kill()
    }
  })
}

app.whenReady().then(async () => {
  try {
    await main()
  } catch (e) {
    result.steps.push({ name: 'harness', ok: false, error: String((e as { message?: string })?.message ?? e) })
  }
  flush()
  app.exit(0)
})
