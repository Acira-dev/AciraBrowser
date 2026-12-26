'use strict'
// SPDX-License-Identifier: AGPL-3.0-only
// SORT4: what the REAL device (desktop/agent/quarantine-trial.cjs + trial-state.cjs through the real browser-host and request-pipeline, the app's own user agent and engine features) reports for the step the founder's
// runs keep asking about, on a REAL public list page: choose one option of its native <select> (default: "Lowest Price") under the trial, exactly as the agent's select tool does (selectedIndex + input + change).
// No model, no account, no password: a fresh profile (partition) per run, one window of our own that is shown but never focused or raised. One JSON line per run: only content-free parts (names, kinds, sizes,
// gap names, the main-frame probe), never a value. A robot check / access-denied page STOPS the whole run at once (nothing is touched on it).
//   ACIRA_BROWSER_TEST_DATA=<fresh folder under .scratch/.runtime> node_modules/electron/dist/electron.exe packages/agent-core/test/quarantine/electron/sort4-real-harness.cjs --url=<list page>
//       [--option="lowest price"] [--select=<css>] [--runs=20] [--delays=0,1000,3000,8000] [--load=N] [--pause=20000] [--out=<file>] [--keep-raw]
// --delays: ms to wait after the page finished loading before the step (cycled over the runs). --load=N: N busy node processes of our own (killed by their pids at the end).

const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { app, BrowserWindow, session, screen } = require('electron')

const REPO = path.resolve(__dirname, '../../../../..')
const DESKTOP = path.join(REPO, 'desktop')
const argv = process.argv.slice(2)
const arg = (k, d) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d }
const URL_ = arg('url', '')
const OPTION = arg('option', 'lowest price')
const SELECT_CSS = arg('select', '')
const RUNS = Number(arg('runs', '20'))
const DELAYS = arg('delays', '0,1000,3000,8000').split(',').map(Number)
const LOAD = Number(arg('load', '0'))
const PAUSE = Number(arg('pause', '20000'))
const OUT = arg('out', '')
const LINKS = arg('links', '') // with --list: also print up to 10 links (href) whose text or address matches this regex
const TRACE = argv.includes('--trace') // needs the temporary S4TRACE patch of trial-state.cjs: every swallowed reader failure and every probe of the capture, with the time
const LIST = argv.includes('--list') // scout: print the native <select> lists of the page (labels only), run nothing
const DISPLAY = process.env.ACIRA_TEST_DISPLAY || 'laptop'
if (!/^https:\/\//.test(URL_)) { console.error('--url=https://... is required'); process.exit(2) }

const dataRoot = process.env.ACIRA_BROWSER_TEST_DATA || path.join(REPO, '.scratch', '.runtime', 'sort4-' + process.pid)
if (!/[\\/]\.scratch[\\/]\.runtime[\\/]/.test(dataRoot)) { console.error('ACIRA_BROWSER_TEST_DATA must be a fresh folder under .scratch/.runtime'); process.exit(2) }
fs.mkdirSync(dataRoot, { recursive: true })
process.env.ACIRA_BROWSER_TEST_DATA = dataRoot
app.setPath('userData', path.join(dataRoot, 'userData'))
// the app's own startup choices (desktop/main.cjs): the product user agent, the engine features, no DNS prefetching
require(path.join(DESKTOP, 'browser-services', 'user-agent.cjs')).applyChromeUserAgent(app)
require(path.join(DESKTOP, 'browser-services', 'engine-features.cjs')).configureEngineFeatures({ app })
app.commandLine.appendSwitch('blink-settings', 'dnsPrefetchingEnabled=false')
app.on('window-all-closed', () => {})

const { RequestPipeline } = require(path.join(DESKTOP, 'request-pipeline.cjs'))
const { createBrowserHost } = require(path.join(DESKTOP, 'agent', 'browser-host.cjs'))
const { createTrialHost } = require(path.join(DESKTOP, 'agent', 'quarantine-trial.cjs'))
const pageDebugger = require(path.join(DESKTOP, 'page-debugger.cjs'))
const { createPopupGate } = require(path.join(DESKTOP, 'popup-gate.cjs'))
const STATE_FILE = arg('state', 'trial-state.cjs') // another copy of the storage reader in desktop/agent (trial-state.base.cjs: the code as it was before the change under test)
const stateModule = require(path.join(DESKTOP, 'agent', STATE_FILE))
const { createTrialJournal } = require(path.join(DESKTOP, 'agent', 'trial-journal.cjs'))
const { createSecretBox } = require(path.join(DESKTOP, 'agent', 'secret-box.cjs'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => Date.now()
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' timed out ' + ms)), ms))])
const GUARD_WINDOW = { quietMs: 150, minMs: 150, capMs: 2000 } // runtime/effect-guard.ts
const STANDING = /^(open_socket_frames_unholdable|webtransport_unobservable|rtc_datachannel_unobservable|reporting_nel_preconfigured|preconnect_unverified)$/
const ROBOT = /(are you a (human|robot)|verify (that )?you are (a )?human|robot check|captcha|unusual traffic|access denied|px-captcha|press (&|and) hold|checking your browser|just a moment|security check|bot detection|not a robot)/i

