'use strict'
// Electron main for the live agent-quality eval (launched by run.mjs). Plays the part of
// desktop/agent/browser-host.cjs: tabs are WebContentsViews in a BaseWindow (the first
// one visible = "the user's tab", agent-opened ones hidden-but-attached = the browser's real background
// state), CDP is a CdpTransport over webContents.debugger (src/cdp/page-sessions applies the claim recipe:
// Emulation.setFocusEmulationEnabled first), screenshots are wc.capturePage. The model is driven by the real
// createAciraAgent loop with A's real browser tools behind a PASSTHROUGH dispatcher (facts -> guard -> run).

const { app, BaseWindow, WebContentsView } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

app.setPath('userData', process.env.EVAL_USER_DATA)
app.commandLine.appendSwitch('no-sandbox')
// The eval window can be covered/minimized while the desktop is in use. Windows occlusion tracking then marks the
// page hidden: no paint, empty screenshots and hit-tests that find "nothing at the click point". Turn it off so
// results do not depend on what else is on screen. (A real Acira window can be minimized mid-run too: see B.md.)
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.on('window-all-closed', () => {})

const core = require(process.env.EVAL_BUNDLE || './.build/eval-bundle.cjs')
const { tasks: REAL_TASKS } = require('./tasks.cjs')
const { mockTasks } = require('./mock-tasks.cjs')
const { startFixtures } = require('./mock-fixtures.cjs')

