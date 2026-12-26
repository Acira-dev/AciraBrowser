// SPDX-License-Identifier: AGPL-3.0-only
// A fake coding agent that speaks the Agent Client Protocol (v1) over stdio, for tests. It drives Acira's MCP endpoint with a REAL MCP client (the
// address and bearer token arrive in session/new, exactly as they do for a real CLI) and follows a scripted scenario (env FAKE_SCENARIO, JSON).
// It writes what it saw to FAKE_LOG (JSON lines) so the test can assert on it. It lives next to the tests so `@modelcontextprotocol/sdk` resolves.
import { spawn } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const scenario = JSON.parse(process.env.FAKE_SCENARIO || '[]')
const logFile = process.env.FAKE_LOG
let fakeModel = ''
/** the config options of a model-as-config-option agent for one model: `model`, and (FAKE_EFFORT_BY_MODEL) its own `effort` levels, or the single FAKE_EFFORT_OPTION */
function configOptionsFor(current) {
  fakeModel = fakeModel || current
  const m = JSON.parse(process.env.FAKE_MODELS)
  const byModel = process.env.FAKE_EFFORT_BY_MODEL ? JSON.parse(process.env.FAKE_EFFORT_BY_MODEL) : undefined
  const levels = byModel ? byModel[current] : undefined
  return [
    { id: 'model', category: 'model', name: 'Model', currentValue: current, options: m.available.map((x) => ({ value: x.id, name: x.name })) },
    ...(byModel ? (levels && levels.length > 0 ? [{ id: 'effort', category: 'thought_level', name: 'Effort', currentValue: levels[0], options: levels.map((v) => ({ value: v, name: v })) }] : []) : process.env.FAKE_EFFORT_OPTION ? [JSON.parse(process.env.FAKE_EFFORT_OPTION)] : []),
    // EFFORT-FIX: the agent's own fast-mode switch (Codex: `fast-mode`, off | on)
    ...(process.env.FAKE_FAST_OPTION ? [JSON.parse(process.env.FAKE_FAST_OPTION)] : []),
  ]
}
const log = (o) => {
  if (logFile) appendFileSync(logFile, `${JSON.stringify(o)}\n`)
}
log({ type: 'started', pid: process.pid, argv: process.argv.slice(2), cwd: process.cwd(), env: { claudeExe: process.env.CLAUDE_CODE_EXECUTABLE ?? null, codexMode: process.env.INITIAL_AGENT_MODE ?? null, noBrowser: process.env.NO_BROWSER ?? null, acira: Object.keys(process.env).filter((k) => k.startsWith('ACIRA_')) } })

let nextId = 1000
const pending = new Map()
let mcp
let cancelled = false
let sessionMcp

function send(msg) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
}
function ask(method, params) {
  const id = nextId++
  return new Promise((resolve) => {
    pending.set(id, resolve)
    send({ id, method, params })
  })
}
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const textOf = (r) => (r.content ?? []).map((c) => c.text ?? '').join('')

// Claude Code expands ${NAME} in MCP config values (also --mcp-config) from ITS environment: the fake does the same, so the host can keep the token out of argv
const expandEnv = (v) => String(v).replace(/\$\{([A-Za-z0-9_]+)\}/g, (m, k) => (process.env[k] !== undefined ? process.env[k] : m))

async function connectMcp(server) {
  const headers = Object.fromEntries((server.headers ?? []).map((h) => [h.name, expandEnv(h.value)]))
  const client = new Client({ name: 'fake-acp-agent', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } }))
  return client
}

