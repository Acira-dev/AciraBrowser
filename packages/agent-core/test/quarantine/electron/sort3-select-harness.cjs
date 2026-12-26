'use strict'
// SPDX-License-Identifier: AGPL-3.0-only
// SORT3: what the REAL device (desktop/agent/quarantine-trial.cjs through the real browser-host + request-pipeline, a hidden window of our own) reports for the one step the founder's runs keep asking about:
// a native <select> whose change handler sets ONE own cookie and then submits a same-site GET form (or sets location). The guarded step is run the way the trial runs it (trial.ts armAndClick):
// arm, the change, a mid-input facts read as soon as a request is parked (the halt check reads facts), settle(GUARD_WINDOW), facts. One JSON line per run: only content-free parts (gap names, counts, kinds).
//   ACIRA_BROWSER_TEST_DATA=<fresh folder under .scratch/.runtime> node_modules/electron/dist/electron.exe packages/agent-core/test/quarantine/electron/sort3-select-harness.cjs --runs=20 [--mode=form|location] [--page=plain|heavy] [--load=N] [--out=<file>]
// --load=N starts N busy node processes of our own (killed by their pids at the end) so the machine is slow the way a real session is.

const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { app, BrowserWindow, session } = require('electron')

const REPO = path.resolve(__dirname, '../../../../..')
const DESKTOP = path.join(REPO, 'desktop')
const argv = process.argv.slice(2)
const arg = (k, d) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d }
const RUNS = Number(arg('runs', '20'))
const MODE = arg('mode', 'form')
const PAGE = arg('page', 'plain')
const LOAD = Number(arg('load', '0'))
const BUSY = Number(arg('busy', '0')) // ms of a long main-thread task every 450 ms (a janky shop page)
const BIG = Number(arg('big', '0')) // KB of localStorage written at load (a shop keeps hundreds)
const OUT = arg('out', '')
const GONE = argv.includes('--gone') // SORT4: the change handler REMOVES the same-site frame before it navigates: a frame whose storage really cannot be read any more
const EXPECT = arg('expect', '') // SORT4: 'complete' | 'incomplete': the exit code says whether every run had the storage readable (no *_unreachable / storage_incomplete gap) or none had

const dataRoot = process.env.ACIRA_BROWSER_TEST_DATA || path.join(REPO, '.scratch', '.runtime', 'sort3-' + process.pid)
if (!/[\\/]\.scratch[\\/]\.runtime[\\/]/.test(dataRoot)) { console.error('ACIRA_BROWSER_TEST_DATA must be a fresh folder under .scratch/.runtime'); process.exit(2) }
fs.mkdirSync(dataRoot, { recursive: true })
process.env.ACIRA_BROWSER_TEST_DATA = dataRoot
app.setPath('userData', path.join(dataRoot, 'userData'))
app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.test 127.0.0.1')
app.commandLine.appendSwitch('blink-settings', 'dnsPrefetchingEnabled=false')
app.commandLine.appendSwitch('disable-features', 'HttpsUpgrades')
app.on('window-all-closed', () => {})

const { RequestPipeline } = require(path.join(DESKTOP, 'request-pipeline.cjs'))
const { createBrowserHost } = require(path.join(DESKTOP, 'agent', 'browser-host.cjs'))
const { createTrialHost } = require(path.join(DESKTOP, 'agent', 'quarantine-trial.cjs'))
const pageDebugger = require(path.join(DESKTOP, 'page-debugger.cjs'))
const { createPopupGate } = require(path.join(DESKTOP, 'popup-gate.cjs'))
const STATE_FILE = arg('state', 'trial-state.cjs') // SORT4: another copy of the storage reader in desktop/agent (trial-state.base.cjs: the code before the change under test)
const stateModule = require(path.join(DESKTOP, 'agent', STATE_FILE))
const { createTrialJournal } = require(path.join(DESKTOP, 'agent', 'trial-journal.cjs'))
const { createSecretBox } = require(path.join(DESKTOP, 'agent', 'secret-box.cjs'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => Date.now()
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' timed out ' + ms)), ms))])
const GUARD_WINDOW = { quietMs: 150, minMs: 150, capMs: 2000 } // runtime/effect-guard.ts
const STANDING = /^(open_socket_frames_unholdable|webtransport_unobservable|rtc_datachannel_unobservable|reporting_nel_preconfigured|preconnect_unverified)$/