let partSeq = 0
function placeOnLaptop(win) {
  try {
    const all = screen.getAllDisplays()
    if (DISPLAY === 'any' || all.length < 2) return
    const primary = screen.getPrimaryDisplay()
    const d = DISPLAY === 'monitor' ? primary : all.find((x) => x.id !== primary.id)
    if (!d) return
    const a = d.workArea
    win.setBounds({ x: a.x + 16, y: a.y + 16, width: Math.min(1280, a.width - 32), height: Math.min(900, a.height - 32) })
  } catch { /* placement is a courtesy */ }
}
function makeEnv() {
  const partition = `persist:sort4-${process.pid}-${++partSeq}`
  const ses = session.fromPartition(partition)
  const pipeline = new RequestPipeline(ses)
  const anchor = new BrowserWindow({ show: false, width: 300, height: 200 })
  const env = { partition, ses, pipeline, anchor, tabs: new Map(), pages: new Map(), runId: 'run-sort4', state: { tabs: [], browserProfiles: [{ id: 'p1', name: 'P' }], activeTabId: null, settings: {}, activeBrowserProfileId: 'p1' } }
  env.popupGate = createPopupGate()
  const journal = createTrialJournal({ dir: path.join(dataRoot, 'journal-' + partSeq), secretBox: createSecretBox({ safeStorage: null }) })
  env.trial = createTrialHost({ electron: require('electron'), log: () => {}, stateModule, journal, requireJournal: true }) // as agent-main.cjs builds it
  env.trial.sentinel.setResolver(() => ({ allow: true }))
  env.adapter = { window: () => anchor, state: () => env.state, pages: () => env.pages, pageDebugger, capture: () => null, restricted: () => false, pipeline: () => pipeline, dispatch: () => {} }
  env.host = createBrowserHost({ electron: require('electron'), pageDebugger, log: () => {}, trial: env.trial })
  env.host.addWindow(env.adapter)
  env.host.onPageNavigation(() => true)
  ses.setPermissionCheckHandler(() => false)
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
  return env
}
async function openTab(env, url) {
  const id = 'tab-' + crypto.randomBytes(3).toString('hex')
  const win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { partition: env.partition, sandbox: true, contextIsolation: true } })
  placeOnLaptop(win)
  win.showInactive() // shown (a real, visible page: timers and painting as a person's tab has them) but never focused or raised
  const wc = win.webContents
  const tab = { id, win, wc, cdp: null, status: 0 }
  wc.on('did-navigate', (_e, u, code) => { if (/^https?:/.test(u) && !tab.status) tab.status = code })
  env.tabs.set(id, tab)
  env.state.tabs.push({ id, browserProfileId: 'p1', contentKind: 'web', url: '', title: '' })
  env.pages.set(id, { view: { webContents: wc } })
  env.popupGate.attach(wc)
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  await wc.loadURL('about:blank')
  await env.host.prepareAgentTab(id, env.runId)
  tab.cdp = await env.host.acquireCdp(id, 'acira-agent')
  const t0 = now()
  await withTimeout(wc.loadURL(url).catch((e) => { if (!/ERR_ABORTED/.test(String(e && e.message))) throw e }), 60000, 'load')
  tab.loadMs = now() - t0
  return tab
}
async function closeEnv(env) {
  try { env.trial.abortRun(env.runId, 'cleanup') } catch { /* ignore */ }
  for (const t of [...env.tabs.values()]) { try { t.cdp && t.cdp.release() } catch { /* gone */ } try { await env.host.releaseAgentTab(t.id) } catch { /* gone */ } try { t.win.destroy() } catch { /* gone */ } }
  try { env.anchor.destroy() } catch { /* gone */ }
  try { env.host.dispose() } catch { /* ignore */ }
  try { env.trial.dispose() } catch { /* ignore */ }
}