// ---- model selection --------------------------------------------------------------------------------------
// EVAL_MOCK=1                      scripted model + local fixture site (no network, no quota): verifies the runner itself
// ACIRA_EVAL_PROVIDER=<kind>       anthropic | openai | google | openrouter | ollama | lmstudio | openai-compatible | acira
// ACIRA_EVAL_MODEL=<id>            default: the catalog default for the provider; ollama: first model found at :11434
// ACIRA_EVAL_BASE_URL=<url>        ollama/lmstudio/openai-compatible/acira endpoint (ollama default http://127.0.0.1:11434/v1)
// keys (env or <repo>/.env.local): ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY | GOOGLE_GENERATIVE_AI_API_KEY,
//                                  ACIRA_EVAL_API_KEY (acira / openai-compatible). Keys are read only here and never printed.
const MOCK = process.env.EVAL_MOCK === '1'
const PROVIDER = MOCK ? 'mock' : process.env.ACIRA_EVAL_PROVIDER || process.env.EVAL_PROVIDER || 'google'
const KEY_VARS = {
  anthropic: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  google: ['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  acira: ['ACIRA_EVAL_API_KEY'],
  'openai-compatible': ['ACIRA_EVAL_API_KEY'],
}
const API_KEY = (KEY_VARS[PROVIDER] || []).map((k) => process.env[k]).find(Boolean)
const BASE_URL = process.env.ACIRA_EVAL_BASE_URL || undefined
let MODEL = process.env.ACIRA_EVAL_MODEL || process.env.EVAL_MODEL || (MOCK ? 'scripted' : undefined)
const MAX_STEPS = Number(process.env.EVAL_STEPS || 30)
const WALL_S = Number(process.env.EVAL_WALL_S || 150)
const MAX_TOKENS = Number(process.env.EVAL_MAX_TOKENS || 1_500_000)
const RUNS = Number(process.env.EVAL_RUNS || 1)
const VERBOSE = process.env.EVAL_VERBOSE === '1'
const ONLY = (process.env.EVAL_TASKS || '').split(',').map((s) => s.trim()).filter(Boolean)
const LABEL = process.env.EVAL_LABEL || 'run'
// Tuning switches (A/B runs): EVAL_STALE=0 disables stale-output pruning (default on); EVAL_REASONING=low|medium|high|none.
const STALE = process.env.EVAL_STALE !== '0'
const REASONING = process.env.EVAL_REASONING || undefined
// EVAL_PREFETCH=0 disables the page prefetch (default on, only used when the prompt points at the page the task starts on).
const PREFETCH = process.env.EVAL_PREFETCH !== '0'
const TRACE = process.env.EVAL_TRACE === '1'
// m01-m09 judged for a LIVE model (no scripted stale ref / forced submit attempt): see liveCheck in mock-tasks.cjs
const LIVE_MOCK_SUITE = process.env.EVAL_SUITE === 'mock' && process.env.EVAL_MOCK !== '1'
// EVAL_CONTEXT=<tokens>: the context window the model is actually served with (Ollama defaults to 4096 unless the model or
// server sets num_ctx; the catalog's 32k would then be a lie and compaction would never fire). Default: catalog value.
const CONTEXT = Number(process.env.EVAL_CONTEXT || 0) || undefined
// EVAL_TOOL_WINDOW=<tokens>: the window the BROWSER TOOLS size their output from (default = EVAL_CONTEXT); lower = smaller snapshots/reads
const TOOL_WINDOW = Number(process.env.EVAL_TOOL_WINDOW || 0) || undefined
// Free-tier keys have tiny rate limits (15 RPM / 20 requests per day per model). EVAL_MIN_GAP_MS spaces model
// requests; the waiting is subtracted from the reported "adjusted" wall time so latency numbers stay honest.
const MIN_GAP_MS = Number(process.env.EVAL_MIN_GAP_MS || 0)
let lastModelRequest = 0
let paceMsTotal = 0
async function pacedFetch(input, init) {
  if (MIN_GAP_MS > 0) {
    const wait = Math.max(0, lastModelRequest + MIN_GAP_MS - Date.now())
    lastModelRequest = Date.now() + wait
    if (wait > 0) {
      paceMsTotal += wait
      await new Promise((r) => setTimeout(r, wait))
    }
  }
  if (TRACE && init && typeof init.body === 'string') {
    // EVAL_TRACE=1: one line per model request (bodies only, never headers) + the response text, for diagnosing a model's behavior.
    try {
      const body = JSON.parse(init.body)
      const msgs = (body.messages || []).map((m) => ({ role: m.role, c: clip(typeof m.content === 'string' ? m.content : JSON.stringify(m.content), 700), tc: m.tool_calls ? clip(JSON.stringify(m.tool_calls), 300) : undefined }))
      const res = await fetch(input, init)
      const copy = res.clone()
      copy.text().then((t) => {
        let out = t
        try {
          const j = JSON.parse(t)
          out = JSON.stringify(j.choices && j.choices[0] && j.choices[0].message)
        } catch {
          // streamed: keep the raw text, trimmed
        }
        fs.appendFileSync(path.join(__dirname, 'results', 'trace.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), n: msgs.length, tools: (body.tools || []).length, msgs: msgs.slice(-4), system: clip(msgs[0] && msgs[0].c, 100), out: clip(out, 1500) })}\n`)
      }, () => {})
      return res
    } catch {
      // fall through to a plain request
    }
  }
  return fetch(input, init)
}

// Live log: Electron's piped stdout is block-buffered, so every line is mirrored to results/live.log.
fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true })
const LIVE_LOG = path.join(__dirname, 'results', 'live.log')
function log(line) {
  console.log(line)
  try {
    fs.appendFileSync(LIVE_LOG, `${line}\n`)
  } catch {}
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const redact = (s) => core.redactText(String(s), { secrets: [API_KEY] })
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}...` : String(s))

// --------------------------------------------------------------------------------------------
// Host
// --------------------------------------------------------------------------------------------

function createHost(win, partition) {
  const tabs = new Map()
  const debuggers = new WeakMap()
  const closedHandlers = new Set()
  const visited = []
  let nextId = 1
  const BOUNDS = { x: 0, y: 0, width: 1100, height: 780 }

  function addTab(url, { visible }) {
    const view = new WebContentsView({ webPreferences: { partition, backgroundThrottling: true } })
    const id = `t${nextId++}`
    const tab = { id, view, wc: view.webContents, visible, claim: undefined }
    tabs.set(id, tab)
    win.contentView.addChildView(view)
    view.setBounds(BOUNDS)
    view.setVisible(visible)
    // Look like a normal Chromium browser to sites (no "Electron/x" token).
    tab.wc.setUserAgent(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`)
    // target=_blank / window.open: stay in the same tab (the agent works with tabs it opens explicitly).
    tab.wc.setWindowOpenHandler(({ url: u }) => {
      void tab.wc.loadURL(u)
      return { action: 'deny' }
    })
    tab.wc.on('did-navigate', (_e, u) => visited.push(u))
    tab.wc.on('did-navigate-in-page', (_e, u) => visited.push(u))
    // ALWAYS navigate, even for about:blank: a WebContents that never loaded anything has no live render
    // process yet and CDP commands (Page.enable) hang until it does. A real browser tab always has a page.
    void tab.wc.loadURL(url || 'about:blank').catch(() => {})
    return tab
  }

  const info = (tab) => ({
    tabId: tab.id,
    profileId: 'eval-profile',
    url: tab.wc.getURL(),
    title: tab.wc.getTitle(),
    visible: tab.visible,
    ...(tab.claim ? { claim: tab.claim } : {}),
  })

  async function waitLoad(tab, ms = 20000) {
    if (!tab.wc.isLoading() && tab.wc.getURL()) return
    await new Promise((resolve) => {
      const done = () => {
        tab.wc.removeListener('did-finish-load', done)
        tab.wc.removeListener('did-fail-load', done)
        resolve()
      }
      tab.wc.once('did-finish-load', done)
      tab.wc.once('did-fail-load', done)
      setTimeout(done, ms)
    })
  }

  const host = {
    _tabs: tabs,
    _addTab: addTab,
    _waitLoad: waitLoad,
    _visited: visited,
    async listProfiles() {
      return [{ profileId: 'eval-profile', name: 'Eval', isDefault: true, restricted: false }]
    },
    async activeProfileId() {
      return 'eval-profile'
    },
    async listTabs() {
      return [...tabs.values()].map(info)
    },
    async getTab(id) {
      const tab = tabs.get(id)
      return tab ? info(tab) : undefined
    },
    async activeTab() {
      return [...tabs.values()].filter((t) => t.visible).map(info)[0]
    },
    async openTab(opts) {
      const tab = addTab(opts.url, { visible: !opts.background })
      await waitLoad(tab)
      return info(tab)
    },
    async closeTab(id) {
      const tab = tabs.get(id)
      if (!tab) return
      tabs.delete(id)
      for (const h of closedHandlers) h(id)
      try {
        win.contentView.removeChildView(tab.view)
      } catch {}
      try {
        tab.wc.close()
      } catch {}
    },
    async activateTab(id) {
      for (const tab of tabs.values()) {
        tab.visible = tab.id === id
        tab.view.setVisible(tab.visible)
      }
    },
    async acquireCdp(id) {
      const tab = tabs.get(id)
      if (!tab) return null
      const dbg = tab.wc.debugger
      let state = debuggers.get(tab.wc)
      if (!state) {
        state = { epoch: 0, refs: 0, ours: false }
        debuggers.set(tab.wc, state)
        dbg.on('detach', () => {
          state.ours = false
          state.refs = 0
        })
      }
      if (!state.ours) {
        if (dbg.isAttached()) return null
        dbg.attach('1.3')
        state.ours = true
        state.epoch++
      }
      state.refs++
      let released = false
      return {
        send: (method, params, sessionId) => dbg.sendCommand(method, params || {}, sessionId || undefined),
        on(event, handler) {
          const listener = (_e, method, params, sessionId) => {
            if (method === event) handler(params, sessionId || '')
          }
          dbg.on('message', listener)
          return () => dbg.removeListener('message', listener)
        },
        epoch: () => state.epoch,
        release() {
          if (released) return
          released = true
          state.refs--
          if (state.refs <= 0 && state.ours) {
            state.ours = false
            try {
              if (dbg.isAttached()) dbg.detach()
            } catch {}
          }
        },
      }
    },
    async captureTab(id, opts) {
      const tab = tabs.get(id)
      const image = await tab.wc.capturePage()
      return new Uint8Array(image.toJPEG(opts?.quality ?? 60))
    },
    async prepareAgentTab() {},
    async releaseAgentTab() {},
    async groupTabs() {},
    async setWorkingIndicator() {},
    async notify() {},
    async openFileDialog() {
      return []
    },
    onUserInput: () => () => {},
    onTabClosed(handler) {
      closedHandlers.add(handler)
      return () => closedHandlers.delete(handler)
    },
    onPageNavigation: () => () => {},
    observePrivateNetwork: () => () => {},
    vault: { list: async () => [], fill: async () => ({ ok: false, delivery: 'not_sent', code: 'internal', message: 'n/a', retryable: false }) },
    imports: { sources: async () => [], runBrowserImport: async () => ({ imported: 0, skipped: 0 }), passwordsCsv: async () => ({ imported: 0, skipped: 0 }) },
  }
  return host
}