let PORTNO = 0
function pageHtml(n) {
  const busy = BUSY > 0 ? `<script>setInterval(function(){var e=Date.now()+${BUSY};while(Date.now()<e){}},450)</script>` : ''
  const big = BIG > 0 ? `<script>try{for(var i=0;i<${BIG};i++)localStorage.setItem('k'+i,new Array(1025).join('x'))}catch(e){}</script>` : ''
  const gone = GONE ? "var sf=document.getElementById('subf');if(sf)sf.remove();" : ''
  const handler = gone + (MODE === 'form'
    ? `document.cookie='sort='+this.value+'; path=/'; document.getElementById('f').elements['sort'].value=this.value; document.getElementById('f').submit()`
    : `document.cookie='sort='+this.value+'; path=/'; location.href='/list?sort='+this.value`)
  const heavy = PAGE === 'heavy'
    ? `<script>try{localStorage.setItem('seen',String(Date.now()));sessionStorage.setItem('tab','1');var o=indexedDB.open('shop',1);o.onupgradeneeded=function(){o.result.createObjectStore('k')};o.onsuccess=function(){try{o.result.transaction('k','readwrite').objectStore('k').put(1,'a')}catch(e){}};caches.open('c').then(function(c){return c.put('/x',new Response('x'))}).catch(function(){})}catch(e){}</script>
       <img src="/pixel.gif?n=${n}"><link rel="stylesheet" href="/s.css?n=${n}">`
    : ''
  // a page like a real shop: cross-site frames (separate processes), a service worker, several databases / caches / a private file, all of it created at load (before the step)
  const real = PAGE === 'real'
    ? `<script>try{localStorage.setItem('seen',String(Date.now()));sessionStorage.setItem('tab','1');['a','b','c'].forEach(function(k){var o=indexedDB.open('db'+k,1);o.onupgradeneeded=function(){o.result.createObjectStore('k')};o.onsuccess=function(){try{o.result.transaction('k','readwrite').objectStore('k').put(1,'a')}catch(e){}}});['c1','c2'].forEach(function(k){caches.open(k).then(function(c){return c.put('/x'+k,new Response('x'))}).catch(function(){})});navigator.storage.getDirectory().then(function(d){return d.getFileHandle('f',{create:true})}).catch(function(){});navigator.serviceWorker.register('/sw.js').catch(function(){})}catch(e){}</script>
       <iframe src="http://other.test:${PORTNO}/frame?n=${n}" width="200" height="100"></iframe><iframe src="http://ads.test:${PORTNO}/frame?n=${n}" width="200" height="100"></iframe><iframe src="/frame?n=${n}" width="200" height="100"></iframe><iframe id="subf" src="http://sub.site.test:${PORTNO}/frame?n=${n}" width="200" height="100"></iframe>
       <img src="/pixel.gif?n=${n}"><link rel="stylesheet" href="/s.css?n=${n}">`
    : ''
  return `<!doctype html><html><head><title>List ${n}</title></head><body>
<form id="f" method="get" action="/list"><input type="hidden" name="sort" value="">
<select id="sel" name="s" aria-label="Sort by"><option value="best">Best Selling</option><option value="low">Lowest Price</option><option value="high">Highest Price</option></select></form>
<script>document.getElementById('sel').addEventListener('change',function(){${handler}})</script>${heavy}${real}${big}${busy}
<p>products ${n}</p></body></html>`
}

function startServer() {
  const hits = []
  let port = 0
  const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    hits.push({ t: now(), path: u.pathname, q: u.search })
    if (u.pathname === '/sw.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return res.end('self.addEventListener("install",function(){self.skipWaiting()});self.addEventListener("fetch",function(){})') }
    if (u.pathname === '/frame') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end('<!doctype html><script>try{localStorage.setItem("f","1");indexedDB.open("fdb",1).onupgradeneeded=function(e){e.target.result.createObjectStore("k")}}catch(e){}</script>frame') }
    if (u.pathname === '/pixel.gif') { res.writeHead(200, { 'content-type': 'image/gif', 'cache-control': 'no-store' }); return res.end(GIF) }
    if (u.pathname === '/s.css') { res.writeHead(200, { 'content-type': 'text/css', 'cache-control': 'no-store' }); return res.end('body{margin:0}') }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(pageHtml(u.searchParams.get('n') || u.searchParams.get('sort') || '0'))
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => { port = srv.address().port; PORTNO = port; resolve({ srv, port, base: () => `http://site.test:${port}`, hits }) }))
}