const siteOf = (u) => { try { return new URL(u).hostname.split('.').slice(-2).join('.') } catch { return String(u).slice(0, 40) } }
const short = (s, n = 48) => String(s ?? '').slice(0, n)
const writes = (f) => ({
  cookies: f.storage.cookies.map((c) => ({ name: short(c.name), site: siteOf('https://' + String(c.domain || '').replace(/^\.+/, '')), op: c.op, bytes: c.valueBytes, part: !!c.partitioned })),
  dom: f.storage.domStorage.map((d) => ({ key: short(d.key), site: siteOf(d.origin), kind: d.kind, op: d.op, bytes: d.valueBytes })),
  idb: f.storage.indexedDb.length, cache: f.storage.cacheStorage.length, opfs: f.storage.opfs.length, sw: f.storage.serviceWorkers.length, hist: f.storage.historyEntriesAdded,
})
const summarize = (f) => ({
  gaps: f.coverage.gaps.filter((g) => !STANDING.test(g)), http: f.coverage.http, pre: f.coverage.preexisting_channels, rtc_blocked: f.coverage.rtc_blocked, detached: f.coverage.detached,
  quiet: f.window.quiet_reached, elapsed: f.window.elapsed_ms, pending: f.window.pending_at_end,
  held: f.requests.filter((r) => r.state === 'held').map((r) => `${r.method}:${r.resourceType}:${r.attribution || ''}:${siteOf(r.url)}`),
  writes: writes(f),
})
// the raw facts with every VALUE taken out (a cookie / storage value is never kept): sizes, names and kinds stay
const scrub = (raw) => { const c = JSON.parse(JSON.stringify(raw)); for (const x of c.storage.cookies) delete x.value; for (const x of c.storage.domStorage) delete x.value; return c }

const FIND_AND_CHOOSE = (want, css) => `(()=>{
  var re=new RegExp(${JSON.stringify(want)},'i');
  var sels=${css ? `Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(css)}))` : 'Array.prototype.slice.call(document.querySelectorAll("select"))'};
  for (var k=0;k<sels.length;k++){var s=sels[k]; if(s.disabled) continue;
    var all=Array.prototype.slice.call(s.options); var o=all.filter(function(o){return !o.disabled&&re.test((o.label||o.textContent).replace(/\\s+/g,' ').trim())})[0];
    if(!o||all.indexOf(o)===s.selectedIndex) continue;
    var before=(s.options[s.selectedIndex]||{}).textContent||'';
    s.selectedIndex=all.indexOf(o); s.dispatchEvent(new Event('input',{bubbles:true})); s.dispatchEvent(new Event('change',{bubbles:true}));
    return JSON.stringify({ok:true,from:before.replace(/\\s+/g,' ').trim().slice(0,40),to:(o.label||o.textContent).replace(/\\s+/g,' ').trim().slice(0,40),selects:sels.length,inForm:!!s.form,formMethod:s.form?String(s.form.method||'get'):null});
  }
  return JSON.stringify({ok:false,selects:sels.length});
})()`