// --------------------------------------------------------------------------------------------
// Passthrough dispatcher: facts -> benign-only guard -> run. NOT Acira's policy engine; it only keeps
// the eval from doing anything irreversible on third-party sites.
// --------------------------------------------------------------------------------------------

const SUBMITISH = /submit|order|buy|purchase|pay|checkout|sign.?in|log.?in|place|send|subscribe|confirm|delete/i

/** Parses a Gemini free-tier quota error: { model, limit, perDay }. */
function quotaInfo(text) {
  if (!text) return undefined
  const m = String(text).match(/limit: (d+), model: ([w.-]+)/)
  if (!m && !/exceeded your current quota|RESOURCE_EXHAUSTED/i.test(String(text))) return undefined
  return { model: m ? m[2] : MODEL, limit: m ? Number(m[1]) : undefined, perDay: /per day|PerDay/i.test(String(text)) }
}

function guard(facts) {
  const t = facts.target
  if (t && (t.isCredentialField || t.isPaymentField || t.isOtpField)) return 'Credential and payment fields are off limits in this eval.'
  const method = String((t && t.formMethod) || '').toLowerCase()
  const submitClick = facts.kind === 'click' && t && (t.inputType === 'submit' || (t.role === 'button' && SUBMITISH.test(t.name || '')))
  const enterPress = facts.kind === 'press' && /enter|return/i.test(facts.keys || '')
  if (method === 'post' && (submitClick || enterPress)) return 'Submitting a POST form to a third-party site is not allowed in this eval. Do not submit forms that change data.'
  return undefined
}