let partSeq = 0
function makeEnv() {
  const partition = `persist:sort3-${process.pid}-${++partSeq}`
  const ses = session.fromPartition(partition)
  const pipeline = new RequestPipeline(ses)
  const anchor = new BrowserWindow({ show: false, width: 300, height: 200 })
  const env = { partition, ses, pipeline, anchor, tabs: new Map(), pages: new Map(), runId: 'run-sort3', state: { tabs: [], browserProfiles: [{ id: 'p1', name: 'P' }], activeTabId: null, settings: {}, activeBrowserProfileId: 'p1' } }
  env.popupGate = createPopupGate()
  const journal = createTrialJournal({ dir: path.join(dataRoot, 'journal-' + partSeq), secretBox: createSecretBox({ safeStorage: null }) })
  env.trial = createTrialHost({ electron: require('electron'), log: () => {}, stateModule, journal, requireJournal: true }) // as agent-main.cjs builds it
  env.trial.sentinel.setResolver(() => ({ allow: true }))
  env.adapter = { window: () => anchor, state: () => env.state, pages: () => env.pages, pageDebugger, capture: () => null, restricted: () => false, pipeline: () => pipeline, dispatch: () => {} }
  env.host = createBrowserHost({ electron: require('electron'), pageDebugger, log: () => {}, trial: env.trial })
  env.host.addWindow(env.adapter)
  env.host.onPageNavigation(() => true)
  ses.setPermissionCheckHandler(() => false)
  return env
}
async function openTab(env, url) {
  const id = 'tab-' + crypto.randomBytes(3).toString('hex')
  const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { partition: env.partition, sandbox: true, contextIsolation: true } })
  const wc = win.webContents
  const tab = { id, win, wc, cdp: null }
  env.tabs.set(id, tab)
  env.state.tabs.push({ id, browserProfileId: 'p1', contentKind: 'web', url: '', title: '' })
  env.pages.set(id, { view: { webContents: wc } })
  env.popupGate.attach(wc)
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  await wc.loadURL('about:blank')
  await env.host.prepareAgentTab(id, env.runId)
  tab.cdp = await env.host.acquireCdp(id, 'acira-agent')
  await withTimeout(wc.loadURL(url), 8000, 'load')
  return tab
}
async function closeEnv(env) {
  try { env.trial.abortRun(env.runId, 'cleanup') } catch { /* ignore */ }
  for (const t of [...env.tabs.values()]) { try { t.cdp && t.cdp.release() } catch { /* gone */ } try { await env.host.releaseAgentTab(t.id) } catch { /* gone */ } try { t.win.destroy() } catch { /* gone */ } }
  try { env.anchor.destroy() } catch { /* gone */ }
  try { env.host.dispose() } catch { /* ignore */ }
  try { env.trial.dispose() } catch { /* ignore */ }
}

const summarize = (f) => ({
  gaps: f.coverage.gaps.filter((g) => !STANDING.test(g)), http: f.coverage.http, pre: f.coverage.preexisting_channels, rtc_blocked: f.coverage.rtc_blocked, detached: f.coverage.detached,
  quiet: f.window.quiet_reached, elapsed: f.window.elapsed_ms, pending: f.window.pending_at_end,
  held: f.requests.filter((r) => r.state === 'held').map((r) => `${r.method}:${r.resourceType}:${r.attribution || ''}`),
  storage: { cookies: f.storage.cookies.map((c) => `${c.op}${c.partitioned ? ':p' : ''}`), dom: f.storage.domStorage.map((d) => `${d.kind}:${d.op}`), idb: f.storage.indexedDb.length, cache: f.storage.cacheStorage.length, opfs: f.storage.opfs.length, sw: f.storage.serviceWorkers.length, hist: f.storage.historyEntriesAdded },
})