async function pageLooksBlocked(tab) {
  try {
    const r = await withTimeout(tab.cdp.send('Runtime.evaluate', { expression: `(document.title+' '+((document.body&&document.body.innerText)||'').slice(0,3000))`, returnByValue: true }), 4000, 'peek')
    const text = String(r.result && r.result.value || '')
    if (ROBOT.test(text) && text.length < 2500) { tab.peek = text.replace(/\s+/g, ' ').slice(0, 90); return 'robot_text' }
  } catch { /* the page is busy: not a block */ }
  if (tab.status === 403 || tab.status === 429 || tab.status === 503) return 'http_' + tab.status
  return ''
}

// the harness's OWN measurement of the main frame, at the moment of the deciding read (both channels the device uses, 400 ms each as its probe does)
async function ownProbe(tab) {
  const t0 = now()
  let cdp = 'ok'
  try { await withTimeout(tab.cdp.send('Runtime.evaluate', { expression: '1', returnByValue: true }), 400, 'cdp') } catch (e) { cdp = /timed out/.test(String(e && e.message)) ? 'timeout' : 'error' }
  const cdpMs = now() - t0
  let frame = 'ok'
  const t1 = now()
  try { await withTimeout(Promise.resolve(tab.wc.mainFrame.executeJavaScript('1')), 400, 'frame') } catch (e) { frame = /timed out/.test(String(e && e.message)) ? 'timeout' : 'error' }
  return { cdp, cdpMs, frame, frameMs: now() - t1 }
}

async function oneRun(i, delay) {
  const env = makeEnv()
  try {
    const tab = await openTab(env, URL_)
    const blocked0 = await pageLooksBlocked(tab)
    if (blocked0) return { stop: blocked0, status: tab.status, peek: tab.peek || '' }
    await sleep(delay)
    if (LIST) {
      const info = await withTimeout(tab.cdp.send('Runtime.evaluate', { expression: `JSON.stringify({t:document.title.slice(0,60),n:((document.body&&document.body.innerText)||'').length,links:${JSON.stringify(LINKS)}?Array.prototype.slice.call(document.querySelectorAll('a[href]')).filter(function(a){return new RegExp(${JSON.stringify(LINKS)},'i').test(a.textContent+' '+a.href)}).slice(0,10).map(function(a){return a.href.slice(0,140)}):[],sels:Array.prototype.slice.call(document.querySelectorAll('select')).filter(function(s){return !s.disabled}).slice(0,6).map(function(s){return {id:(s.id||s.name||'').slice(0,30),n:s.options.length,form:s.form?String(s.form.method||'get'):null,inline:!!s.getAttribute('onchange'),opts:Array.prototype.slice.call(s.options).slice(0,7).map(function(o){return (o.label||o.textContent).replace(/\\s+/g,' ').trim().slice(0,26)})}})})`, returnByValue: true }), 5000, 'list').then((r) => JSON.parse(r.result.value)).catch((e) => ({ error: short(e && e.message, 60) }))
      return { row: { i, delay, list: info, status: tab.status, loadMs: tab.loadMs } }
    }
    const trialId = 'trial-' + crypto.randomBytes(4).toString('hex')
    const ac = new AbortController()
    const t0 = now()
    if (TRACE) { global.__s4 = []; global.__s4c = []; global.__s4p = []; global.__s4x = []; global.__s4t0 = t0; global.__s4ph = 'begin' }
    const h = await env.trial.begin(tab.id, { runId: env.runId, epoch: 1, trialId, signal: ac.signal, ttlMs: 30000 })
    h.mark('click')
    // the choice, through the agent's own CDP channel, as its select tool does; not awaited past the answer (a held navigation may hang the call)
    const chosen = await withTimeout(tab.cdp.send('Runtime.evaluate', { expression: FIND_AND_CHOOSE(OPTION, SELECT_CSS), returnByValue: true }), 6000, 'choose').then((r) => { try { return JSON.parse(r.result.value) } catch { return { ok: false, parse: true } } }).catch((e) => ({ ok: false, error: short(e && e.message, 60) }))
    if (!chosen.ok) {
      const peek = await withTimeout(tab.cdp.send('Runtime.evaluate', { expression: `JSON.stringify({t:document.title.slice(0,60),n:((document.body&&document.body.innerText)||'').length,u:location.host,sel:document.querySelectorAll('select').length,sl:document.querySelectorAll('[role=combobox],[aria-haspopup=listbox]').length})`, returnByValue: true }), 4000, 'peek').then((r) => JSON.parse(r.result.value)).catch(() => null)
      try { await h.drop('sort4_nochoice') } catch { /* ignore */ }
      return { row: { i, delay, no_choice: chosen, peek, status: tab.status, loadMs: tab.loadMs } }
    }
    // trial.ts: a facts read as soon as one request is parked (the halt check), then the observation window, then the facts that decide
    let early = null
    const end = now() + 5000
    while (now() < end) { let held = 0; try { held = h.heldSummary().held } catch { /* none */ } if (held > 0) break; await sleep(20) }
    const tHeld = now() - t0
    try { early = summarize(await h.facts()).gaps } catch (e) { early = 'error:' + short(e && e.message, 80) }
    await withTimeout(h.settle(GUARD_WINDOW), 10000, 'settle').catch(() => null)
    const tf = now()
    const [facts, probe] = await Promise.all([h.facts(), ownProbe(tab)])
    const factsMs = now() - tf
    const row = { i, delay, loadMs: tab.loadMs, status: tab.status, chosen, heldAfterMs: tHeld, factsMs, probe, state: h.state(), early, ...summarize(facts), ...(TRACE ? { trace: { fail: global.__s4, caps: global.__s4c, probes: global.__s4p, ctxs: global.__s4x } } : {}) }
    try { await h.drop('sort4_done') } catch { /* ignore */ }
    return { row, raw: scrub(facts) }
  } finally { await closeEnv(env) }
}