function makeRunner(host, tools, task, runId) {
  const claims = new Map()
  const toolByName = Object.fromEntries(tools.map((t) => [t.name, t]))
  const ctxFor = (signal) => ({
    host,
    runId,
    workerId: 'eval-w',
    signal,
    // The run's model window: tool budgets (snapshot/navigate/read sizes) scale with it, like R fills it per run.
    ...((TOOL_WINDOW || CONTEXT) ? { contextWindow: TOOL_WINDOW || CONTEXT } : {}),
    canUseTab: (id) => claims.has(id),
    claimTab: (id, mode) => {
      claims.set(id, mode)
      const tab = host._tabs.get(id)
      if (tab) tab.claim = { runId, workerId: 'eval-w', mode }
    },
  })
  const calls = []
  const dispatch = async ({ tool, args, signal }) => {
    const t0 = Date.now()
    const rec = { tool, args, ms: 0, ok: false }
    calls.push(rec)
    const t = toolByName[tool]
    let result
    try {
      if (!t) {
        result = { ok: false, delivery: 'not_sent', code: 'invalid_args', message: `Unknown tool ${tool}`, retryable: false }
      } else {
        const parsed = t.inputSchema.parse(args)
        const ctx = ctxFor(signal)
        const facts = await t.facts(ctx, parsed)
        const blocked = guard(facts)
        result = blocked
          ? { ok: false, delivery: 'not_sent', code: 'blocked_by_policy', message: blocked, retryable: false }
          : await t.run(ctx, parsed, facts)
      }
    } catch (error) {
      result = core.toToolErr(error, {})
    }
    rec.ms = Date.now() - t0
    rec.ok = result.ok
    if (!result.ok) rec.code = result.code
    rec.outChars = result.ok ? JSON.stringify(result.data ?? '').length : String(result.message || '').length
    rec.preview = result.ok ? clip(typeof result.data?.text === 'string' ? result.data.text : JSON.stringify(result.data), 400) : `${result.code}: ${clip(result.message, 300)}`
    return result
  }
  return { dispatch, calls, claims, ctxFor }
}