async function oneRun(server, i) {
  const env = makeEnv()
  try {
    const tab = await openTab(env, `${server.base()}/list?n=${i}`)
    const trialId = 'trial-' + crypto.randomBytes(4).toString('hex')
    const ac = new AbortController()
    let jarBefore = []; try { jarBefore = (await env.ses.cookies.get({})).map((c) => c.name) } catch { /* none */ }
    const t0 = now()
    const h = await env.trial.begin(tab.id, { runId: env.runId, epoch: 1, trialId, signal: ac.signal, ttlMs: 20000 })
    h.mark('click')
    // the change of the native list through the agent's own CDP channel (what the select tool uses); not awaited, a held navigation hangs it
    const changed = tab.cdp.send('Runtime.evaluate', { expression: `(()=>{const s=document.getElementById('sel');s.value='low';s.dispatchEvent(new Event('input',{bubbles:true}));s.dispatchEvent(new Event('change',{bubbles:true}));return 1})()` }).catch(() => null)
    // trial.ts: a facts read as soon as one request is parked (the halt check), then the observation window, then the facts that decide
    let early = null
    const end = now() + 3000
    while (now() < end) { let held = 0; try { held = h.heldSummary().held } catch { /* none */ } if (held > 0) break; await sleep(20) }
    try { early = summarize(await h.facts()).gaps } catch (e) { early = 'error:' + String(e && e.message).slice(0, 80) }
    await withTimeout(h.settle(GUARD_WINDOW), 8000, 'settle').catch(() => null)
    const facts = await h.facts()
    let late = null; try { await sleep(600); const f2 = await h.facts(); late = { cookies: f2.storage.cookies.length, gaps: f2.coverage.gaps.filter((g) => !STANDING.test(g)) } } catch (e) { late = String(e && e.message).slice(0, 60) }
    let cdpJar = null; try { const r = await withTimeout(tab.cdp.send('Network.getAllCookies', {}), 2500, 'cdp'); cdpJar = r.cookies.map((c) => c.name) } catch (e) { cdpJar = 'err:' + String(e && e.message).slice(0, 50) }
    let jar = []; try { jar = (await env.ses.cookies.get({})).map((c) => c.name) } catch { /* none */ }
    const out = { i, ms: now() - t0, state: h.state(), early, late, jarBefore, cdpJar, jar, ...summarize(facts) }
    try { await h.drop('sort3_done') } catch { /* ignore */ }
    void changed
    return { out, raw: facts }
  } finally { await closeEnv(env) }
}

async function main() {
  await app.whenReady()
  const server = await startServer()
  const burners = []
  for (let k = 0; k < LOAD; k++) burners.push(spawn(process.execPath, ['-e', 'for(;;){}'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' }))
  const killBurners = () => { for (const b of burners) { try { process.kill(b.pid) } catch { /* gone */ } } }
  process.on('exit', killBurners)
  await sleep(LOAD ? 1500 : 0)
  const rows = []
  const raws = []
  try {
    for (let i = 0; i < RUNS; i++) {
      try { const r = await oneRun(server, i); rows.push(r.out); raws.push(r.raw); console.log('RUN ' + JSON.stringify(r.out)) } catch (e) { const o = { i, error: String(e && e.message) }; rows.push(o); console.log('RUN ' + JSON.stringify(o)) }
    }
  } finally {
    for (const b of burners) { try { process.kill(b.pid) } catch { /* gone */ } }
    server.srv.close()
  }
  const byGaps = {}
  for (const r of rows) { const k = r.error ? 'ERROR ' + r.error.slice(0, 60) : r.gaps.join(' | ') || '(none)'; byGaps[k] = (byGaps[k] || 0) + 1 }
  console.log('SORT3_SUMMARY ' + JSON.stringify({ runs: rows.length, mode: MODE, page: PAGE, load: LOAD, byGaps }))
  const incompleteRuns = rows.filter((r) => !r.error && r.gaps.some((g) => /_unreachable|^storage_incomplete$|^main_frame_wedged$/.test(g))).length
  console.log('SORT4_READ ' + JSON.stringify({ runs: rows.length, incompleteRuns, completeRuns: rows.length - incompleteRuns }))
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ rows, raws }, null, 1))
  if ((EXPECT === 'complete' && incompleteRuns > 0) || (EXPECT === 'incomplete' && incompleteRuns < rows.length)) app.exit(1)
  app.exit(0)
}
main().catch((e) => { console.error('SORT3_FATAL', e && e.stack); app.exit(1) })