async function main() {
  await app.whenReady()
  const burners = []
  for (let k = 0; k < LOAD; k++) burners.push(spawn(process.execPath, ['-e', 'for(;;){}'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' }))
  const killBurners = () => { for (const b of burners) { try { process.kill(b.pid) } catch { /* gone */ } } }
  process.on('exit', killBurners)
  await sleep(LOAD ? 1500 : 0)
  const rows = []
  const raws = []
  let stopped = ''
  try {
    for (let i = 0; i < RUNS; i++) {
      const delay = DELAYS[i % DELAYS.length]
      try {
        const r = await oneRun(i, delay)
        if (r.stop) { stopped = r.stop; console.log('SORT4_STOP ' + JSON.stringify({ i, why: r.stop, status: r.status, peek: r.peek })); break }
        rows.push(r.row); if (r.raw) raws.push(r.raw)
        console.log('RUN ' + JSON.stringify(r.row))
      } catch (e) { const o = { i, delay, error: short(e && e.message, 100) }; rows.push(o); console.log('RUN ' + JSON.stringify(o)) }
      if (i + 1 < RUNS) await sleep(PAUSE)
    }
  } finally { killBurners() }
  const byGaps = {}
  for (const r of rows) { const k = r.error ? 'ERROR ' + r.error.slice(0, 60) : r.no_choice ? 'NO_CHOICE' : r.gaps.join(' | ') || '(none)'; byGaps[k] = (byGaps[k] || 0) + 1 }
  console.log('SORT4_SUMMARY ' + JSON.stringify({ runs: rows.length, url: siteOf(URL_), load: LOAD, stopped, byGaps }))
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ url: URL_, load: LOAD, stopped, rows, raws }, null, 1))
  app.exit(stopped ? 3 : 0)
}
main().catch((e) => { console.error('SORT4_FATAL', e && e.stack); app.exit(1) })