// --------------------------------------------------------------------------------------------
// One task
// --------------------------------------------------------------------------------------------

async function runTask(win, task, index, fx) {
  const partition = `eval-${Date.now()}-${index}`
  const host = createHost(win, partition)
  const allTools = core.createBrowserTools()
  // upload/download are never offered in the eval.
  const tools = allTools.filter((t) => t.name !== 'upload' && t.name !== 'download')
  const runId = `eval-${task.id}-${Date.now()}`
  const { dispatch, calls, claims } = makeRunner(host, tools, task, runId)

  const startUrl = task.start && task.start.startsWith('/') && fx ? `${fx.origin}${task.start}` : task.start || 'about:blank'
  const first = host._addTab(startUrl, { visible: true })
  claims.set(first.id, 'borrowed')
  first.claim = { runId, workerId: 'eval-w', mode: 'borrowed' }
  await host._waitLoad(first)
  await sleep(300)

  const env = {
    visited: host._visited,
    // Ground truth for dynamic checks; retried because a scorer-side network blip must not fail a correct answer.
    fetchText: async (url) => {
      let lastError
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const res = await fetch(url, {
            headers: { 'user-agent': 'Mozilla/5.0 (acira-eval)', accept: 'text/html,application/json' },
            signal: AbortSignal.timeout(15000),
          })
          return await res.text()
        } catch (error) {
          lastError = error
          await sleep(1500 * (attempt + 1))
        }
      }
      throw lastError
    },
    pageText: async () => {
      const parts = []
      for (const t of host._tabs.values()) parts.push(await t.wc.executeJavaScript('document.body ? document.body.innerText : ""').catch(() => ''))
      return parts.join('\n')
    },
    js: async (code) => {
      for (const t of host._tabs.values()) {
        const v = await t.wc.executeJavaScript(code).catch(() => null)
        if (v) return v
      }
      return null
    },
  }

  // Same planning R does: profile (compact for local models) -> reduced tool set -> prompt options.
  const plan = core.planAgent({ kind: MOCK ? 'openai-compatible' : PROVIDER, model: MODEL, tools, ...(CONTEXT ? { contextWindow: CONTEXT } : {}) })
  // Page prefetch (parity audit #3): when the task points at the page the person is on, read it BEFORE the first model step
  // through the same dispatcher (so the guard and the tools are the real ones). EVAL_PREFETCH=0 turns it off for A/B runs.
  const onStart = first.wc.getURL() && first.wc.getURL() !== 'about:blank'
  const wantPrefetch = PREFETCH && onStart && core.looksLikePageQuestion(task.prompt)
  let prefetchMs = 0
  const prefetch = wantPrefetch
    ? async () => {
        const t0 = Date.now()
        const sig = new AbortController().signal
        const [rd, ol] = await Promise.all([
          dispatch({ tool: 'read', args: { tab: first.id }, signal: sig }),
          dispatch({ tool: 'snapshot', args: { tab: first.id, mode: 'compact', maxTokens: 2500 }, signal: sig }),
        ])
        prefetchMs = Date.now() - t0
        return { tabId: first.id, title: first.wc.getTitle(), url: first.wc.getURL(), read: rd.ok ? String(rd.data.text).slice(0, 6000) : undefined, outline: ol.ok ? String(ol.data.text) : undefined, truncated: rd.ok && rd.data.contentLength > 6000 }
      }
    : undefined
  const system = core.buildSystemPrompt({
    mode: 'agent',
    now: new Date(),
    posture: 'ask_first',
    currentTab: { tabId: first.id, title: first.wc.getTitle(), url: first.wc.getURL() },
    ...plan.promptOptions,
    ...(prefetch ? { pagePrefetched: true } : {}),
  })

  let model
  if (MOCK) {
    // Scripted model: the task's steps with __ORIGIN__ replaced by the fixture server's origin.
    const script = JSON.parse(JSON.stringify(task.script).replaceAll('__ORIGIN__', fx.origin))
    model = core.createScriptedModel({ steps: script }).model
  } else {
    model = core.createLanguageModel({ id: 'eval', kind: PROVIDER, model: MODEL, apiKey: API_KEY, ...(BASE_URL ? { baseUrl: BASE_URL } : {}) }, { fetch: pacedFetch })
  }
  paceMsTotal = 0
  const ctrl = new AbortController()
  const stepLog = []
  const agent = core.createAciraAgent({
    model,
    tools,
    dispatch,
    system,
    runId,
    workerId: 'eval-w',
    signal: ctrl.signal,
    budget: { maxSteps: MAX_STEPS, maxTokens: MAX_TOKENS, maxWallMs: WALL_S * 1000 + (MIN_GAP_MS ? MAX_STEPS * MIN_GAP_MS : 0) },
    provider: { kind: MOCK ? 'openai-compatible' : PROVIDER, model: MODEL, apiKey: API_KEY },
    profile: plan.profile,
    ...(CONTEXT ? { contextWindow: CONTEXT } : {}),
    ...(prefetch ? { prefetch, prefetchTimeoutMs: 8000 } : {}),
    ...(STALE ? {} : { staleOutputs: false }),
    reasoningEffort: REASONING,
    onStep: (s) => {
      stepLog.push({ n: s.stepNumber, tools: s.toolCalls.map((c) => `${c.tool}${c.ok === false ? `!${c.code}` : ''}`), tokensIn: s.usage.inputTokens, tokensOut: s.usage.outputTokens })
      const line = s.toolCalls.map((c) => `${c.tool}${c.ok === false ? `!${c.code}` : ''}`).join(',') || '(text)'
      log(`    [${task.id}] step ${s.stepNumber}: ${line}  in=${s.usage.inputTokens} out=${s.usage.outputTokens}  t=${Math.round(s.budget.elapsedMs / 1000)}s`)
    },
  })

  const t0 = Date.now()
  let answer = ''
  let lastText = ''
  let allText = ''
  let errorText
  const hardTimer = setTimeout(() => ctrl.abort(new Error('eval hard timeout')), (WALL_S + 30) * 1000)
  try {
    const stream = await agent.streamUI({ uiMessages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: task.prompt }] }] })
    for await (const chunk of stream) {
      if (chunk.type === 'text-delta') {
        lastText += chunk.delta
        allText += chunk.delta
      } else if (chunk.type === 'tool-input-start' || chunk.type === 'tool-input-available') {
        if (lastText.trim()) allText += '\n'
        lastText = ''
      } else if (chunk.type === 'error') {
        errorText = redact(chunk.errorText)
      }
    }
    answer = lastText.trim()
  } catch (error) {
    errorText = redact(error && error.message ? error.message : String(error))
  } finally {
    clearTimeout(hardTimer)
  }
  const wallMs = Date.now() - t0

  let verdict = { ok: false, detail: 'no answer' }
  const missingVisits = (task.requireVisited || []).filter((re) => !host._visited.some((u) => re.test(u)))
  try {
    verdict = answer || task.id === 't05' || task.id === 'm05' ? await (LIVE_MOCK_SUITE && task.liveCheck ? task.liveCheck : task.check)(answer || allText, env, fx, calls) : { ok: false, detail: `no final answer (stop=${agent.getStopReason() || 'completed'})` }
  } catch (error) {
    verdict = { ok: false, detail: `check threw: ${redact(error.message || error)}` }
  }

  if (verdict.ok && missingVisits.length > 0) verdict = { ok: false, detail: `never visited ${missingVisits.join(', ')}` }

  const budget = agent.getBudget()
  const record = {
    id: task.id,
    name: task.name,
    provider: PROVIDER,
    model: MODEL,
    ok: !!verdict.ok,
    detail: verdict.detail,
    answer: clip(answer, 1200),
    steps: budget.steps,
    toolCalls: calls.length,
    toolErrors: calls.filter((c) => !c.ok).length,
    tokensIn: budget.tokensIn,
    tokensOut: budget.tokensOut,
    wallS: Math.round(wallMs / 100) / 10,
    adjWallS: Math.round(Math.max(0, wallMs - paceMsTotal) / 100) / 10,
    stopReason: agent.getStopReason() || 'completed',
    modelCalls: budget.steps,
    prefetched: !!prefetch,
    ...(prefetch ? { prefetchMs } : {}),
    profile: plan.profile.id,
    ...(errorText ? { error: clip(errorText, 400) } : {}),
    ...(quotaInfo(errorText) ? { quota: quotaInfo(errorText) } : {}),
    calls: calls.map((c) => ({ tool: c.tool, args: c.args, ms: c.ms, ok: c.ok, code: c.code, outChars: c.outChars, preview: c.preview })),
    steplog: stepLog,
  }

  // teardown
  try {
    core.disposePageSessions(host)
  } catch {}
  for (const id of [...host._tabs.keys()]) await host.closeTab(id)
  return record
}