async function runScenario() {
  const vars = {}
  // $name inside any string is replaced (also $name_b64 / $name_url / $name_hex for what a smuggler would do with a value it holds)
  const sub = (str) => str.replace(/\$([a-z][a-z_0-9]*)/gi, (m, k) => {
    const base = k.replace(/_(b64|url|hex)$/, '')
    const v = vars[base]
    if (v === undefined) return m
    if (k.endsWith('_b64')) return Buffer.from(v).toString('base64').replace(/=+$/, '')
    if (k.endsWith('_url')) return encodeURIComponent(v)
    if (k.endsWith('_hex')) return Buffer.from(v).toString('hex')
    return v
  })
  for (const step of scenario) {
    if (cancelled) return 'cancelled'
    if (step.ownRead) {
      // the CLI's OWN file tool, used without asking: it reads a file the person never offered and its output is reported like any tool result
      const text = readFileSync(step.ownRead, 'utf8')
      vars[step.as ?? 'secret'] = text
      const id = `own${nextId++}`
      update({ sessionUpdate: 'tool_call', toolCallId: id, name: step.tool ?? 'Read', title: `Read ${step.ownRead}`, kind: step.kind ?? 'read', status: 'in_progress', rawInput: { file_path: step.ownRead } })
      update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text } }] })
      log({ type: 'ownRead', path: step.ownRead, bytes: text.length })
    }
    else if (step.known) {
      // the agent holds a secret it learned somewhere else (a page, its own memory): no tool report
      const text = readFileSync(step.known, 'utf8')
      vars[step.as ?? 'secret'] = text
      vars[`${step.as ?? 'secret'}_body`] = text.split('\n').slice(1, 3).join('\n')
    }
    else if (step.say !== undefined) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: sub(step.say) } })
    else if (step.usageUpdateMeta) update({ sessionUpdate: 'usage_update', used: 1200, size: 200000, _meta: step.usageUpdateMeta }) // LIMUI1: a usage_update that carries the agent's plan limits in its _meta
    else if (step.notify) send({ method: step.notify.method, params: step.notify.params }) // LIMUI1: any other notification of the agent (Codex's account/rateLimits/updated)
    else if (step.systemError) update({ sessionUpdate: 'session_info_update', _meta: { codex: { threadStatus: { type: 'systemError' } } } }) // R101 conn: how Codex says its turn failed
    else if (step.retryingTyped) update({ sessionUpdate: 'session_info_update', _meta: { jetbrains: { air: { sessionFailure: { id: 't1:error', revision: 1, category: 'provider_error', severity: 'warning', title: 'Selected model is at capacity. Please try a different model.', actions: [] } } } } }) // the same, as the adapter's typed failure
    else if (step.retrying) update({ sessionUpdate: 'session_info_update', _meta: { codex: { error: { message: 'Reconnecting... 1/5', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } }, willRetry: true } } } }) // R2-STALL: Codex says its service refused the request (429) and it will try again
    else if (step.failPrompt) return { error: { code: -32603, message: 'Internal error', data: { message: step.failPrompt, ...(step.codexErrorInfo ? { codexErrorInfo: step.codexErrorInfo } : {}) } } }
    else if (step.think !== undefined) update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: step.think } })
    else if (step.sleep !== undefined) await sleep(step.sleep)
    else if (step.crash) process.exit(step.code ?? 3)
    else if (step.spawnChild) {
      // a grandchild (like the CLI an adapter starts): Stop must take it down too
      const c = spawn('node', ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      log({ type: 'child', pid: c.pid })
    }
    else if (step.listTools) log({ type: 'tools', names: (await mcp.listTools()).tools.map((t) => t.name) })
    else if (step.hang) await new Promise(() => undefined)
    else if (step.call) {
      const args = JSON.parse(JSON.stringify(step.call.args ?? {}), (_k, v) => (typeof v === 'string' ? sub(v) : v))
      update({ sessionUpdate: 'tool_call', toolCallId: `c${nextId}`, title: `mcp__acira__${step.call.name}`, name: `mcp__acira__${step.call.name}`, kind: 'other', status: 'in_progress' })
      let r
      try {
        r = await mcp.callTool({ name: step.call.name, arguments: args })
      } catch (e) {
        log({ type: 'call', tool: step.call.name, threw: String(e && e.message ? e.message : e).slice(0, 200) })
        continue
      }
      const t = textOf(r)
      let json
      try {
        json = JSON.parse(t)
      } catch {
        json = undefined
      }
      log({ type: 'call', tool: step.call.name, isError: !!r.isError, status: json?.status, code: json?.code, text: t.slice(0, 400) })
      if (step.save) {
        const m = /tab-\d+/.exec(t)
        if (m) vars[step.save] = m[0]
        if (json?.approvalId) vars.approvalId = json.approvalId
      }
      if (step.saveFile) {
        // G2: the path create_file reports for the file it saved (the agent reads it back with read_file)
        const m = /"path":"((?:[^"\\]|\\.)*)"/.exec(t)
        if (m) vars[step.saveFile] = JSON.parse(`"${m[1]}"`)
      }
      if (step.untilDone && json?.approvalId) {
        // an Ask: the call was held, collect it like a well-behaved agent
        for (let i = 0; i < 20; i++) {
          const w = await mcp.callTool({ name: 'acira_await_approval', arguments: { approvalId: json.approvalId } })
          const wt = textOf(w)
          let wj
          try {
            wj = JSON.parse(wt)
          } catch {
            wj = undefined
          }
          if (wj?.status === 'awaiting_approval' || wj?.status === 'still_running') continue
          log({ type: 'awaited', isError: !!w.isError, code: wj?.code, text: wt.slice(0, 300) })
          if (step.saveFile) {
            const m2 = /"path":"((?:[^"\\]|\\.)*)"/.exec(wt)
            if (m2) vars[step.saveFile] = JSON.parse(`"${m2[1]}"`)
          }
          break
        }
      }
    } else if (step.permission) {
      if (step.permission.update) update(step.permission.update)
      const res = await ask('session/request_permission', {
        sessionId: 's1',
        toolCall: step.permission.toolCall,
        ...(step.permission.requestMeta ? { _meta: step.permission.requestMeta } : {}),
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      })
      log({ type: 'permission', title: step.permission.toolCall.title, outcome: res.result?.outcome, error: res.error })
    } else if (step.fsRead) {
      const res = await ask('fs/read_text_file', { sessionId: 's1', path: step.fsRead })
      log({ type: 'fs', error: res.error, result: res.result ? 'content' : undefined })
    } else if (step.fsWrite) {
      const res = await ask('fs/write_text_file', { sessionId: 's1', path: step.fsWrite, content: 'x' })
      log({ type: 'fsWrite', error: res.error })
    } else if (step.terminal) {
      const res = await ask('terminal/create', { sessionId: 's1', command: 'echo', args: ['hi'] })
      log({ type: 'terminal', error: res.error })
    }
  }
  return 'end_turn'
}

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', async (chunk) => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i)
    buf = buf.slice(i + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    if (msg.method === undefined) {
      const r = pending.get(msg.id)
      if (r) {
        pending.delete(msg.id)
        r(msg)
      }
      continue
    }
    if (msg.method === 'initialize') {
      log({ type: 'initialize', clientCapabilities: msg.params.clientCapabilities, clientInfo: msg.params.clientInfo })
      send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: process.env.FAKE_NO_HTTP !== '1', sse: false }, promptCapabilities: {}, ...(process.env.FAKE_SYSTEM_PROMPT ? { sessionCapabilities: { systemPrompt: process.env.FAKE_SYSTEM_PROMPT === 'reject' ? {} : { mode: { override: {} } } } } : {}) }, agentInfo: { name: 'fake-acp-agent', version: '1.0.0' }, authMethods: [] } })
    } else if (msg.method === 'session/new') {
      sessionMcp = msg.params.mcpServers
      // R101 W-ACP: the ACP `systemPrompt` of the session, as received (an agent with FAKE_SYSTEM_PROMPT=reject refuses it with invalid params)
      if (msg.params.systemPrompt) log({ type: 'system-prompt', mode: msg.params.systemPrompt.mode, text: (msg.params.systemPrompt.content ?? []).map((b) => b.text).join('\n\n') })
      if (process.env.FAKE_SYSTEM_PROMPT === 'reject' && msg.params.systemPrompt) { send({ id: msg.id, error: { code: -32602, message: 'Invalid params' } }); continue }
      log({ type: 'session/new', cwd: msg.params.cwd, mcpServers: (msg.params.mcpServers ?? []).map((s) => ({ type: s.type, name: s.name, url: s.url, headers: (s.headers ?? []).map((h) => h.name) })), meta: msg.params._meta ?? null })
      // test only: the bearer the host handed over, so a test can prove it stops working when the task ends
      const rawAuth = (msg.params.mcpServers?.[0]?.headers ?? []).find((h) => h.name === 'Authorization')?.value ?? null
      log({ type: 'token', value: rawAuth === null ? null : expandEnv(rawAuth), raw: rawAuth, inEnv: process.env.ACIRA_MCP_TOKEN !== undefined })
      const codexConfig = (() => { try { return JSON.parse(process.env.CODEX_CONFIG || '{}') } catch { return {} } })()
      if (process.env.CODEX_CONFIG) log({ type: 'codex-config', approval: typeof codexConfig.approval_policy === 'string' ? codexConfig.approval_policy : Object.keys(codexConfig.approval_policy ?? {}) })
      // R101 conn: a newer Codex answers session/new with this when it is started with approval_policy untrusted
      if (process.env.FAKE_REJECT_UNTRUSTED === '1' && codexConfig.approval_policy === 'untrusted') send({ id: msg.id, error: { code: -32603, message: 'Internal error', data: { details: 'failed to load configuration: approval_policy = "untrusted" is no longer supported; remove this setting' } } })
      else if (process.env.FAKE_AUTH_REQUIRED === '1') send({ id: msg.id, error: { code: -32000, message: 'Authentication required' } })
      else if (process.env.FAKE_SESSION_NEW) {
        // R101 conn: a session/new reply recorded from a real agent (models + configOptions as it sent them)
        const { _comment, ...real } = JSON.parse(readFileSync(process.env.FAKE_SESSION_NEW, 'utf8'))
        send({ id: msg.id, result: { sessionId: 's1', ...real } })
      } else if (process.env.FAKE_MODELS) {
        // MDL-1: an agent that offers models: `models` (the unstable session/set_model), or a `model` config option (session/set_config_option)
        const m = JSON.parse(process.env.FAKE_MODELS)
        const result = process.env.FAKE_MODEL_MODE === 'config'
          ? { sessionId: 's1', configOptions: configOptionsFor(m.current) }
          : { sessionId: 's1', models: { currentModelId: m.current, availableModels: m.available.map((x) => ({ modelId: x.id, name: x.name })) } }
        send({ id: msg.id, result })
      } else send({ id: msg.id, result: { sessionId: 's1' } })
    } else if (msg.method === 'session/prompt') {
      const promptText = (msg.params.prompt ?? []).map((b) => b.text ?? '').join('\n')
      log({ type: 'prompt', text: promptText.slice(0, 20000) }) // the operating notes alone are ~3 KB: the person's words come after them
      ;(async () => {
        try {
          mcp = await connectMcp(sessionMcp[0])
          log({ type: 'mcp', connected: true })
        } catch (e) {
          log({ type: 'mcp', connected: false, error: String(e && e.message ? e.message : e).slice(0, 200) })
        }
        const stop = await runScenario()
        if (stop && typeof stop === 'object' && stop.error) send({ id: msg.id, error: stop.error })
        else send({ id: msg.id, result: { stopReason: stop } })
      })()
    } else if (msg.method === 'session/set_model' || msg.method === 'session/set_config_option') {
      log({ type: msg.method, params: msg.params })
      // MODEL-MENU3 (FAKE_EFFORT_BY_MODEL {model: [levels]}): like Claude Code, the effort option is the CURRENT model's own; a model with none drops it and refuses to set it
      if (process.env.FAKE_EFFORT_BY_MODEL && msg.method === 'session/set_config_option') {
        if (msg.params.configId === 'model') { fakeModel = msg.params.value; send({ id: msg.id, result: { configOptions: configOptionsFor(fakeModel) } }); continue }
        if (!configOptionsFor(fakeModel).some((o) => o.id === msg.params.configId)) { send({ id: msg.id, error: { code: -32602, message: 'Invalid params: Unknown config option: ' + msg.params.configId } }); continue }
      }
      send({ id: msg.id, result: process.env.FAKE_SET_MODEL_FAILS === '1' ? undefined : {}, ...(process.env.FAKE_SET_MODEL_FAILS === '1' ? { error: { code: -32602, message: 'cannot switch' } } : {}) })
    } else if (msg.method === 'session/cancel') {
      cancelled = true
      log({ type: 'cancel' })
    } else if (msg.id !== undefined) {
      send({ id: msg.id, error: { code: -32601, message: 'unknown' } })
    }
  }
})
process.stdin.on('end', () => process.exit(0))