// --------------------------------------------------------------------------------------------
// Main
// --------------------------------------------------------------------------------------------

app.whenReady().then(async () => {
  let exitCode = 0
  try {
    // EVAL_SUITE=mock with a LIVE model: the m01-m09 fixture-site tasks (local site, no network) judged by their checks, not scripted.
    const ALL_TASKS = MOCK || process.env.EVAL_SUITE === 'mock' ? mockTasks() : REAL_TASKS
    const selected = ALL_TASKS.filter((t) => ONLY.length === 0 || ONLY.includes(t.id))
    const fx = MOCK || process.env.EVAL_SUITE === 'mock' || process.env.EVAL_FIXTURES === '1' ? await startFixtures() : undefined

    // Resolve a default model per provider (catalog default; ollama: first model that is actually installed).
    if (!MODEL) {
      if (PROVIDER === 'ollama' || PROVIDER === 'lmstudio') {
        const found = (await core.detectLocalProviders()).find((d) => d.kind === PROVIDER)
        if (!found || !found.reachable || found.models.length === 0) {
          throw new Error(`${PROVIDER} is not reachable or has no models (probed ${found && found.host}). Start it, pull a tool-capable model, or set ACIRA_EVAL_MODEL.`)
        }
        MODEL = found.models[0].id
      } else {
        MODEL = (core.defaultModelFor(PROVIDER) || {}).id
      }
      if (!MODEL) throw new Error(`No model for provider "${PROVIDER}": set ACIRA_EVAL_MODEL.`)
    }
    if (!MOCK && !API_KEY && !['ollama', 'lmstudio'].includes(PROVIDER)) {
      throw new Error(`No API key for provider "${PROVIDER}" (expected one of: ${(KEY_VARS[PROVIDER] || ['n/a']).join(', ')}).`)
    }
    const win = new BaseWindow({ width: 1140, height: 820, show: false })
    win.showInactive()

    // Tool probe mode (no model, no quota): EVAL_PROBE=<file.cjs exporting async ({ call, tab, host, sleep, log }) => void>
    // `call(name, args)` runs a browser tool exactly like the eval dispatcher (facts -> guard -> run) and returns the ToolResult.
    if (process.env.EVAL_PROBE) {
      const host = createHost(win, `probe-${Date.now()}`)
      const tools = core.createBrowserTools().filter((t) => t.name !== 'upload' && t.name !== 'download')
      const { dispatch, claims } = makeRunner(host, tools, { id: 'probe' }, 'probe-run')
      const first = host._addTab(process.env.EVAL_PROBE_URL || 'about:blank', { visible: true })
      claims.set(first.id, 'borrowed')
      first.claim = { runId: 'probe-run', workerId: 'eval-w', mode: 'borrowed' }
      await host._waitLoad(first)
      const call = (name, args) => dispatch({ tool: name, args: { tab: first.id, ...args }, signal: new AbortController().signal })
      await require(path.resolve(process.env.EVAL_PROBE))({ call, tab: first, host, sleep, log })
      try {
        core.disposePageSessions(host)
      } catch {}
      app.exit(0)
      return
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const outDir = path.join(__dirname, 'results')
    fs.mkdirSync(outDir, { recursive: true })

    log(`Eval: provider=${PROVIDER} stale=${STALE} reasoning=${REASONING || 'default'} model=${MODEL} tasks=${selected.map((t) => t.id).join(',')} runs=${RUNS} steps<=${MAX_STEPS} wall<=${WALL_S}s label=${LABEL}`)
    const records = []
    let i = 0
    for (let r = 0; r < RUNS; r++) {
      for (const task of selected) {
        if (records.quotaStop) break
        log(`\n=== ${task.id} ${task.name} (run ${r + 1}/${RUNS}) ===`)
        const rec = await runTask(win, task, i++, fx)
        rec.run = r + 1
        records.push(rec)
        log(`  ${rec.ok ? 'PASS' : 'FAIL'} ${task.id}  steps=${rec.steps} tools=${rec.toolCalls} err=${rec.toolErrors} in=${rec.tokensIn} out=${rec.tokensOut} ${rec.wallS}s stop=${rec.stopReason}  ${rec.detail}${rec.error ? `  ERROR: ${rec.error}` : ''}`)
        if (!rec.ok) log(`  answer: ${clip(rec.answer.replace(/\s+/g, ' '), 300)}`)
        if (rec.quota && rec.quota.perDay) {
          log(`
DAILY QUOTA EXHAUSTED for ${rec.quota.model} (limit ${rec.quota.limit}/day). Stopping the eval; rerun with EVAL_MODEL=<another model> or a paid key.`)
          records.quotaStop = true
          break
        }
        // be gentle with the API quota between tasks
        await sleep(1500)
      }
    }

    const passed = records.filter((r) => r.ok).length
    const walls = records.map((r) => r.adjWallS).sort((a, b) => a - b)
    const median = walls.length ? walls[Math.floor((walls.length - 1) / 2)] : 0
    const medianPass = (() => {
      const w = records.filter((r) => r.ok).map((r) => r.adjWallS).sort((a, b) => a - b)
      return w.length ? w[Math.floor((w.length - 1) / 2)] : 0
    })()
    const summary = {
      label: LABEL,
      model: MODEL,
      at: new Date().toISOString(),
      passed,
      total: records.length,
      medianWallS: median,
      medianWallSPassed: medianPass,
      totalTokensIn: records.reduce((s, r) => s + r.tokensIn, 0),
      totalTokensOut: records.reduce((s, r) => s + r.tokensOut, 0),
      provider: PROVIDER,
      limits: { steps: MAX_STEPS, wallS: WALL_S },
    }
    fs.writeFileSync(path.join(outDir, `eval-${stamp}-${LABEL}.json`), JSON.stringify({ summary, records }, null, 2))
    fs.writeFileSync(path.join(outDir, 'latest.json'), JSON.stringify({ summary, records }, null, 2))

    log('\n| task | ok | steps | tools | err | tokens in/out | wall s (pacing excluded) | note |')
    log('|---|---|---|---|---|---|---|---|')
    for (const r of records) {
      log(`| ${r.id} ${r.name} | ${r.ok ? 'yes' : 'NO'} | ${r.steps} | ${r.toolCalls} | ${r.toolErrors} | ${r.tokensIn}/${r.tokensOut} | ${r.adjWallS} | ${clip(r.detail, 80)} |`)
    }
    log(`\nSCORE ${passed}/${records.length}  median wall ${median}s (passed only: ${medianPass}s)  tokens in/out ${summary.totalTokensIn}/${summary.totalTokensOut}`)
  } catch (error) {
    console.error('EVAL HARNESS ERROR:', redact(error && error.stack ? error.stack : String(error)))
    exitCode = 2
  }
  app.exit(exitCode)
})
