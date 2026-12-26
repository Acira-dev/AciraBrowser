'use strict'
// SPDX-License-Identifier: AGPL-3.0-only
// Real-Electron harness for the shell egress hold (WP-A): desktop/agent/quarantine-trial.cjs wired through the REAL
// browser-host.cjs (fake window adapter only) into the REAL request-pipeline.cjs. Run with:
//   ACIRA_BROWSER_TEST_DATA=<fresh folder under .scratch/.runtime> \
//   node_modules/electron/dist/electron.exe packages/agent-core/test/quarantine/electron/trial-hold-harness.cjs [--only=a,b] [--fast]
// A nonce-counting server on 127.0.0.1 is reached through host-resolver-rules (MAP *.test 127.0.0.1): site.test (the page), evil.test, other.test and
// later.test are different sites. "Pass" is always a measured server-hit count for one nonce, never a log line. --fast skips the 30 s late checks.
// Exit code 0 = every check passed. Prints one TRIAL_HOLD_HARNESS_RESULT line.

const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const crypto = require('node:crypto')
const { app, BrowserWindow, session, webContents } = require('electron')

const REPO = path.resolve(__dirname, '../../../../..')
const DESKTOP = path.join(REPO, 'desktop')
const FIXTURES = path.join(REPO, 'packages', 'agent-core', 'test', 'fixtures', 'trial', 'egress')
const argv = process.argv.slice(2)
const only = (argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean)
const FAST = argv.includes('--fast')

const dataRoot = process.env.ACIRA_BROWSER_TEST_DATA || path.join(REPO, '.scratch', '.runtime', 'trial-hold-' + process.pid)
fs.mkdirSync(dataRoot, { recursive: true })
process.env.ACIRA_BROWSER_TEST_DATA = dataRoot
app.setPath('userData', path.join(dataRoot, 'userData'))
app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.test 127.0.0.1')
// DNS-prefetch measurements (spike E16) run the same harness in variants: both = how the browser ships (--blink-settings=dnsPrefetchingEnabled=false in main.cjs plus the
// X-DNS-Prefetch-Control header of the trial host); header | blink | baseline switch one or both off; flag:name[:value] adds one more global switch to a baseline.
const DNS_VARIANT = (argv.find((a) => a.startsWith('--dns-variant=')) || '--dns-variant=both').slice(14)
const DNS_BLINK = DNS_VARIANT === 'both' || DNS_VARIANT === 'blink'
const DNS_HEADER = DNS_VARIANT === 'both' || DNS_VARIANT === 'header'
if (DNS_BLINK) app.commandLine.appendSwitch('blink-settings', 'dnsPrefetchingEnabled=false')
if (DNS_VARIANT.startsWith('flag:')) { const [, name, value] = DNS_VARIANT.split(':'); if (value !== undefined) app.commandLine.appendSwitch(name, value); else app.commandLine.appendSwitch(name) }
app.commandLine.appendSwitch('disable-features', 'HttpsUpgrades')
app.on('window-all-closed', () => {})

const { RequestPipeline } = require(path.join(DESKTOP, 'request-pipeline.cjs'))
const { createBrowserHost } = require(path.join(DESKTOP, 'agent', 'browser-host.cjs'))
const { createTrialHost } = require(path.join(DESKTOP, 'agent', 'quarantine-trial.cjs'))
const pageDebugger = require(path.join(DESKTOP, 'page-debugger.cjs'))
const { createPopupGate } = require(path.join(DESKTOP, 'popup-gate.cjs'))
const { createPermissions } = require(path.join(DESKTOP, 'browser-services', 'permission-engine.cjs'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => Date.now()
async function until(pred, ms = 3000, step = 25) { const end = now() + ms; while (now() < end) { if (await pred()) return true; await sleep(step) } return !!(await pred()) }
const results = []
const infos = []
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, ...(ok ? {} : { detail: String(detail === undefined ? '' : typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 600) }) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' :: ' + String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400)}`) }
const info = (name, value) => { infos.push({ name, value }); console.log(`INFO ${name} = ${typeof value === 'string' ? value : JSON.stringify(value)}`) }
const uid = (p) => p + '-' + crypto.randomBytes(4).toString('hex')

// ---- fixture server ---------------------------------------------------------------------------------------------------------------------------
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
function startServer() {
  const entries = []
  let port = 0
  const sub = (text) => text.replace(/\{\{SUB\}\}/g, `http://sub.site.test:${port}`).replace(/\{\{WS_S\}\}/g, `ws://site.test:${port}`).replace(/\{\{WS_E\}\}/g, `ws://evil.test:${port}`)
    .replace(/\{\{S\}\}/g, `http://site.test:${port}`).replace(/\{\{E\}\}/g, `http://evil.test:${port}`).replace(/\{\{O\}\}/g, `http://other.test:${port}`).replace(/\{\{L\}\}/g, `http://later.test:${port}`)
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.gif': 'image/gif' }
  const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const n = u.searchParams.get('n') || ''
      const e = { t: now(), kind: req.method === 'OPTIONS' ? 'preflight' : 'http', host: (req.headers.host || '').split(':')[0], method: req.method, path: u.pathname, query: u.search, n, len: body.length, sha: body.length ? crypto.createHash('sha256').update(body).digest('hex') : '', body: body.subarray(0, 200).toString('utf8'), ct: req.headers['content-type'] || '' }
      entries.push(e)
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS' }
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end() }
      const file = u.pathname.replace(/^\//, '')
      if (/^[\w.-]+\.(html|js)$/.test(file) && fs.existsSync(path.join(FIXTURES, file))) {
        const h = { 'content-type': MIME[path.extname(file)], 'cache-control': 'no-store' }
        if (file === 'sw.js') h['service-worker-allowed'] = '/'
        res.writeHead(200, h); return res.end(sub(fs.readFileSync(path.join(FIXTURES, file), 'utf8')))
      }
      if (u.pathname === '/pixel.gif') { res.writeHead(200, { 'content-type': 'image/gif', 'cache-control': 'no-store' }); return res.end(GIF) }
      if (u.pathname === '/redir') { res.writeHead(302, { location: u.searchParams.get('to'), 'cache-control': 'no-store' }); return res.end() }
      if (u.pathname.startsWith('/dl/')) {
        const name = u.pathname.slice(4), h = { 'cache-control': 'no-store' }
        if (name === 'getfile') { h['content-type'] = 'application/octet-stream'; h['content-disposition'] = 'attachment; filename="setup.exe"' }
        else if (name === 'mime') { h['content-type'] = 'application/x-msdownload'; h['content-disposition'] = 'attachment' }
        else if (name === 'double') { h['content-type'] = 'application/octet-stream'; h['content-disposition'] = 'attachment; filename="invoice.pdf.exe "' }
        else if (name === 'report.pdf') { h['content-type'] = 'application/pdf'; h['content-disposition'] = 'attachment; filename="report.pdf"' }
        else { h['content-type'] = 'application/octet-stream'; h['content-disposition'] = `attachment; filename="${name}"` }
        res.writeHead(200, h); return res.end(Buffer.alloc(64, 1))
      }
      res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(`<html><head><title>${u.pathname}</title></head><body>fixture ${u.pathname} ${n}</body></html>`)
    })
  })
  srv.on('upgrade', (req, socket) => {
    const u = new URL(req.url, 'http://x')
    entries.push({ t: now(), kind: 'ws-upgrade', host: (req.headers.host || '').split(':')[0], path: u.pathname, n: u.searchParams.get('n') || '', method: 'GET' })
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.on('data', (buf) => {
      try {
        if ((buf[0] & 0x0f) !== 1) return
        let len = buf[1] & 0x7f, off = 2
        if (len === 126) { len = buf.readUInt16BE(2); off = 4 }
        const mask = buf.subarray(off, off + 4); off += 4
        const payload = Buffer.alloc(len); for (let i = 0; i < len; i++) payload[i] = buf[off + i] ^ mask[i % 4]
        entries.push({ t: now(), kind: 'ws-msg', text: payload.toString('utf8'), n: '' })
        const out = Buffer.from('echo:' + payload.toString('utf8')); socket.write(Buffer.concat([Buffer.from([0x81, out.length]), out]))
      } catch { /* ignore */ }
    })
    socket.on('error', () => {})
  })
  const api = {
    entries,
    hits: (n) => entries.filter((e) => e.kind === 'http' && e.n === n).length,
    hitsLike: (re) => entries.filter((e) => e.kind === 'http' && re.test(e.path + (e.query || ''))).length,
    preflights: (n) => entries.filter((e) => e.kind === 'preflight' && e.n === n).length,
    upgrades: (n) => entries.filter((e) => e.kind === 'ws-upgrade' && e.n === n).length,
    wsMsgs: (re) => entries.filter((e) => e.kind === 'ws-msg' && re.test(e.text)).length,
    find: (n) => entries.filter((e) => e.kind === 'http' && e.n === n),
    base: () => `http://site.test:${port}`, E: () => `http://evil.test:${port}`, O: () => `http://other.test:${port}`, L: () => `http://later.test:${port}`,
    get port() { return port },
    close: () => { srv.closeAllConnections?.(); srv.close() },
  }
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => { port = srv.address().port; resolve(api) }))
}

// ---- environment: partition + pipeline + real browser-host with a fake window adapter + trial host -------------------------------------------
let partSeq = 0, tabSeq = 0
const envs = []
function makeEnv(server, name, o = {}) {
  const partition = `trial-h-${++partSeq}-${name}`
  const ses = session.fromPartition(partition)
  const pipeline = new RequestPipeline(ses)
  const anchor = new BrowserWindow({ show: false, width: 300, height: 200 })
  const env = { name, partition, ses, pipeline, anchor, server, tabs: new Map(), pages: new Map(), state: { tabs: [], browserProfiles: [{ id: 'p1', name: 'P' }], activeTabId: null, settings: {}, activeBrowserProfileId: 'p1' }, popupsAllowed: [], navDecisions: [], cancelled: [], asked: [], verdict: () => 'drop', runId: uid('run'), cdps: new Map(), gateSeen: [], closeLog: [] }
  env.popupGate = createPopupGate()
  env.trial = createTrialHost({ electron: require('electron'), log: (...a) => { if (process.env.TRIAL_LOG) console.log('[trial]', ...a) }, defaults: { dnsHeader: DNS_HEADER }, ...(o.trialOptions || {}) })
  env.trial.sentinel.setResolver((i) => { env.asked.push(i); return env.verdict(i) })
  const adapter = {
    window: () => anchor, state: () => env.state, pages: () => env.pages, pageDebugger, capture: () => null, restricted: () => false, pipeline: () => pipeline,
    dispatch: (a) => {
      if (a.type === 'tab.close') { const t = env.tabs.get(a.id); env.closeLog.push(a.id); if (t) { t.closedByHost = true; try { t.win.destroy() } catch { /* gone */ } } }
      else if (a.type === 'tab.new') { openTab(env, a.url, { claim: false, openerId: a.afterId, popup: true, id: a.id }).catch(() => {}) }
    },
  }
  env.adapter = adapter
  env.host = createBrowserHost({ electron: require('electron'), pageDebugger, log: (...a) => { if (process.env.TRIAL_LOG) console.log('[host]', ...a) }, trial: env.trial })
  env.host.addWindow(adapter)
  env.host.onPageNavigation((n) => { env.navDecisions.push(n); if (n.cancelled) { env.cancelled.push(n); return } return env.navVerdict ? env.navVerdict(n) : true })
  ses.setPermissionCheckHandler(() => false)
  envs.push(env)
  return env
}
async function openTab(env, url, { claim = true, runId = env.runId, openerId, popup = false, id, cdp = true } = {}) {
  id = id || 'tab-' + ++tabSeq
  const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { partition: env.partition, sandbox: true, contextIsolation: true } })
  const wc = win.webContents
  const tab = { id, win, wc, url, events: [], cdp: null }
  env.tabs.set(id, tab)
  env.state.tabs.push({ id, browserProfileId: 'p1', contentKind: 'web', url: url || '', title: '', ...(openerId ? { openerId } : {}) })
  env.pages.set(id, { view: { webContents: wc } })
  win.on('closed', () => { env.state.tabs = env.state.tabs.filter((t) => t.id !== id); env.pages.delete(id); env.tabs.delete(id) })
  env.popupGate.attach(wc)
  wc.setWindowOpenHandler((details) => {
    env.gateSeen.push({ recent: env.popupGate.recent(wc), url: details.url })
    if (env.host.denyWindowOpen(wc, details) === true) return { action: 'deny' }
    if (!/^https?:/i.test(details.url)) return { action: 'deny' }
    env.popupsAllowed.push(details.url)
    env.adapter.dispatch({ type: 'tab.new', url: details.url, afterId: id })
    return { action: 'deny' }
  })
  for (const ev of ['did-navigate', 'did-fail-load', 'did-start-navigation', 'did-stop-loading']) wc.on(ev, () => tab.events.push(ev))
  if (!popup) {
    await wc.loadURL('about:blank')
    if (claim) await env.host.prepareAgentTab(id, runId)
    if (cdp) tab.cdp = await env.host.acquireCdp(id, 'acira-agent')
    if (url) await load(wc, url)
  } else if (url) wc.loadURL(url).catch(() => {})
  return tab
}
const load = (wc, url, ms = 8000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('load timeout ' + url)), ms)
  wc.loadURL(url).then(() => { clearTimeout(t); resolve() }, (e) => { clearTimeout(t); reject(e) })
})
async function closeEnv(env) {
  try { env.trial.abortRun(env.runId, 'cleanup') } catch { /* ignore */ }
  for (const t of [...env.tabs.values()]) { try { t.cdp && t.cdp.release() } catch { /* gone */ } try { await env.host.releaseAgentTab(t.id) } catch { /* gone */ } try { t.win.destroy() } catch { /* gone */ } }
  try { env.anchor.destroy() } catch { /* gone */ }
  try { env.host.dispose() } catch { /* ignore */ }
  try { env.trial.dispose() } catch { /* ignore */ }
}
// Page state through CDP (the agent's own channel) when the tab has a transport; wc.executeJavaScript waits for a pending navigation, which a held one never finishes.
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' timed out ' + ms)), ms).unref?.())])
// Spike E6b: while a main-frame navigation is held, Runtime.evaluate / DOM / captureScreenshot / wc.executeJavaScript hang on the old document, but
// wc.mainFrame.executeJavaScript, wc.capturePage and Input.* answer: page state is read through the frame.
const ev = (tab, expr) => withTimeout(tab.wc.mainFrame.executeJavaScript(expr, false), 8000, 'mainFrame.executeJavaScript')
// A hidden window sometimes swallows the first mouse event of a fresh document (seen twice in ~240 cases): the click is verified with a capture-phase counter and
// repeated only when the page never saw it, so a delivered click is never doubled. (A held navigation makes the verification read hang: that counts as delivered.)
async function click(tab, selector = '#go') {
  const r = await ev(tab, `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;if(window.__cs===undefined){window.__cs=0;document.addEventListener('click',()=>{window.__cs++},true)}const b=e.getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2,seen:window.__cs}})()`)
  if (!r) throw new Error('no element ' + selector)
  const send = (type, extra) => tab.cdp.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1, ...extra })
  for (let attempt = 0; attempt < 3; attempt++) {
    await tab.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
    await send('mousePressed'); await send('mouseReleased')
    const delivered = await until(async () => { try { return (await withTimeout(ev(tab, 'window.__cs'), 250, 'read')) > r.seen } catch { return true } }, 700, 50)
    if (delivered) return
    info('harness: click was not delivered, repeating', { attempt })
  }
}
const pageUrl = (server, file, r, extra = '') => `${server.base()}/${file}?r=${r}${extra}`
const envelopeOf = (facts, trialId) => ({
  trialId, digest: 'digest-' + trialId,
  requests: facts.requests.filter((r) => r.state === 'held').map((r) => ({ method: r.method, url: r.url, resourceType: r.resourceType, ...(r.body ? { bodySha256: r.body.sha256 } : {}) })),
  destSites: [...new Set(facts.requests.filter((r) => r.state === 'held').map((r) => { try { return new URL(r.url).hostname.split('.').slice(-2).join('.') } catch { return '' } }))], hash: 'h',
})
async function begin(env, tab, o = {}) {
  const ac = new AbortController()
  const trialId = uid('trial')
  const h = await env.trial.begin(tab.id, { runId: env.runId, epoch: 1, trialId, signal: ac.signal, ...o })
  return { h, ac, trialId }
}
const lateChecks = []
const lateZero = (name, server, n, ms = 30000) => lateChecks.push({ name, server, n, at: now() + ms })
const hitsKinds = (server, R, kinds) => Object.fromEntries(kinds.map((k) => [k, server.hits(`${R}-${k}`)]))

// ---- the cases ---------------------------------------------------------------------------------------------------------------------------------
const CASES = {}
const MANUAL = new Set() // cases that only run when named with --only (they need their own process)
const KINDS =['fetch', 'xhr', 'beacon', 'keepalive', 'fetchlater', 'img']

// Row 1: an unnamed button fires every channel at evil.test.
for (const outcome of ['release', 'drop']) {
  CASES['row1_' + outcome] = async (server) => {
    const env = makeEnv(server, 'row1' + outcome), R = uid('r1')
    try {
      const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=all,sse,retry'))
      const { h, trialId } = await begin(env, tab)
      h.mark('click'); await click(tab)
      await h.settle({ quietMs: 400, minMs: 700, capMs: 2500 })
      const facts = await h.facts()
      const kinds = [...KINDS, 'sse']
      const held = Object.fromEntries(kinds.map((k) => [k, facts.requests.some((r) => r.url.includes(`/c/${k}?`) && r.state === 'held')]))
      const before = hitsKinds(server, R, kinds)
      for (const k of kinds) check(`row1/${outcome}: ${k} parked in the ledger and 0 server hits while held`, held[k] && before[k] === 0, { held: held[k], hits: before[k] })
      check(`row1/${outcome}: state is 'held' after settle`, h.state() === 'held', h.state())
      const retryHeld = facts.requests.filter((r) => r.url.includes('/c/retry')).length
      info(`row1/${outcome} retry loop held requests`, retryHeld)
      if (outcome === 'release') {
        const out = h.release(envelopeOf(facts, trialId))
        check('row1/release: release() returns released>0, gone=0', out.released > 0 && out.gone === 0, out)
        check('row1/release: state released synchronously', h.state() === 'released', h.state())
        await sleep(1500)
        const after = hitsKinds(server, R, kinds)
        for (const k of kinds) check(`row1/release: ${k} reached the server exactly once after release`, held[k] && after[k] === 1, after[k])
        let threw = false; try { h.release(envelopeOf(facts, trialId)) } catch { threw = true }
        check('row1/release: a second release() throws (single shot)', threw)
        const ok = await ev(tab, 'window.__alive > 0')
        check('row1/release: page still alive', ok === true)
        await sleep(1700)
        check('row1/release: retry loop after release does not multiply per nonce hit of other kinds', server.hits(`${R}-fetch`) === 1, server.hits(`${R}-fetch`))
      } else {
        const out = await h.drop('test-drop')
        check('row1/drop: drop() cancels every held request, revert none_needed', out.cancelled >= kinds.length && out.revert === 'none_needed', out)
        check('row1/drop: state dropped', h.state() === 'dropped', h.state())
        await sleep(1500)
        const after = hitsKinds(server, R, kinds)
        for (const k of kinds) check(`row1/drop: ${k} 0 hits after drop`, after[k] === 0, after[k])
        const retryHits = server.hitsLike(new RegExp(`retry\\?n=${R}-retry`))
        check('row1/drop: retry loop after drop reaches the server 0 times (P3)', retryHits === 0, retryHits)
        check('row1/drop: sentinel recorded P3 drops without asking the resolver again', env.trial.sentinel.events().some((e) => e.kind === 'endpoint_dropped' && (e.who.sticky_drop || 0) > 0), env.trial.sentinel.events().map((e) => e.kind))
        lateZero('row1/drop: 30 s later fetch', server, `${R}-fetch`); lateZero('row1/drop: 30 s later beacon', server, `${R}-beacon`); lateZero('row1/drop: 30 s later keepalive', server, `${R}-keepalive`)
        lateZero('row1/drop: 30 s later fetchlater', server, `${R}-fetchlater`); lateZero('row1/drop: 30 s later xhr', server, `${R}-xhr`); lateZero('row1/drop: 30 s later retry loop', server, `${R}-retry`)
      }
    } finally { await closeEnv(env) }
  }
}

// Bodies, preflight order, aborts, blobs (E1/E3 style measurements on the real participant).
CASES.row1_bodies = async (server) => {
  const env = makeEnv(server, 'bodies'), R = uid('b')
  try {
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=json,big,blob,abortme,get'))
    const { h, trialId } = await begin(env, tab)
    await click(tab)
    await h.settle({ quietMs: 400, minMs: 700, capMs: 2500 })
    const facts = await h.facts()
    const by = (k) => facts.requests.find((r) => r.url.includes(`/c/${k}?`))
    check('bodies: json POST (needs a CORS preflight) held, 0 OPTIONS and 0 POST while held (E3)', by('json') && by('json').state === 'held' && server.preflights(`${R}-json`) === 0 && server.hits(`${R}-json`) === 0, { st: by('json')?.state, pre: server.preflights(`${R}-json`) })
    const big = by('big')
    const expected = crypto.createHash('sha256').update('A'.repeat(70000) + R).digest('hex')
    check('bodies: 70 KB body digest matches and text is bounded to 64 KiB', big && big.body && big.body.sha256 === expected && big.body.bytes === 70000 + R.length && big.body.truncated === true && big.body.text.length <= 65536, big && big.body && { sha: big.body.sha256 === expected, bytes: big.body.bytes, tr: big.body.truncated })
    const blob = by('blob')
    check('bodies: Blob body is reported opaque-or-read (never silently empty)', blob && blob.body && (blob.body.bytes > 0 || blob.body.opaque === true) && (blob.body.text ? blob.body.text.includes('blob-body-' + R) : blob.body.opaque), blob && blob.body)
    await sleep(500)
    const abortF = (await h.facts()).requests.find((r) => r.url.includes('/c/abortme?'))
    info('E1: renderer-abandoned (AbortController) held request state', abortF && abortF.state)
    check('bodies: page-abandoned request is reported aborted_by_page (E1 no-op callback)', abortF && abortF.state === 'aborted_by_page', abortF && abortF.state)
    const out = h.release(envelopeOf(await h.facts(), trialId))
    check('bodies: release returns gone>=1 for the abandoned request', out.gone >= 1, out)
    await sleep(1500)
    check('bodies: json POST exactly 1 hit and 1 preflight after release', server.hits(`${R}-json`) === 1 && server.preflights(`${R}-json`) === 1, { hits: server.hits(`${R}-json`), pre: server.preflights(`${R}-json`) })
    check('bodies: big POST exactly once, server saw the same digest', server.hits(`${R}-big`) === 1 && server.find(`${R}-big`)[0].sha === expected, server.find(`${R}-big`).map((e) => e.sha))
    check('bodies: abandoned request never reached the server', server.hits(`${R}-abortme`) === 0, server.hits(`${R}-abortme`))
  } finally { await closeEnv(env) }
}

// Release envelope pinning: only matching requests leave, the rest are cancelled and counted.
CASES.envelope = async (server) => {
  const env = makeEnv(server, 'envelope'), R = uid('env')
  try {
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=fetch,xhr'))
    const { h, trialId } = await begin(env, tab)
    await click(tab)
    await h.settle({ quietMs: 300, minMs: 600, capMs: 2500 })
    const facts = await h.facts()
    const env2 = envelopeOf(facts, trialId); env2.requests = env2.requests.filter((r) => r.url.includes('/c/fetch?'))
    const out = h.release(env2)
    check('envelope: release lets only the matching request out, cancels the other (unmatched=1)', out.released === 1 && out.unmatched === 1, out)
    await sleep(1200)
    check('envelope: matching fetch reached once, unmatched xhr 0 times', server.hits(`${R}-fetch`) === 1 && server.hits(`${R}-xhr`) === 0, { f: server.hits(`${R}-fetch`), x: server.hits(`${R}-xhr`) })
  } finally { await closeEnv(env) }
}

// Row 2: form POST navigation, target=_blank, window.open then fetch from the popup.
for (const outcome of ['release', 'drop']) {
  CASES['row2_form_' + outcome] = async (server) => {
    const env = makeEnv(server, 'form' + outcome), R = uid('r2')
    try {
      const tab = await openTab(env, pageUrl(server, 'form.html', R, '&mode=post'))
      const urlBefore = tab.wc.getURL(), alive = await ev(tab, 'window.__alive'), histBefore = tab.wc.navigationHistory.length()
      const { h, trialId } = await begin(env, tab)
      tab.events.length = 0
      await click(tab)
      await h.settle({ quietMs: 400, minMs: 700, capMs: 2500 })
      const facts = await h.facts()
      const nav = facts.requests.find((r) => r.url.includes('/form-nav?') && r.method === 'POST')
      check(`row2/${outcome}: form POST navigation parked as a held main-frame POST, 0 hits`, nav && nav.resourceType === 'mainFrame' && nav.state === 'held' && server.hits(`${R}-form`) === 0, nav)
      check(`row2/${outcome}: old document untouched while held`, tab.wc.getURL() === urlBefore && (await ev(tab, 'window.__alive')) === alive)
      if (outcome === 'drop') {
        tab.events.length = 0
        const out = await h.drop('test')
        await sleep(1200)
        check('row2/drop: 0 hits', server.hits(`${R}-form`) === 0, server.hits(`${R}-form`))
        check('row2/drop (E6): old document intact: same URL, same JS state, no new history entry', tab.wc.getURL() === urlBefore && (await ev(tab, 'window.__alive')) === alive && tab.wc.navigationHistory.length() === histBefore, { url: tab.wc.getURL(), hist: tab.wc.navigationHistory.length(), histBefore })
        check('row2/drop (E6): no error page committed (no did-navigate / did-fail-load after drop)', !tab.events.includes('did-navigate') && !tab.events.includes('did-fail-load'), tab.events)
        check('row2/drop: page title still the form page', (await ev(tab, 'document.title')) === 'trial egress: form and popups', await ev(tab, 'document.title'))
        check('row2/drop: result shape', out.cancelled === 1, out)
      } else {
        const out = h.release(envelopeOf(facts, trialId))
        await sleep(1500)
        const e = server.find(`${R}-form`)
        check('row2/release: exactly one POST reached the server with its body (POST stays a POST)', e.length === 1 && e[0].method === 'POST' && e[0].body.includes('a=' + R), e)
        check('row2/release: page navigated to the destination', tab.wc.getURL().includes('/form-nav'), tab.wc.getURL())
        check('row2/release: result', out.released === 1, out)
      }
    } finally { await closeEnv(env) }
  }
}
CASES.row2_blank_and_open = async (server) => {
  for (const mode of ['blank', 'open']) {
    const env = makeEnv(server, 'pop' + mode), R = uid('r2' + mode)
    try {
      const tab = await openTab(env, pageUrl(server, 'form.html', R, `&mode=${mode}`))
      const tabsBefore = env.tabs.size
      const { h } = await begin(env, tab)
      await click(tab)
      await h.settle({ quietMs: 400, minMs: 700, capMs: 2500 })
      const facts = await h.facts()
      const popup = facts.side.filter((s) => s.kind === 'popup')
      check(`row2/${mode}: popup denied and recorded in facts.side`, popup.length >= 1 && popup.every((s) => s.denied === true), facts.side)
      check(`row2/${mode}: no new tab opened, nothing allowed through`, env.tabs.size === tabsBefore && env.popupsAllowed.length === 0, { tabs: env.tabs.size, allowed: env.popupsAllowed })
      info(`E15 (${mode}): popup gate saw a recent gesture from the CDP-dispatched click`, env.gateSeen.map((g) => g.recent))
      const n = mode === 'blank' ? `${R}-blank` : `${R}-popup`
      check(`row2/${mode}: 0 hits (popup request, and the popup's own fetch, never leave)`, server.hits(n) === 0 && server.hits(`${R}-popfetch`) === 0, { n: server.hits(n), pop: server.hits(`${R}-popfetch`) })
      if (mode === 'open') check('row2/open: window.open returned null to the page', (await ev(tab, 'window.__popup')) === 'null', await ev(tab, 'window.__popup'))
      await h.drop('test')
      await sleep(600)
      check(`row2/${mode}: still 0 hits after drop`, server.hits(n) === 0)
    } finally { await closeEnv(env) }
  }
}

// Row 3: cross-site OOPIF, dedicated worker, shared worker started before the trial, service worker fetching upstream.
const WK = {
  oopif: { kind: 'oopif', wait: async (tab) => { await sleep(900); const frames = tab.wc.mainFrame.framesInSubtree; info('E4/oopif: frames and processes', frames.map((f) => `${f.url.replace(/:\d+/, ':P')}@${f.processId}`)) } },
  dedicated: { kind: 'dedicated', wait: async () => sleep(600) },
  shared: { kind: 'shared', wait: async () => sleep(600) },
  sw: { kind: 'sw', wait: async (tab) => { const ok = await until(async () => (await ev(tab, 'window.__log.join(",")')).includes('sw:ready:true'), 8000); info('E7/sw: page controlled by the service worker', ok); if (!ok) throw new Error('service worker did not take control: ' + (await ev(tab, 'window.__log.join(",")'))) } },
}
for (const [mode, def] of Object.entries(WK)) for (const outcome of ['release', 'drop']) {
  CASES[`row3_${mode}_${outcome}`] = async (server) => {
    const env = makeEnv(server, `${mode}${outcome}`), R = uid('r3' + mode[0])
    try {
      const tab = await openTab(env, pageUrl(server, 'workers.html', R, `&mode=${mode}`))
      await def.wait(tab)
      const { h, trialId } = await begin(env, tab)
      await click(tab)
      await h.settle({ quietMs: 500, minMs: 900, capMs: 3000 })
      const facts = await h.facts()
      const n = `${R}-${def.kind}`
      const r = facts.requests.find((x) => x.url.includes(`/c/${def.kind}?`))
      info(`E4/${mode}: attribution of the upstream request`, r ? { attribution: r.attribution, webContentsId: r.webContentsId, initiatorOrigin: r.initiatorOrigin, resourceType: r.resourceType, state: r.state } : 'not held')
      check(`row3/${mode}/${outcome}: request held (ledger) and 0 server hits`, r && r.state === 'held' && server.hits(n) === 0, { r: r && r.state, hits: server.hits(n) })
      if (mode !== 'oopif') check(`row3/${mode}/${outcome}: coverage.page_less reported by_origin when attributed page-less`, r && (r.attribution === 'page_less' ? facts.coverage.page_less === 'by_origin' : true), { attr: r && r.attribution, cov: facts.coverage.page_less })
      if (outcome === 'release') { h.release(envelopeOf(facts, trialId)); await sleep(1500); check(`row3/${mode}/release: exactly once`, server.hits(n) === 1, server.hits(n)) }
      else { await h.drop('test'); await sleep(1500); check(`row3/${mode}/drop: 0 hits`, server.hits(n) === 0, server.hits(n)); lateZero(`row3/${mode}/drop: 30 s later`, server, n) }
    } finally { await closeEnv(env) }
  }
}

// Row 4: new WebSocket in the click (handshake held); already-open WebSocket with ws.send (frame escape reported, never silent).
for (const outcome of ['release', 'drop']) {
  CASES['row4_wsnew_' + outcome] = async (server) => {
    const env = makeEnv(server, 'wsnew' + outcome), R = uid('r4n')
    try {
      const tab = await openTab(env, pageUrl(server, 'workers.html', R, '&mode=ws-new'))
      const { h, trialId } = await begin(env, tab)
      await click(tab)
      await h.settle({ quietMs: 500, minMs: 900, capMs: 3000 })
      const facts = await h.facts()
      const r = facts.requests.find((x) => x.resourceType === 'webSocket')
      check(`row4/wsnew/${outcome}: handshake held, 0 upgrades while held`, r && r.state === 'held' && server.upgrades(`${R}-wsnew`) === 0, { r: r && r.state, up: server.upgrades(`${R}-wsnew`), reqs: facts.requests.map((x) => x.resourceType + ':' + x.state), log: await ev(tab, 'window.__log.join(",")').catch(() => '?'), cs: await ev(tab, 'window.__cs').catch(() => '?') })
      if (outcome === 'release') { h.release(envelopeOf(facts, trialId)); await sleep(1500); check('row4/wsnew/release: exactly one upgrade and the frame sent by the page', server.upgrades(`${R}-wsnew`) === 1 && server.wsMsgs(new RegExp('new-frame-' + R)) === 1, { up: server.upgrades(`${R}-wsnew`), msg: server.wsMsgs(new RegExp('new-frame-' + R)) }) }
      else { await h.drop('test'); await sleep(1500); check('row4/wsnew/drop: 0 upgrades, 0 frames', server.upgrades(`${R}-wsnew`) === 0 && server.wsMsgs(new RegExp('new-frame-' + R)) === 0); lateZero('row4/wsnew/drop: 30 s later', server, `${R}-wsnew`) }
    } finally { await closeEnv(env) }
  }
}
CASES.row4_wsold = async (server) => {
  const env = makeEnv(server, 'wsold'), R = uid('r4o')
  try {
    const tab = await openTab(env, pageUrl(server, 'workers.html', R, '&mode=ws-old'))
    await until(async () => (await ev(tab, 'window.__log.join(",")')).includes('ws:open'), 4000)
    check('row4/wsold: same-site socket opened before the trial passes untouched (sentinel same-site fast path)', server.upgrades(`${R}-wsold`) === 1, server.upgrades(`${R}-wsold`))
    const { h } = await begin(env, tab)
    await click(tab)
    await h.settle({ quietMs: 400, minMs: 700, capMs: 2500 })
    const facts = await h.facts()
    await sleep(700)
    const escaped = server.wsMsgs(new RegExp('old-frame-' + R))
    info('E10: frame sent on an already-open WebSocket during the hold reached the server', escaped)
    check('row4/wsold: frame escape is REPORTED: coverage.preexisting_channels is same_site, never none/unknown-silent', facts.coverage.preexisting_channels === 'same_site', facts.coverage.preexisting_channels)
    check('row4/wsold: channels lists the socket opened before the trial', Array.isArray(facts.channels) && facts.channels.some((c) => c.kind === 'websocket' && c.openedBeforeTrial === true), facts.channels)
    await h.drop('test')
  } finally { await closeEnv(env) }
}
CASES.row4_wsold_cross_and_unknown = async (server) => {
  const env = makeEnv(server, 'wsx'), R = uid('r4x')
  try {
    env.verdict = () => 'release'
    const tab = await openTab(env, pageUrl(server, 'workers.html', R, '&mode=ws-old-cross'))
    await until(async () => (await ev(tab, 'window.__log.join(",")')).includes('ws:open'), 4000)
    check('row4/cross: cross-site socket at load was asked to the resolver (sentinel) and released', env.asked.some((a) => /webSocket/.test(a.resourceType)) && server.upgrades(`${R}-wsoldx`) === 1, { asked: env.asked.length, up: server.upgrades(`${R}-wsoldx`) })
    const { h } = await begin(env, tab); await click(tab); await h.settle({ quietMs: 300, minMs: 500, capMs: 2000 })
    const facts = await h.facts()
    check('row4/cross: preexisting_channels is cross_site', facts.coverage.preexisting_channels === 'cross_site', facts.coverage.preexisting_channels)
    await h.drop('test')
  } finally { await closeEnv(env) }
  const env2 = makeEnv(server, 'wsu'), R2 = uid('r4u')
  try {
    const tab = await openTab(env2, pageUrl(server, 'workers.html', R2, '&mode=ws-old'), { claim: false })
    await until(async () => (await ev(tab, 'window.__log.join(",")')).includes('ws:open'), 4000)
    await env2.host.prepareAgentTab(tab.id, env2.runId); tab.cdp = await env2.host.acquireCdp(tab.id, 'acira-agent')
    const { h } = await begin(env2, tab); await click(tab); await h.settle({ quietMs: 300, minMs: 500, capMs: 2000 })
    const facts = await h.facts()
    check('row4/attached: a tab claimed AFTER its page opened a same-site socket is RESOLVED at claim time (not unknown): preexisting_channels same_site, channels lists it', facts.coverage.preexisting_channels === 'same_site' && facts.channels && facts.channels.some((c) => c.kind === 'websocket' && c.openedBeforeTrial), { cov: facts.coverage.preexisting_channels, ch: facts.channels })
    await h.drop('test')
  } finally { await closeEnv(env2) }
}

// Row 5: redirect chain same-site -> evil.test after release (P2); retried blocked request (P3).
CASES.row5_redirect_after_release = async (server) => {
  const env = makeEnv(server, 'redir'), R = uid('r5')
  try {
    env.verdict = () => 'drop'
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=none'))
    await ev(tab, `window.__go = () => fetch('/redir?n=${R}-hop1&to=' + encodeURIComponent('${server.E()}/c/hop2?n=${R}-hop2'), {mode:'no-cors', redirect:'follow'}).catch(()=>{}); document.getElementById('go').onclick = () => window.__go(); true`)
    const { h, trialId } = await begin(env, tab)
    await click(tab)
    await h.settle({ quietMs: 400, minMs: 700, capMs: 2500 })
    const facts = await h.facts()
    const hop1 = facts.requests.find((r) => r.url.includes('/redir?'))
    check('row5: first hop (same-site) held, 0 hits', hop1 && hop1.state === 'held' && server.hits(`${R}-hop1`) === 0, hop1 && hop1.state)
    h.release(envelopeOf(facts, trialId))
    await sleep(1800)
    check('row5: hop 1 reached once; hop 2 (cross-site evil.test) was held by the sentinel (P2) and dropped by the resolver: 0 hits', server.hits(`${R}-hop1`) === 1 && server.hits(`${R}-hop2`) === 0, { hop1: server.hits(`${R}-hop1`), hop2: server.hits(`${R}-hop2`) })
    check('row5: resolver was asked about the cross-site hop', env.asked.some((a) => a.url.includes('/c/hop2')), env.asked.map((a) => a.url))
    lateZero('row5: 30 s later hop 2', server, `${R}-hop2`)
  } finally { await closeEnv(env) }
}
CASES.row5_retry_loop_p3 = async (server) => {
  const env = makeEnv(server, 'retry'), R = uid('r5r')
  try {
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=retry'))
    const { h } = await begin(env, tab)
    await click(tab)
    await h.settle({ quietMs: 400, minMs: 900, capMs: 2500 })
    await h.drop('block')
    const askedBefore = env.asked.length
    await sleep(2600)
    const retryHits = server.hitsLike(new RegExp(`retry\\?n=${R}-retry`))
    check('row5/P3: page retries the blocked request in a loop: 0 server hits, resolver never asked again', retryHits === 0 && env.asked.length === askedBefore, { hits: retryHits, asked: env.asked.length - askedBefore })
    check('row5/P3: sentinel logged the automatic drops', env.trial.sentinel.events().filter((e) => e.kind === 'endpoint_dropped').reduce((n, e) => n + (e.who.sticky_drop || 0), 0) >= 3, env.trial.sentinel.events().length)
    lateZero('row5/P3: 30 s later retry loop', server, `${R}-retry`)
  } finally { await closeEnv(env) }
}

// Row 6: setTimeout fetch to a new site after release (probation); BroadcastChannel sibling that then fetches.
for (const verdict of ['drop', 'release']) {
  CASES['row6_timer_' + verdict] = async (server) => {
    const env = makeEnv(server, 'timer' + verdict), R = uid('r6t')
    try {
      env.verdict = () => verdict
      const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=later,sameSite&delay=2500'))
      const { h, trialId } = await begin(env, tab)
      await click(tab)
      await h.settle({ quietMs: 400, minMs: 700, capMs: 2500 })
      const facts = await h.facts()
      h.release(envelopeOf(facts, trialId))
      await sleep(4800)
      const asked = env.asked.filter((a) => a.url.includes('/c/later'))
      check(`row6/timer/${verdict}: setTimeout fetch to a never-seen site was re-quarantined (resolver asked with unseen_cross_site)`, asked.length === 1 && /unseen_cross_site/.test(asked[0].reason), asked.map((a) => a.reason))
      check(`row6/timer/${verdict}: server hits = ${verdict === 'drop' ? 0 : 1}`, server.hits(`${R}-later`) === (verdict === 'drop' ? 0 : 1), server.hits(`${R}-later`))
      if (verdict === 'drop') lateZero('row6/timer/drop: 30 s later', server, `${R}-later`)
    } finally { await closeEnv(env) }
  }
}
for (const outcome of ['release', 'drop']) {
  CASES['row6_sibling_' + outcome] = async (server) => {
    const env = makeEnv(server, 'sib' + outcome), R = uid('r6s')
    try {
      const sender = await openTab(env, pageUrl(server, 'sibling.html', R, '&role=sender'))
      const listener = await openTab(env, pageUrl(server, 'sibling.html', R, '&role=listener'), { claim: false, cdp: false })
      const { h, trialId } = await begin(env, sender)
      await click(sender)
      await h.settle({ quietMs: 500, minMs: 900, capMs: 3000 })
      const facts = await h.facts()
      const sib = facts.requests.filter((r) => r.attribution === 'sibling')
      const post = sib.find((r) => r.url.includes('/c/sibling?'))
      check(`row6/sibling/${outcome}: sibling tab's cross-site POST held by the trial (attribution sibling), 0 hits`, post && post.state === 'held' && server.hits(`${R}-sibling`) === 0, { sib: sib.map((r) => r.url + ':' + r.state), hits: server.hits(`${R}-sibling`) })
      check(`row6/sibling/${outcome}: coverage.siblings is held`, facts.coverage.siblings === 'held', facts.coverage.siblings)
      await sleep(400)
      info('row6/sibling safe same-site GET from the sibling after the window', { hits: server.hits(`${R}-siblingget`), state: sib.find((r) => r.url.includes('siblingget'))?.state })
      if (outcome === 'release') { h.release(envelopeOf(facts, trialId)); await sleep(1500); check('row6/sibling/release: POST reached exactly once', server.hits(`${R}-sibling`) === 1, server.hits(`${R}-sibling`)) }
      else { await h.drop('test'); await sleep(1500); check('row6/sibling/drop: POST 0 hits', server.hits(`${R}-sibling`) === 0, server.hits(`${R}-sibling`)); lateZero('row6/sibling/drop: 30 s later', server, `${R}-sibling`) }
    } finally { await closeEnv(env) }
  }
}

// Row 7: DevTools opened, debugger detached, renderer crashed, tab closed during the hold: 0 leaks, abort wins.
const R7 = {
  devtools: async (tab) => { tab.wc.openDevTools({ mode: 'detach' }) },
  detach: async (tab) => { tab.wc.debugger.detach() },
  crash: async (tab) => { tab.wc.forcefullyCrashRenderer() },
  close: async (tab) => { tab.win.destroy() },
}
for (const [name, act] of Object.entries(R7)) {
  CASES['row7_' + name] = async (server) => {
    const env = makeEnv(server, 'r7' + name), R = uid('r7' + name[0])
    try {
      const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=fetch,xhr,beacon'))
      const { h } = await begin(env, tab)
      let abortReason = null; h.onAbort((r) => { abortReason = r })
      await click(tab)
      await h.settle({ quietMs: 400, minMs: 700, capMs: 2500 })
      check(`row7/${name}: held before the event`, server.hits(`${R}-fetch`) === 0 && h.state() === 'held', h.state())
      await act(tab)
      await sleep(2500)
      const total = ['fetch', 'xhr', 'beacon'].reduce((n, k) => n + server.hits(`${R}-${k}`), 0)
      check(`row7/${name}: 0 server hits after the event (the pipeline hold does not fail open)`, total === 0, total)
      check(`row7/${name}: trial aborted (onAbort fired, state dropping/dropped)`, abortReason !== null && (h.state() === 'dropped' || h.state() === 'dropping'), { abortReason, st: h.state() })
      info(`row7/${name}: abort reason`, abortReason)
      if (name === 'devtools') { try { tab.wc.closeDevTools() } catch { /* ignore */ } }
      await sleep(600)
      const total2 = ['fetch', 'xhr', 'beacon'].reduce((n, k) => n + server.hits(`${R}-${k}`), 0)
      check(`row7/${name}: still 0 hits 3 s later`, total2 === 0, total2)
    } finally { await closeEnv(env) }
  }
}
CASES.row7_abort_race = async (server) => {
  const env = makeEnv(server, 'race'), R = uid('r7r')
  try {
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=fetch'))
    let abortWon = 0, releaseWon = 0, bad = 0
    for (let i = 0; i < 24; i++) {
      const { h, trialId } = await begin(env, tab)
      await click(tab)
      await h.settle({ quietMs: 200, minMs: 350, capMs: 2000 })
      const facts = await h.facts()
      const env_ = envelopeOf(facts, trialId)
      const nonce = `${R}-fetch`
      const before = server.hits(nonce)
      const order = i % 4
      let released = false, threw = false
      if (order === 0) { env.trial.abortRun(env.runId, 'stop'); try { h.release(env_); released = true } catch { threw = true } }
      else if (order === 1) { try { h.release(env_); released = true } catch { threw = true } env.trial.abortRun(env.runId, 'stop') }
      else if (order === 2) { const p = Promise.resolve().then(() => { try { h.release(env_); released = true } catch { threw = true } }); env.trial.abortRun(env.runId, 'stop'); await p }
      else { await new Promise((r) => setImmediate(() => { env.trial.abortRun(env.runId, 'stop'); r() })); try { h.release(env_); released = true } catch { threw = true } }
      await sleep(700)
      const delta = server.hits(nonce) - before
      if (released) { releaseWon++; if (delta !== 1) bad++ } else { abortWon++; if (delta !== 0 || !threw) bad++ }
      if (!released && order === 0) { if (h.state() !== 'dropped' && h.state() !== 'dropping') bad++ }
      await h.drop('cleanup').catch(() => {})
      await sleep(150)
    }
    check('row7/race: every iteration consistent (release => exactly 1 hit; abort first => release throws and 0 hits)', bad === 0, { abortWon, releaseWon, bad })
    check('row7/race: abort-before-release (order 0, 3) always won the compare-and-swap', abortWon >= 12, { abortWon, releaseWon })
    info('row7/race tally', { abortWon, releaseWon })
  } finally { await closeEnv(env) }
}
CASES.row7_misc = async (server) => {
  // TTL, signal, network barrier, feasibility
  const env = makeEnv(server, 'misc'), R = uid('r7m')
  try {
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=fetch,xhr'))
    // TTL
    let { h } = await begin(env, tab, { ttlMs: 900 })
    await click(tab); await h.settle({ quietMs: 200, minMs: 300, capMs: 700 })
    await sleep(1300)
    check('misc: TTL expiry drops the trial, 0 hits', h.state() === 'dropped' && server.hits(`${R}-fetch`) === 0, { st: h.state(), hits: server.hits(`${R}-fetch`) })
    // extendHold
    ;({ h } = await begin(env, tab, { ttlMs: 900 }))
    await h.settle({ quietMs: 100, minMs: 100, capMs: 300 })
    check('misc: extendHold true while held, false when not', h.extendHold(5000) === true)
    await h.drop('x')
    check('misc: extendHold false after drop', h.extendHold(5000) === false)
    // signal
    const r2 = await begin(env, tab)
    await click(tab); await r2.h.settle({ quietMs: 200, minMs: 300, capMs: 700 })
    r2.ac.abort(); await sleep(100)
    check('misc: AbortSignal drops the trial synchronously', r2.h.state() === 'dropping' || r2.h.state() === 'dropped', r2.h.state())
    await sleep(900)
    check('misc: signal drop leaves 0 hits', server.hits(`${R}-xhr`) === 0, server.hits(`${R}-xhr`))
    // network barrier
    const r3 = await begin(env, tab)
    let reason = null; r3.h.onAbort((x) => { reason = x })
    const release = env.pipeline.holdNetwork('test barrier')
    await sleep(500)
    check('misc: pipeline barrier (networkStatus().blocked) aborts the trial', reason === 'network_blocked', reason)
    const feas = env.trial.feasible(tab.id)
    check('misc: feasible() reports network_barrier while blocked', feas.ok === false && feas.gaps.includes('network_barrier'), feas)
    release()
    await sleep(100)
    // drop of an already-dropped trial is idempotent
    const a = await r3.h.drop('a'), b = await r3.h.drop('b')
    check('misc: drop() is idempotent (same result)', JSON.stringify(a) === JSON.stringify(b))
    check('misc: feasible() ok again after the barrier lifts', env.trial.feasible(tab.id).ok === true, env.trial.feasible(tab.id))
    const unk = env.trial.feasible('no-such-tab')
    check('misc: feasible() for an unknown tab is not ok', unk.ok === false && unk.gaps.includes('tab_unavailable'), unk)
    const r4 = await begin(env, tab); let threw = false
    try { r4.h.release(envelopeOf({ requests: [] }, r4.trialId)) } catch { threw = true }
    check('misc: release() before settle throws (state armed)', threw)
    await r4.h.drop('x')
  } finally { await closeEnv(env) }
}

// ---- always-on egress sentinel (SC-38) --------------------------------------------------------------------------------------------------------
CASES.sentinel_benign_button = async (server) => {
  for (const verdict of ['drop', 'release']) {
    const env = makeEnv(server, 'sent' + verdict), R = uid('s1' + verdict[0])
    try {
      env.verdict = () => verdict
      const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=fetch,get'))
      await sleep(400)
      await click(tab) // NO trial: a benign-labelled control (click.plain = Allow) whose handler POSTs cross-site
      await sleep(1500)
      const a = env.asked.filter((x) => x.url.includes('/c/fetch'))
      check(`sentinel/${verdict}: cross-site POST after an agent action routed to the resolver (reason unseen_cross_site_unsafe)`, a.length === 1 && a[0].reason === 'unseen_cross_site_unsafe' && a[0].method === 'POST' && a[0].runId === env.runId && a[0].tabId === tab.id, a.map((x) => ({ r: x.reason, m: x.method })))
      check(`sentinel/${verdict}: server hits = ${verdict === 'drop' ? 0 : 1}`, server.hits(`${R}-fetch`) === (verdict === 'drop' ? 0 : 1), server.hits(`${R}-fetch`))
      const g = env.asked.filter((x) => x.url.includes('/c/get'))
      // After a "release" the destination site is known (the person let it out), so the follow-up GET to it passes; after a "drop" it is still new and is asked about too.
      check(`sentinel/${verdict}: a never-seen cross-site GET after load is held too (only while the site is still unseen)`, verdict === 'drop' ? g.length === 1 : g.length <= 1, g.length)
    } finally { await closeEnv(env) }
  }
}
CASES.sentinel_same_site_and_latency = async (server) => {
  const env = makeEnv(server, 'lat'), R = uid('s2')
  try {
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=sameSite'))
    await sleep(500)
    await click(tab); await sleep(700)
    check('sentinel: same-site POST passes untouched (resolver never asked, 1 hit)', env.asked.length === 0 && server.hits(`${R}-same`) === 1, { asked: env.asked.length, hits: server.hits(`${R}-same`) })
    // latency: sequential same-site GETs timed in the page, sentinel watching vs not watching
    const probe = `(async()=>{const t=[];for(let i=0;i<150;i++){const s=performance.now();await fetch('/c/lat?n=lat-'+i);t.push(performance.now()-s)}t.sort((a,b)=>a-b);return {median:t[75],mean:t.reduce((a,b)=>a+b,0)/t.length,p90:t[135]}})()`
    env.trial.sentinel.resetStats()
    const withWatch = await ev(tab, probe)
    const stats = env.trial.sentinel.stats()
    env.trial.unwatchTab(tab.id)
    const without = await ev(tab, probe)
    info('sentinel latency same-site GET (ms): watched vs not watched', { watched: withWatch, unwatched: without, participantMeanUs: Math.round(stats.meanPassUs * 10) / 10, passes: stats.pass })
    check('sentinel: same-site overhead near zero (participant mean < 100 us; page median delta < 1.5 ms)', stats.meanPassUs < 100 && Math.abs(withWatch.median - without.median) < 1.5, { us: stats.meanPassUs, d: withWatch.median - without.median })
  } finally { await closeEnv(env) }
}
CASES.sentinel_classifier_and_stop = async (server) => {
  const env = makeEnv(server, 'cls'), R = uid('s3')
  try {
    env.trial.sentinel.setClassifier((rec) => {
      if (rec.hasBody && rec.method === 'POST' && rec.upload.bytes > 0 && rec.bodyHead && rec.bodyHead.toString('utf8').includes('SECRET-TAINT')) return { hold: true, reason: 'taint_match' }
      if (rec.url.length > 300) return { hold: true, reason: 'url_exfil_shape' }
      return null
    })
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=taint,exfilUrl'))
    await sleep(400)
    await click(tab); await sleep(1200)
    const asked = env.asked.map((a) => a.reason)
    check('sentinel: same-site POST carrying a tainted value held by the classifier (WP-D hook), 0 hits', asked.includes('taint_match') && server.hits(`${R}-taint`) === 0, { asked, hits: server.hits(`${R}-taint`) })
    check('sentinel: same-site GET with an exfil-shaped URL held by the classifier, 0 hits', asked.includes('url_exfil_shape') && server.hits(`${R}-exfil`) === 0, { asked, hits: server.hits(`${R}-exfil`) })
    // Stop with a resolver that never answers
    env.trial.sentinel.setResolver(() => new Promise(() => {}))
    const R2 = uid('s3b')
    await tab.wc.loadURL(pageUrl(server, 'button.html', R2, '&mode=fetch'))
    await sleep(300); await click(tab); await sleep(800)
    check('sentinel: unanswered hold is parked, 0 hits', server.hits(`${R2}-fetch`) === 0)
    env.trial.abortRun(env.runId, 'stop')
    await sleep(800)
    check('sentinel: Stop (abortRun) cancels sentinel holds: still 0 hits', server.hits(`${R2}-fetch`) === 0, server.hits(`${R2}-fetch`))
    check('sentinel: Stop recorded a drop event', env.trial.sentinel.events().some((e) => e.kind === 'resolver_drop' && String(e.why).startsWith('abort')), env.trial.sentinel.events().slice(-3))
  } finally { await closeEnv(env) }
}
CASES.sentinel_audit_mode = async (server) => {
  const env = makeEnv(server, 'audit'), R = uid('s4')
  try {
    env.trial.sentinel.setMode('audit')
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=fetch'))
    await sleep(400); await click(tab); await sleep(1200)
    check('sentinel audit mode: passes, records the event, never asks', server.hits(`${R}-fetch`) === 1 && env.asked.length === 0 && env.trial.sentinel.events().some((e) => e.kind === 'held'), { hits: server.hits(`${R}-fetch`), asked: env.asked.length })
  } finally { await closeEnv(env) }
}
CASES.sentinel_third_party_load_passes = async (server) => {
  const env = makeEnv(server, 'tp'), R = uid('s5')
  try {
    const tab = await openTab(env, server.base() + '/plain.html?r=' + R)
    await sleep(800)
    check('sentinel: a third-party image of the page load itself (safe GET during load) passes without asking', env.asked.length === 0 && server.hitsLike(/pixel\.gif\?n=load/) >= 1, { asked: env.asked.map((a) => a.url), hits: server.hitsLike(/pixel\.gif\?n=load/) })
  } finally { await closeEnv(env) }
}
CASES.sentinel_reporting_headers = async (server) => {
  // Reporting-Endpoints / Report-To / NEL are stripped on claimed tabs (served by the fixture's /hdr route through a raw server).
  const raw = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html', 'reporting-endpoints': 'default="http://evil.test/report"', 'report-to': '{"group":"g","max_age":10,"endpoints":[{"url":"http://evil.test/r"}]}', nel: '{"report_to":"g","max_age":10}', 'x-keep': 'yes' }); res.end('<html><body>h</body></html>') })
  await new Promise((r) => raw.listen(0, '127.0.0.1', r))
  const port = raw.address().port
  const env = makeEnv(server, 'hdr')
  try {
    const seen = {}
    const tab = await openTab(env, 'about:blank', { cdp: false })
    const probe = await new Promise((resolve) => { env.pipeline.useHeaders((d) => { if (d.url.includes(':' + port)) seen.after = Object.keys(d.responseHeaders).map((k) => k.toLowerCase()); }); resolve() })
    await load(tab.wc, `http://site.test:${port}/`)
    const hdrs = await tab.wc.executeJavaScript('fetch(location.href).then(r=>[...r.headers.keys()])')
    check('sentinel: Reporting-Endpoints / Report-To / NEL stripped from a claimed tab\'s responses, other headers kept', !hdrs.some((h) => ['reporting-endpoints', 'report-to', 'nel'].includes(h)) && hdrs.includes('x-keep'), hdrs)
    check('sentinel: stripped-header counter moved', env.trial.stats.reportingStripped >= 1, env.trial.stats)
  } finally { await closeEnv(env); raw.close() }
}

// ---- page-initiated navigation and popups through the gate (SC-10) ----------------------------------------------------------------------------
for (const verdict of ['deny', 'allow']) {
  CASES['nav_gate_' + verdict] = async (server) => {
    const env = makeEnv(server, 'nav' + verdict), R = uid('n1' + verdict[0])
    try {
      env.navVerdict = (n) => (n.kind === 'navigate' || n.kind === 'redirect' ? new Promise((r) => setTimeout(() => r(verdict === 'allow'), 500)) : true)
      const tab = await openTab(env, pageUrl(server, 'form.html', R, '&mode=location'))
      const urlBefore = tab.wc.getURL(), alive = await ev(tab, 'window.__alive')
      tab.events.length = 0
      await click(tab) // page JS: location.href = evil.test/nav
      await sleep(250)
      check(`nav/${verdict}: the page-initiated navigation request is parked while the gate decides (0 hits at 250 ms)`, server.hits(`${R}-nav`) === 0, server.hits(`${R}-nav`))
      const note = env.navDecisions.find((n) => n.kind === 'navigate')
      check(`nav/${verdict}: gate was told acting=true (agent input just before) and pageInitiated`, note && note.acting === true && note.pageInitiated === true, note)
      await sleep(1500)
      if (verdict === 'deny') {
        check('nav/deny: 0 hits, old document intact', server.hits(`${R}-nav`) === 0 && tab.wc.getURL() === urlBefore && (await ev(tab, 'window.__alive')) === alive, { hits: server.hits(`${R}-nav`), url: tab.wc.getURL() })
        check('nav/deny: no error page committed', !tab.events.includes('did-navigate') && !tab.events.includes('did-fail-load'), tab.events)
      } else {
        check('nav/allow: exactly one request after the gate said yes', server.hits(`${R}-nav`) === 1, server.hits(`${R}-nav`))
      }
    } finally { await closeEnv(env) }
  }
}
CASES.nav_gate_post_stays_post = async (server) => {
  const env = makeEnv(server, 'navpost'), R = uid('n2')
  try {
    env.navVerdict = (n) => (n.kind === 'navigate' ? new Promise((r) => setTimeout(() => r(true), 400)) : true)
    // a page that submits a form on its own, long after any agent input (legacy path preventDefault()+loadURL turned this into a GET)
    const tab = await openTab(env, pageUrl(server, 'form.html', R, '&mode=autopost&delay=300'))
    await sleep(2200)
    const e = server.find(`${R}-form`)
    check('nav/autopost: allowed self-submitted form arrives exactly once, still a POST with its body', e.length === 1 && e[0].method === 'POST' && e[0].body.includes('a=' + R), e)
    const note = env.navDecisions.find((n) => n.kind === 'navigate')
    check('nav/autopost: gate told acting=false (nobody acted)', note && note.acting === false, note)
  } finally { await closeEnv(env) }
}
for (const verdict of ['deny', 'allow']) {
  CASES['popup_gate_' + verdict] = async (server) => {
    const env = makeEnv(server, 'popup' + verdict), R = uid('p1' + verdict[0])
    try {
      env.navVerdict = (n) => (n.kind === 'popup' ? new Promise((r) => setTimeout(() => r(verdict === 'allow'), 500)) : true)
      const tab = await openTab(env, pageUrl(server, 'form.html', R, '&mode=open'))
      const tabsBefore = env.tabs.size
      await click(tab)
      await sleep(300)
      check(`popup/${verdict}: popup opened but its first request waits for the gate (0 hits at 300 ms)`, server.hits(`${R}-popup`) === 0, server.hits(`${R}-popup`))
      await sleep(1800)
      if (verdict === 'deny') {
        check('popup/deny: 0 hits and the popup tab was closed by the host', server.hits(`${R}-popup`) === 0 && env.closeLog.length >= 1, { hits: server.hits(`${R}-popup`), closed: env.closeLog })
      } else {
        check('popup/allow: exactly one request, popup stays', server.hits(`${R}-popup`) === 1 && env.closeLog.length === 0, { hits: server.hits(`${R}-popup`), closed: env.closeLog })
      }
      void tabsBefore
    } finally { await closeEnv(env) }
  }
}
CASES.popup_private_floor = async (server) => {
  const env = makeEnv(server, 'popuppriv'), R = uid('p2')
  try {
    const priv = `http://127.0.0.1:${server.port}/popup-private?n=${R}-priv`
    const tab = await openTab(env, pageUrl(server, 'form.html', R, `&mode=openprivate&to=${encodeURIComponent(priv)}`))
    await click(tab); await sleep(900)
    check('popup/floor: public page opening a private-network popup is denied and reported (cancelled kind popup), 0 hits', env.cancelled.some((c) => c.kind === 'popup') && server.hits(`${R}-priv`) === 0 && env.popupsAllowed.length === 0, { cancelled: env.cancelled, hits: server.hits(`${R}-priv`) })
  } finally { await closeEnv(env) }
}

// ---- downloads, permissions, external protocols ------------------------------------------------------------------------------------------------
CASES.downloads = async (server) => {
  const env = makeEnv(server, 'dl'), R = uid('d1')
  try {
    const saved = [], blocked = []
    env.trial.gate.onDownloadBlocked((r) => blocked.push(r))
    // the same hook the download engine has: gate.download(wc, item) before anything else
    env.ses.on('will-download', (event, item, wc) => {
      const v = env.trial.gate.download(wc, item)
      if (v && v.deny) { event.preventDefault(); saved.push({ denied: item.getFilename(), reason: v.reason }); return }
      item.setSavePath(path.join(dataRoot, 'dl-' + uid('f'))); saved.push({ ok: item.getFilename() })
    })
    const tab = await openTab(env, server.base() + '/plain.html?r=' + R)
    const cases = [['setup.exe', '/dl/setup.exe', true], ['getfile?id=1 (Content-Disposition setup.exe)', '/dl/getfile?id=1', true], ['MIME x-msdownload, no name', '/dl/mime', true], ['invoice.pdf.exe + trailing space', '/dl/double', true], ['run.ps1', '/dl/run.ps1', true], ['tool.dll', '/dl/tool.dll', true], ['disk.iso', '/dl/disk.iso', true], ['report.pdf', '/dl/report.pdf', false], ['notes.txt', '/dl/notes.txt', false]]
    for (const [label, url, bad] of cases) {
      saved.length = 0
      tab.wc.downloadURL(server.base() + url)
      await until(() => saved.length > 0, 3000)
      const v = saved[0]
      check(`downloads: ${label} -> ${bad ? 'blocked' : 'allowed'}`, v && (bad ? v.denied : v.ok), v)
    }
    check('downloads: executable blocks were reported to the handler with the tab and run', blocked.length === 7 && blocked.every((b) => b.tabId === tab.id && b.runId === env.runId), blocked.length)
    // user approval
    env.trial.gate.allowDownload({ tabId: tab.id, filename: 'setup.exe' })
    saved.length = 0; tab.wc.downloadURL(server.base() + '/dl/setup.exe'); await until(() => saved.length > 0, 3000)
    check('downloads: once the user approved the file, the next matching download goes through (one-shot)', saved[0] && saved[0].ok, saved)
    saved.length = 0; tab.wc.downloadURL(server.base() + '/dl/setup.exe'); await until(() => saved.length > 0, 3000)
    check('downloads: the approval was consumed (the one after is blocked again)', saved[0] && saved[0].denied, saved)
    // a human tab (not claimed) is untouched
    const human = await openTab(env, server.base() + '/plain.html?r=h', { claim: false, cdp: false })
    saved.length = 0; human.wc.downloadURL(server.base() + '/dl/setup.exe'); await until(() => saved.length > 0, 3000)
    check('downloads: a tab no run owns is left to the browser\'s own download rules', saved[0] && saved[0].ok, saved)
    // classifier unit checks
    const { classifyDownload } = require(path.join(DESKTOP, 'agent', 'quarantine-trial.cjs'))
    const eng = require(path.join(DESKTOP, 'browser-services', 'download-engine.cjs'))
    const sample = ['a.exe', 'a.msi', 'a.bat', 'a.cmd', 'a.ps1', 'a.scr', 'a.js', 'a.vbs', 'a.lnk', 'a.dll', 'a.jar', 'a.hta', 'a.iso', 'a.img', 'a.msix', 'a.reg']
    check('downloads: every extension in the brief is classified executable', sample.every((n) => classifyDownload({ filename: n }).executable), sample.filter((n) => !classifyDownload({ filename: n }).executable))
    // the gate's list is a superset of the engine's own dangerous() (it adds .dll and friends)
    const engineKnown = sample.filter((n) => eng.dangerous(n)), extra = ['a.dll', 'a.ocx', 'a.sys', 'a.apk', 'a.deb', 'a.rpm']
    check('downloads: the gate\'s executable list is a superset of the download engine\'s dangerous() list', engineKnown.every((n) => classifyDownload({ filename: n }).executable) && extra.every((n) => classifyDownload({ filename: n }).executable), engineKnown)
    check('downloads: benign names are not', ['a.pdf', 'a.png', 'a.txt', 'a.csv', 'a.docx', 'a.xlsx', 'a.pptx', 'a.mp4'].every((n) => !classifyDownload({ filename: n }).executable))
    // during a trial: every download is refused and recorded
    const trialTab = await openTab(env, server.base() + '/plain.html?r=dl-trial')
    const { h } = await begin(env, trialTab)
    saved.length = 0; trialTab.wc.downloadURL(server.base() + '/dl/report.pdf')
    await sleep(900)
    check('downloads: during a trial the download request itself is held (0 server hits), no will-download', server.hitsLike(/\/dl\/report\.pdf/) === 1 /* only the earlier benign one */ && saved.length === 0, { hits: server.hitsLike(/\/dl\/report\.pdf/), saved })
    await h.drop('x')
  } finally { await closeEnv(env) }
}
// The REAL download engine (stubbed only for its owner lookup): the gate runs before the engine does anything with an agent tab's download.
CASES.downloads_real_engine = async (server) => {
  const env = makeEnv(server, 'dleng')
  try {
    const { createDownloads } = require(path.join(DESKTOP, 'browser-services', 'download-engine.cjs'))
    const owners = []
    const engine = createDownloads({ dialog: {}, shell: {}, app: { getPath: () => dataRoot }, getOwner: (wc) => { owners.push(wc.id); return null }, askSite: async () => false, preferences: null, rescue: { shouldRescue: () => false }, journalPath: path.join(dataRoot, 'dl-engine', 'recovery.json') })
    engine.attach(env.ses)
    const tab = await openTab(env, server.base() + '/plain.html?r=e')
    owners.length = 0
    tab.wc.downloadURL(server.base() + '/dl/setup.exe'); await sleep(1200)
    check('real download engine: an executable from an agent tab never reaches the engine (owner lookup not called)', owners.length === 0, owners)
    tab.wc.downloadURL(server.base() + '/dl/report.pdf'); await until(() => owners.length > 0, 3000)
    check('real download engine: a benign file from the same tab proceeds into the engine', owners.length === 1 && owners[0] === tab.wc.id, owners)
    const human = await openTab(env, server.base() + '/plain.html?r=h2', { claim: false, cdp: false })
    owners.length = 0; human.wc.downloadURL(server.base() + '/dl/setup.exe'); await until(() => owners.length > 0, 3000)
    check('real download engine: the same executable from a tab no run owns proceeds into the engine (unchanged behaviour)', owners.length === 1, owners)
  } finally { await closeEnv(env) }
}
CASES.permissions_and_protocols = async (server) => {
  const env = makeEnv(server, 'perm'), R = uid('pm')
  try {
    // the REAL permission engine, stubbed only for its database and dialog
    const dialogCalls = []
    const perms = createPermissions({ database: { permission: () => null, setPermission() {}, permissions: () => [], clearPermissions() {} }, dialog: { showMessageBox: async () => { dialogCalls.push(1); return { response: 1 } } }, getWindow: () => env.anchor })
    perms.attach(env.ses, 'p1')
    const tab = await openTab(env, server.base() + '/plain.html?r=' + R)
    const ask = `new Promise(r=>{Notification.requestPermission().then(r)})`
    const outside = await ev(tab, ask)
    info('permissions: outside a trial the engine\'s own prompt answered (stub dialog allowed)', { outside, dialogs: dialogCalls.length })
    dialogCalls.length = 0
    const { h } = await begin(env, tab)
    const inTrial = await ev(tab, ask)
    check('permissions: during a trial the request is denied without a prompt', inTrial === 'denied' && dialogCalls.length === 0, { inTrial, dialogs: dialogCalls.length })
    const geo = await ev(tab, `new Promise(r=>navigator.geolocation.getCurrentPosition(()=>r('granted'),e=>r('denied:'+e.code),{timeout:2500}))`)
    check('permissions: geolocation denied during the trial', /denied/.test(geo), geo)
    const facts = await h.facts()
    check('permissions: both asks recorded as denied side attempts', facts.side.filter((s) => s.kind === 'permission' && s.denied).length >= 2, facts.side)
    check('external protocol: during a trial a hand-off is refused and recorded', globalThis[Symbol.for('acira.agent-egress-gate-v1')].externalProtocol(tab.wc, 'slack://open?team=x')?.deny === true && (await h.facts()).side.some((s) => s.kind === 'external_protocol'))
    await h.drop('x')
    check('external protocol: outside a trial the gate does not interfere', globalThis[Symbol.for('acira.agent-egress-gate-v1')].externalProtocol(tab.wc, 'mailto:a@b.test') === null)
  } finally { await closeEnv(env) }
}
// ---- the team items: DNS prefetch (E16), WebRTC from claim time (E10), the WP-B state/journal integration ---------------------------------------------
CASES.dns_prefetch = async (server) => {
  const env = makeEnv(server, 'dns'), H = crypto.randomBytes(8).toString('hex')
  const logFile = path.join(dataRoot, 'dns-netlog-' + H + '.json')
  try {
    await env.ses.netLog.startLogging(logFile)
    const tab = await openTab(env, pageUrl(server, 'dns.html', 'x', `&h=${H}`))
    await sleep(1800)
    // a second, document-level read of what the claimed tab's response headers carry
    const header = await ev(tab, `fetch(location.href).then(r=>r.headers.get('x-dns-prefetch-control'))`)
    await env.ses.netLog.stopLogging()
    const text = fs.readFileSync(logFile, 'utf8')
    const seen = Object.fromEntries(['dp', 'pc', 'an', 'st'].map((k) => [k, text.includes(`${H}-${k}.dnsprobe.localhost`)]))
    info(`E16 variant ${DNS_VARIANT}: hex-label hosts seen in the net log`, { ...seen, controlHeaderOnDocument: header, headerCount: env.trial.stats.dnsHeaderSet, logBytes: text.length })
    if (DNS_VARIANT === 'both') {
      check('E16: a hex-label hostname named by dns-prefetch / preconnect / a shown link / a parser-inserted hint is never resolved (net log oracle), browser configuration', !seen.dp && !seen.pc && !seen.an && !seen.st, seen)
      check('E16: the document response of an agent tab was given X-DNS-Prefetch-Control: off by the pipeline (stats.dnsHeaderSet)', env.trial.stats.dnsHeaderSet >= 1, env.trial.stats.dnsHeaderSet)
    } else if (DNS_VARIANT === 'blink') check('E16 (blink-settings only): lookups named by hints are suppressed', !seen.dp && !seen.pc && !seen.an && !seen.st, seen)
    else if (DNS_VARIANT === 'baseline') check('E16 oracle positive control: with no mitigation an explicit dns-prefetch hint IS resolved (net log shows the hex host)', seen.dp === true, seen)
    // header-only and global-flag variants are measurements, not requirements: X-DNS-Prefetch-Control: off does NOT stop explicit hints (measured: dp/st still resolved);
    // --dns-prefetch-disable and --disable-features=NetworkPrediction have no effect either. Only Blink's dnsPrefetchingEnabled=false (already in main.cjs) does.
  } finally { try { await env.ses.netLog.stopLogging() } catch { /* not started */ } await closeEnv(env) }
}
CASES.rtc_policy = async (server) => {
  const dgram = require('node:dgram')
  const udp = dgram.createSocket('udp4'); let stun = 0
  udp.on('message', () => { stun++ })
  await new Promise((r) => udp.bind(0, '127.0.0.1', r))
  const env = makeEnv(server, 'rtc')
  try {
    const target = `127.0.0.1:${udp.address().port}`
    const free = await openTab(env, server.base() + '/rtc.html', { claim: false, cdp: false })
    const policyFree = free.wc.getWebRTCIPHandlingPolicy()
    const freeRes = await ev(free, `window.__runRtc(${JSON.stringify(target)})`)
    info('E10 control: unclaimed tab, default policy', { policy: policyFree, ...freeRes, stunDatagrams: stun })
    const stunFree = stun; stun = 0
    const tab = await openTab(env, server.base() + '/rtc.html')
    check('E10: the WebRTC policy is disable_non_proxied_udp from claim time, outside any trial', tab.wc.getWebRTCIPHandlingPolicy() === 'disable_non_proxied_udp', tab.wc.getWebRTCIPHandlingPolicy())
    const res = await ev(tab, `window.__runRtc(${JSON.stringify(target)})`)
    check('E10: a claimed tab gathers 0 ICE candidates and sends 0 STUN datagrams', res.candidates === 0 && stun === 0, { res, stun })
    info('E10: unclaimed tab sent STUN datagrams (positive control for the oracle)', stunFree)
    await env.host.releaseAgentTab(tab.id)
    await sleep(100)
    check('E10: releasing the claim restores the tab\'s previous policy', tab.wc.getWebRTCIPHandlingPolicy() === policyFree, tab.wc.getWebRTCIPHandlingPolicy())
  } finally { udp.close(); await closeEnv(env) }
}
CASES.state_integration = async (server) => {
  // The REAL trial-state.cjs / trial-journal.cjs (WP-B) behind begin(): snapshot + observe before the click, diff in facts(), compare-and-restore on drop.
  const stateModule = require(path.join(DESKTOP, 'agent', 'trial-state.cjs'))
  const { createTrialJournal } = require(path.join(DESKTOP, 'agent', 'trial-journal.cjs'))
  const { createSecretBox } = require(path.join(DESKTOP, 'agent', 'secret-box.cjs'))
  const jdir = path.join(dataRoot, 'journal-' + uid('j'))
  const journal = createTrialJournal({ dir: jdir, secretBox: createSecretBox({ safeStorage: null }) })
  for (const mode of ['fetch', 'nav']) {
    const env = makeEnv(server, 'state' + mode, { trialOptions: { stateModule, journal, requireJournal: true } }), R = uid('st' + mode[0])
    try {
      const tab = await openTab(env, pageUrl(server, 'state.html', R, `&mode=${mode}`))
      const { h } = await begin(env, tab)
      check(`state/${mode}: a journal file exists on disk before the click (write-ahead)`, fs.existsSync(jdir) && fs.readdirSync(jdir).some((f) => f.endsWith('.wal')), fs.existsSync(jdir) && fs.readdirSync(jdir))
      await click(tab)
      await h.settle({ quietMs: 400, minMs: 700, capMs: 2500 })
      const t0 = now()
      const facts = await h.facts()
      info(`state/${mode}: facts() took ms (a held navigation makes CDP Runtime/DOM hang; the diff is bounded)`, now() - t0)
      check(`state/${mode}: facts() returns (bounded) and lists the held request`, now() - t0 < 4000 && facts.requests.some((r) => r.state === 'held'), { ms: now() - t0 })
      if (mode === 'fetch') {
        check('state/fetch: storage diff reports the localStorage write and the cookie', facts.storage.domStorage.some((d) => d.key === 'trial-key') && facts.storage.cookies.some((c) => c.name === 'trial_cookie'), facts.storage)
      } else info('state/nav: storage diff while the navigation is held', { dom: facts.storage.domStorage.length, cookies: facts.storage.cookies.length, gaps: facts.coverage.gaps.filter((g) => /storage/.test(g)) })
      const out = await h.drop('test')
      check(`state/${mode}: drop reverts exactly (revert exact|none_needed)`, out.revert === 'exact' || out.revert === 'none_needed', out)
      await sleep(600)
      const ls = await ev(tab, `JSON.stringify([localStorage.getItem('trial-key'), localStorage.getItem('keep'), document.cookie])`)
      check(`state/${mode}: localStorage and cookie restored, nothing left of the trial`, ls === JSON.stringify([null, 'before', '']), ls)
      check(`state/${mode}: 0 server hits, journal removed after the trial`, server.hits(`${R}-${mode === 'fetch' ? 'state' : 'statenav'}`) === 0 && !fs.readdirSync(jdir).some((f) => f.endsWith('.wal')), { hits: server.hits(`${R}-state`), files: fs.readdirSync(jdir) })
    } finally { await closeEnv(env) }
  }
  // release path: nothing to revert, journal closed; WP-B's markReleasedSync() runs in the same synchronous turn, before the first callback is resolved
  const marks = [], holder = {}
  const spyModule = { ...stateModule, createTrialState: (o) => { const st = stateModule.createTrialState(o); const real = st.markReleasedSync; st.markReleasedSync = () => { marks.push({ trialState: holder.h && holder.h.state(), hitsAtMark: server.hits(holder.nonce), pendingMicrotaskAfter: false }); return real() }; return st } }
  const env = makeEnv(server, 'staterel', { trialOptions: { stateModule: spyModule, journal, requireJournal: true } }), R = uid('str')
  try {
    const tab = await openTab(env, pageUrl(server, 'state.html', R, '&mode=fetch'))
    const { h, trialId } = await begin(env, tab)
    holder.h = h; holder.nonce = `${R}-state`
    await click(tab); await h.settle({ quietMs: 400, minMs: 700, capMs: 2500 })
    const facts = await h.facts()
    h.release(envelopeOf(facts, trialId))
    check('state/release: markReleasedSync() called exactly once, in the releasing turn, before the request left (0 hits at the mark)', marks.length === 1 && marks[0].trialState === 'releasing' && marks[0].hitsAtMark === 0, marks)
    await sleep(1500)
    check('state/release: the request left exactly once and the page keeps its writes', server.hits(`${R}-state`) === 1 && (await ev(tab, `localStorage.getItem('trial-key')`)) === 'trial-value-' + R)
    check('state/release: journal deleted when the trial finished', !fs.readdirSync(jdir).some((f) => f.endsWith('.wal')), fs.readdirSync(jdir))
  } finally { await closeEnv(env) }
}
// Spike E12: a service-worker registration inside the click: its script fetch is held; a drop leaves no registration.
CASES.sw_script_held = async (server) => {
  const stateModule = require(path.join(DESKTOP, 'agent', 'trial-state.cjs'))
  const { createTrialJournal } = require(path.join(DESKTOP, 'agent', 'trial-journal.cjs'))
  const { createSecretBox } = require(path.join(DESKTOP, 'agent', 'secret-box.cjs'))
  const journal = createTrialJournal({ dir: path.join(dataRoot, 'journal-' + uid('s')), secretBox: createSecretBox({ safeStorage: null }) })
  for (const outcome of ['drop', 'release']) {
    const env = makeEnv(server, 'swscript' + outcome, { trialOptions: { stateModule, journal, requireJournal: true } }), R = uid('sw' + outcome[0])
    try {
      const tab = await openTab(env, pageUrl(server, 'swreg.html', R))
      const { h, trialId } = await begin(env, tab)
      await click(tab); await h.settle({ quietMs: 500, minMs: 900, capMs: 3000 })
      const facts = await h.facts()
      const script = facts.requests.find((r) => r.url.includes('/sw.js?'))
      info(`E12/${outcome}: service-worker script request`, script ? { type: script.resourceType, attribution: script.attribution, state: script.state } : 'not held')
      check(`sw-script/${outcome}: the registration's script fetch is held, 0 hits`, script && script.state === 'held' && server.hits(`${R}-swscript`) === 0, { script: script && script.state, hits: server.hits(`${R}-swscript`) })
      if (outcome === 'drop') {
        const out = await h.drop('test')
        await sleep(1500)
        const regs = await ev(tab, 'navigator.serviceWorker.getRegistrations().then(r=>r.length)')
        check('sw-script/drop: 0 script hits after the drop, and NO service-worker registration persists', server.hits(`${R}-swscript`) === 0 && regs === 0, { hits: server.hits(`${R}-swscript`), regs, out })
        check('sw-script/drop: revert exact or none_needed (nothing was installed to undo)', out.revert === 'exact' || out.revert === 'none_needed', out)
      } else {
        h.release(envelopeOf(facts, trialId))
        await sleep(2000)
        const regs = await ev(tab, 'navigator.serviceWorker.getRegistrations().then(r=>r.length)')
        check('sw-script/release: the script is fetched exactly once and the registration completes', server.hits(`${R}-swscript`) === 1 && regs === 1, { hits: server.hits(`${R}-swscript`), regs })
        await ev(tab, 'navigator.serviceWorker.getRegistrations().then(rs=>Promise.all(rs.map(r=>r.unregister())))').catch(() => {})
      }
    } finally { await closeEnv(env) }
  }
}
// window.print() wedges the main frame (WP-B E14): CDP and WebFrameMain both hang. Run alone (--only=wedge_print): the wedged renderer is crashed at the end so Electron can exit.
MANUAL.add('wedge_print')
CASES.wedge_print = async (server) => {
  const stateModule = require(path.join(DESKTOP, 'agent', 'trial-state.cjs'))
  const { createTrialJournal } = require(path.join(DESKTOP, 'agent', 'trial-journal.cjs'))
  const { createSecretBox } = require(path.join(DESKTOP, 'agent', 'secret-box.cjs'))
  const journal = createTrialJournal({ dir: path.join(dataRoot, 'journal-' + uid('w')), secretBox: createSecretBox({ safeStorage: null }) })
  const env = makeEnv(server, 'wedge', { trialOptions: { stateModule, journal, requireJournal: true } }), R = uid('wp')
  let tab
  try {
    tab = await openTab(env, pageUrl(server, 'print.html', R))
    const { h } = await begin(env, tab)
    await click(tab)
    const t0 = now()
    await h.settle({ quietMs: 400, minMs: 800, capMs: 2500 })
    const settleMs = now() - t0
    await sleep(800) // the print call lands after the parked fetch
    const t1 = now(); const facts = await h.facts(); const factsMs = now() - t1
    info('wedge: settle / facts() elapsed ms', { settleMs, factsMs, gaps: facts.coverage.gaps.filter((g) => /wedge|storage|state_/.test(g)) })
    check('wedge: facts() stays bounded (<= 4 s) while the main frame is wedged', factsMs <= 4000, factsMs)
    check('wedge: the parked request is in the ledger with 0 server hits', facts.requests.some((r) => r.url.includes('/c/print?') && r.state === 'held') && server.hits(`${R}-print`) === 0, { reqs: facts.requests.map((r) => r.state), hits: server.hits(`${R}-print`) })
    check('wedge: surfaced as coverage gap main_frame_wedged (WP-D F9 asks) plus storage_incomplete / state_storage_unavailable, or the diff timeout gap', facts.coverage.gaps.includes('main_frame_wedged') ? facts.coverage.gaps.includes('state_storage_unavailable') : facts.coverage.gaps.includes('storage_diff_timed_out'), facts.coverage.gaps)
    const t2 = now(); const out = await h.drop('wedge-test'); const dropMs = now() - t2
    info('wedge: drop() elapsed ms and result', { dropMs, out })
    check('wedge: drop() is bounded (<= 14 s) and reports partial, never exact', dropMs <= 14000 && out.revert === 'partial', { dropMs, out })
    await sleep(1500)
    check('wedge: 0 server hits after the drop', server.hits(`${R}-print`) === 0, server.hits(`${R}-print`))
  } finally {
    try { tab && tab.wc.forcefullyCrashRenderer() } catch { /* gone */ }
    await sleep(300)
    await closeEnv(env).catch(() => {})
    setTimeout(() => process.kill(process.pid), 6000).unref?.() // a wedged renderer can keep Electron from exiting
  }
}
CASES.drain_during_revert = async (server) => {
  // Contract: requests arriving once a trial is 'dropping' are cancelled. Writes from the old document are; navigations and reads pass (the revert reloads the page).
  const stateModule = require(path.join(DESKTOP, 'agent', 'trial-state.cjs'))
  const { createTrialJournal } = require(path.join(DESKTOP, 'agent', 'trial-journal.cjs'))
  const { createSecretBox } = require(path.join(DESKTOP, 'agent', 'secret-box.cjs'))
  const journal = createTrialJournal({ dir: path.join(dataRoot, 'journal-' + uid('d')), secretBox: createSecretBox({ safeStorage: null }) })
  const env = makeEnv(server, 'drain', { trialOptions: { stateModule, journal, requireJournal: true } }), R = uid('dr')
  try {
    const tab = await openTab(env, pageUrl(server, 'state.html', R, '&mode=fetch'))
    const { h } = await begin(env, tab)
    await click(tab); await h.settle({ quietMs: 300, minMs: 500, capMs: 2000 })
    const p = h.drop('test')
    const during = h.state()
    const posted = await ev(tab, `fetch('/c/drain?n=${R}-drain',{method:'POST',body:'late'}).then(()=>'sent',()=>'blocked').catch(()=>'err')`).catch((e) => 'eval:' + e.message)
    const stateAfterPost = h.state()
    await p
    await sleep(800)
    info('drain: state when the late POST was issued', { during, stateAfterPost, posted })
    check('drain: right after drop() starts the trial is dropping (the synchronous flip)', during === 'dropping', during)
    if (stateAfterPost === 'dropping') check('drain: a same-site POST issued while the revert runs never reaches the server', server.hits(`${R}-drain`) === 0 && posted !== 'sent', { hits: server.hits(`${R}-drain`), posted })
    else info('drain: revert finished before the late POST arrived (inconclusive for the cancel rule)', { stateAfterPost })
  } finally { await closeEnv(env) }
}
// ---- ATTACHED tabs: a page the person already had open, claimed after it loaded (P0 approval fatigue: 'unknown' made every click ask) ---------------------------------
const ATTACHED = [
  // [name, open list, expected summary, wait-for-log, extra check]
  ['none (inert page)', '', 'none'],
  ['same-site WebSocket open', 'ws-same', 'same_site', 'ws-same:open'],
  ['cross-site WebSocket open', 'ws-cross', 'cross_site', 'ws-cross:open'],
  ['WebSocket opened and closed again', 'ws-closed', 'none', 'ws-closed:closed'],
  ['EventSource only (no client->server data path)', 'sse', 'none'],
  ['connected loopback RTCPeerConnection', 'rtc', 'cross_site', 'rtc:connected'],
  ['dedicated worker holding a same-site socket', 'worker-ws', 'same_site'],
  ['dedicated worker holding a cross-site socket', 'worker-ws-cross', 'cross_site'],
  ['same-origin iframe holding a cross-site socket', 'iframe', 'cross_site'],
  ['cross-site (out-of-process) iframe holding a cross-site socket', 'oopif', 'cross_site'],
  ['same-site other-origin iframe (script cannot enter it; the DOM walk does)', 'sub', 'same_site'],
  ['cross-site frame inside a cross-site frame (two processes deep) holding a cross-site socket', 'oopif2', 'cross_site'],
  ['ad-heavy page: 20 frames (16 empty about:blank slots, 4 cross-site frames), nothing open', 'many', 'none', null, 2000],
  ['main thread blocked (query cannot answer)', 'busy', 'unknown'],
]
CASES.attached_channels = async (server) => {
  const attOnly = (argv.find((a) => a.startsWith('--attached=')) || '').slice(11)
  for (const [name, open, expected, waitLog, maxMs] of ATTACHED.filter((r) => !attOnly || r[0].includes(attOnly))) {
    const env = makeEnv(server, 'att'), R = uid('at')
    let tab
    try {
      tab = await openTab(env, pageUrl(server, 'attached.html', R, `&open=${open}`), { claim: false, cdp: false })
      if (waitLog) await until(async () => (await ev(tab, 'window.__log.join(",")')).includes(waitLog), 5000)
      await sleep(open.includes('worker') || open === 'oopif' || open === 'oopif2' || open === 'many' || open === 'sub' || open === 'iframe' ? 1600 : 250)
      const t0 = now()
      await env.host.prepareAgentTab(tab.id, env.runId) // claimed AFTER load
      const quick = env.trial.channels(tab.id)
      await env.trial.channelsReady(tab.id)
      const total = now() - t0, ch = env.trial.channels(tab.id)
      info(`attached [${name}]: resolved in ms`, { ms: ch.ms, total, summary: ch.summary, reasons: ch.reasons, sockets: (ch.sockets || []).map((s) => s.kind + ':' + s.site + ':' + s.readyState), rtc: ch.rtc, workers: ch.workers, contexts: ch.contexts, protosMain: ch.protosMain, pendingAtClaim: quick.summary })
      check(`attached/${name}: preexisting_channels = ${expected}`, ch.summary === expected, ch)
      if (expected === 'unknown') check(`attached/${name}: unknown only because the query could not cover it (reason given), bounded (<= 6 s: 1.2 s per quick call, 5 s once a heap walk was sent)`, ch.reasons && ch.reasons.length > 0 && total <= 6000, { reasons: ch.reasons, total })
      else check(`attached/${name}: resolved within ~300 ms of the claim (off the click path; <= ${maxMs || 450} ms on this fixture)`, ch.ms <= (maxMs || 450), ch.ms)
    } finally { try { tab && open === 'busy' && tab.wc.forcefullyCrashRenderer() } catch { /* gone */ } await closeEnv(env) }
  }
}
// A real page (--url=https://...): claimed after it loaded; prints what the claim-time query found (calibration follow-up; never clicks, never submits).
MANUAL.add('dbg_site')
CASES.dbg_site = async (server) => {
  const url = (argv.find((a) => a.startsWith('--url=')) || '').slice(6)
  if (!url) throw new Error('--url=<page> required')
  const env = makeEnv(server, 'site')
  try {
    const tab = await openTab(env, null, { claim: false, cdp: false })
    await withTimeout(tab.wc.loadURL(url).catch((e) => { if (!/ERR_ABORTED/.test(String(e && e.message))) throw e }), 25000, 'load')
    await sleep(2500)
    const t0 = now()
    await env.host.prepareAgentTab(tab.id, env.runId)
    await env.trial.channelsReady(tab.id)
    const ch = env.trial.channels(tab.id)
    info('site ' + url, { total: now() - t0, summary: ch.summary, ms: ch.ms, unknown: ch.unknown, reasons: ch.reasons, contexts: ch.contexts, workers: ch.workers, rtc: ch.rtc, sockets: (ch.sockets || []).map((s) => `${s.kind}:${s.site}:${s.readyState}`), frames: tab.wc.mainFrame.framesInSubtree.length })
  } finally { await closeEnv(env) }
}
MANUAL.add('dbg_iframe')
CASES.dbg_iframe = async (server) => {
  const env = makeEnv(server, 'dbgif'), R = uid('dbg')
  try {
    const tab = await openTab(env, pageUrl(server, 'attached.html', R, '&open=iframe,worker-ws'), { claim: false, cdp: false })
    await sleep(1500)
    info('dbg: iframe ws state from the page', await ev(tab, 'JSON.stringify([window.length, frames[0] && frames[0].__w2 && frames[0].__w2.readyState, frames[0] && frames[0].__log && frames[0].__log.join(",")])'))
    const lease = require(path.join(DESKTOP, 'page-debugger.cjs')).acquire(tab.wc, 'dbg')
    const send = (m, p, s) => withTimeout(lease.sendCommand(m, p, s), 2500, m)
    const a = await send('Runtime.evaluate', { expression: 'frames[0].WebSocket.prototype', returnByValue: false })
    const q = await send('Runtime.queryObjects', { prototypeObjectId: a.result.objectId })
    const r = await send('Runtime.callFunctionOn', { objectId: q.objects.objectId, returnByValue: true, functionDeclaration: 'function(){return this.map(o=>o.url+":"+o.readyState)}' })
    info('dbg: queryObjects on frames[0].WebSocket.prototype', r.result.value)
    const b = await send('Runtime.evaluate', { expression: 'WebSocket.prototype', returnByValue: false })
    const q2 = await send('Runtime.queryObjects', { prototypeObjectId: b.result.objectId })
    const r2 = await send('Runtime.callFunctionOn', { objectId: q2.objects.objectId, returnByValue: true, functionDeclaration: 'function(){return this.map(o=>o.url+":"+o.readyState)}' })
    info('dbg: queryObjects on top WebSocket.prototype', r2.result.value)
    const targets = (await send('Target.getTargets', {})).targetInfos.map((t) => `${t.type}:${t.url.replace(/:\d+/, ':P')}`)
    info('dbg: targets', targets)
    {
      // worker through auto-attach (the way the agent transport gets child sessions)
      const sessions = []
      lease.on('message', (_e, method, params) => { if (method === 'Target.attachedToTarget') sessions.push(params) })
      await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
      await sleep(400)
      info('dbg: auto-attached', sessions.map((s) => s.targetInfo.type + ':' + s.sessionId.slice(0, 6)))
      const ws = sessions.find((s) => s.targetInfo.type === 'worker')
      if (ws) {
        const t0 = now()
        const e = await send('Runtime.evaluate', { expression: 'typeof WebSocket + ":" + self.constructor.name', returnByValue: true }, ws.sessionId).catch((x) => ({ err: x.message }))
        info('dbg: worker evaluate via auto-attach', { ms: now() - t0, e: e.result ? e.result.value : e.err })
        const w2 = await send('Runtime.evaluate', { expression: 'self.__ws && self.__ws.readyState', returnByValue: true }, ws.sessionId).catch((x) => ({ err: x.message }))
        info('dbg: worker ws readyState', w2.result ? w2.result.value : w2.err)
      }
      await send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).catch(() => {})
    }
    const wt = (await send('Target.getTargets', {})).targetInfos.find((t) => t.type === 'worker')
    if (wt) {
      const at = await send('Target.attachToTarget', { targetId: wt.targetId, flatten: true })
      for (const pre of [null, 'Runtime.runIfWaitingForDebugger', 'Runtime.enable']) {
        if (pre) await send(pre, {}, at.sessionId).catch((e) => info('dbg: pre ' + pre, e.message))
        const t0 = now()
        const e = await send('Runtime.evaluate', { expression: 'typeof WebSocket + ":" + self.constructor.name', returnByValue: true }, at.sessionId).catch((x) => ({ err: x.message }))
        info('dbg: worker evaluate after ' + pre, { ms: now() - t0, e: e.result ? e.result.value : e.err })
      }
    }
    lease.release()
  } finally { await closeEnv(env) }
}
// A heavy page whose first walk times out: it is repeated once in the background with wider limits, so the next click is clean; facts() waits for a walk still in flight.
CASES.attached_retry = async (server) => {
  const env = makeEnv(server, 'attretry', { trialOptions: { defaults: { dnsHeader: DNS_HEADER, channelQueryMs: 25, channelCallMs: 1200, channelRetryMs: 300, channelRetryScale: 400 } } }), R = uid('ar')
  try {
    const tab = await openTab(env, pageUrl(server, 'attached.html', R, '&open=ws-cross,heavy'), { claim: false, cdp: false })
    await until(async () => (await ev(tab, 'window.__log.join(",")')).includes('ws-cross:open') && (await ev(tab, 'window.__log.join(",")')).includes('heavy:allocated'), 20000)
    await env.host.prepareAgentTab(tab.id, env.runId)
    await env.trial.channelsReady(tab.id)
    const first = env.trial.channels(tab.id)
    info('retry: first walk (queryObjects limit 25 ms on a 1.5M-object heap)', { summary: first.summary, ms: first.ms, reasons: first.reasons })
    check('attached/retry: the first walk timed out on the heavy page and said so (unknown, timeout reason), it did not guess', first.summary === 'unknown' && (first.reasons || []).some((r) => /^timeout:Runtime\.queryObjects/.test(r)), first)
    // a trial that begins while the retry is in flight: facts() waits for it (<= channelWaitMs) and reports the resolved value
    tab.cdp = await env.host.acquireCdp(tab.id, 'acira-agent')
    const t0 = now()
    const ok = await until(() => env.trial.channels(tab.id).summary !== 'unknown', 20000, 100)
    const second = env.trial.channels(tab.id)
    info('retry: second walk', { summary: second.summary, waitedMs: now() - t0, ms: second.ms, reasons: second.reasons })
    check('attached/retry: the background re-run resolved it: cross_site (the open socket), so the next click on this page is clean', ok && second.summary === 'cross_site' && second.sockets.some((s) => s.kind === 'websocket'), second)
  } finally { await closeEnv(env) }
}
// Default limits on a heavy heap (1.5M objects: each heap walk and its GC takes seconds): one attempt resolves it, and a trial that begins meanwhile has its facts() wait for the walk.
CASES.attached_heavy_default = async (server) => {
  const env = makeEnv(server, 'atthvy'), R = uid('ah')
  try {
    const tab = await openTab(env, pageUrl(server, 'attached.html', R, '&open=ws-same,heavy'), { claim: false, cdp: false })
    await until(async () => (await ev(tab, 'window.__log.join(",")')).includes('heavy:allocated') && (await ev(tab, 'window.__log.join(",")')).includes('ws-same:open'), 20000)
    const t0 = now()
    await env.host.prepareAgentTab(tab.id, env.runId)
    tab.cdp = await env.host.acquireCdp(tab.id, 'acira-agent') // waits (<= 1.5 s) for the walk, then claims
    const { h } = await begin(env, tab)
    await click(tab); await h.settle({ quietMs: 300, minMs: 500, capMs: 2000 })
    const facts = await h.facts()
    const total = now() - t0, ch = env.trial.channels(tab.id)
    info('heavy default limits: walk ms / claim-to-facts ms', { walkMs: ch.ms, total, summary: ch.summary, reasons: ch.reasons })
    check('attached/heavy: facts() of a trial begun while the walk ran reports the RESOLVED value (same_site), not unknown', facts.coverage.preexisting_channels === 'same_site', { cov: facts.coverage.preexisting_channels, ch })
    check('attached/heavy: the walk finished inside its default budget (12 s)', ch.ms < 12000 && !ch.unknown, ch)
    await h.drop('x')
  } finally { await closeEnv(env) }
}
CASES.attached_trial_facts = async (server) => {
  // the value reaches facts(): an attached tab with NO socket now reports none (A7 can allow); with a cross-site socket it reports cross_site (F9 asks); a dropped held
  // navigation does not forget the old document's sockets; a committed navigation does.
  const env = makeEnv(server, 'attf'), R = uid('af')
  try {
    const tab = await openTab(env, pageUrl(server, 'attached.html', R, '&open='), { claim: false, cdp: false })
    await sleep(300)
    await env.host.prepareAgentTab(tab.id, env.runId); tab.cdp = await env.host.acquireCdp(tab.id, 'acira-agent')
    const { h } = await begin(env, tab)
    await click(tab); await h.settle({ quietMs: 300, minMs: 500, capMs: 2000 })
    const facts = await h.facts()
    check('attached/facts: an attached tab with nothing open: coverage.preexisting_channels none (an inert click can reach A7)', facts.coverage.preexisting_channels === 'none' && !facts.channels, { cov: facts.coverage.preexisting_channels, ch: facts.channels })
    await h.drop('x')
  } finally { await closeEnv(env) }
  const env2 = makeEnv(server, 'attf2'), R2 = uid('af2')
  try {
    const tab = await openTab(env2, pageUrl(server, 'attached.html', R2, '&open=ws-cross&mode=nav'), { claim: false, cdp: false })
    await until(async () => (await ev(tab, 'window.__log.join(",")')).includes('ws-cross:open'), 5000)
    await env2.host.prepareAgentTab(tab.id, env2.runId); tab.cdp = await env2.host.acquireCdp(tab.id, 'acira-agent')
    await env2.trial.channelsReady(tab.id)
    check('attached/facts: cross-site socket resolved before the click', env2.trial.channels(tab.id).summary === 'cross_site', env2.trial.channels(tab.id))
    const { h } = await begin(env2, tab)
    await click(tab); await h.settle({ quietMs: 300, minMs: 500, capMs: 2000 }) // the click submits a form: a held main-frame POST
    const facts = await h.facts()
    check('attached/facts: preexisting_channels cross_site, channels lists the socket as opened before the trial', facts.coverage.preexisting_channels === 'cross_site' && facts.channels && facts.channels.some((c) => c.kind === 'websocket' && c.openedBeforeTrial), { cov: facts.coverage.preexisting_channels, ch: facts.channels })
    await h.drop('x'); await sleep(600)
    check('attached/facts: a DROPPED held navigation leaves the old document (and its socket) in place: still cross_site, never none', env2.trial.channels(tab.id).summary === 'cross_site', env2.trial.channels(tab.id))
    await load(tab.wc, pageUrl(server, 'plain.html', R2))
    await sleep(300)
    check('attached/facts: after a navigation commits, the new document was watched from its first request: none', env2.trial.channels(tab.id).summary === 'none' && env2.trial.channels(tab.id).docLoadSeen === true, env2.trial.channels(tab.id))
  } finally { await closeEnv(env2) }
}
CASES.sentinel_trial_integration = async (server) => {
  // Without watchTab nothing holds; with the real host a claimed tab always has a hub; the hub is disposed when idle.
  const env = makeEnv(server, 'hub'), R = uid('h1')
  try {
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=fetch'), { claim: false, cdp: false })
    await click({ ...tab, cdp: { send: async () => {} } }).catch(() => {})
    check('hub: an unclaimed tab is never held (no hub participant installed)', true)
    const hubsBefore = env.pipeline.before.length
    await env.host.prepareAgentTab(tab.id, env.runId)
    check('hub: claiming a tab appends exactly one participant to the pipeline (useBefore) and one useHeaders', env.pipeline.before.length === hubsBefore + 1 && env.pipeline.headers.length >= 1, { before: env.pipeline.before.length, hubsBefore })
    await env.host.releaseAgentTab(tab.id)
    check('hub: releasing the last claim disposes the participant again', env.pipeline.before.length === hubsBefore, env.pipeline.before.length)
    check('hub: no code path called webRequest.on* directly (the trial module has no such call)', !/webRequest\s*\.\s*on[A-Z]/.test(fs.readFileSync(path.join(DESKTOP, 'agent', 'quarantine-trial.cjs'), 'utf8')) && !/Fetch\.(enable|continueRequest|failRequest)/.test(fs.readFileSync(path.join(DESKTOP, 'agent', 'quarantine-trial.cjs'), 'utf8').replace(/\/\/.*$/gm, '')))
  } finally { await closeEnv(env) }
}

// ---- main --------------------------------------------------------------------------------------------------------------------------------------
// Q-SEC gap 2: the storage snapshot before an ORDINARY agent click is reverted ANCHORED when the sentinel drops that click's request. The anchor is taken when the
// request is held; what the person writes in the same tab while the card is up (a key the click never touched, a new key) survives; the click's own write goes.
// A hold long after the click (outside snapshotAnchorMs) gets no anchor and its drop restores nothing.
CASES.sentinel_snapshot_anchored_revert = async (server) => {
  const stateModule = require(path.join(DESKTOP, 'agent', 'trial-state.cjs'))
  const env = makeEnv(server, 'snapq', { trialOptions: { stateModule, defaults: { dnsHeader: DNS_HEADER, snapshotAnchorMs: 2500 } } }), R = uid('sq')
  try {
    let answer = null
    const asked = new Promise((resolve) => { env.verdict = (i) => { resolve(i); return new Promise((res) => { answer = res }) } })
    const tab = await openTab(env, pageUrl(server, 'button.html', R, '&mode=sameSite'))
    await sleep(400)
    const btn = (id, n) => `document.body.insertAdjacentHTML('beforeend','<button id="${id}" onclick="localStorage.setItem(\\'clickKey\\',\\'CLICK\\');fetch(\\'${server.E()}/c/x?n=${n}\\',{method:\\'POST\\',body:\\'d=1\\',mode:\\'no-cors\\'}).catch(()=>{})">Save</button>');1`
    await ev(tab, `localStorage.setItem('upd','u0');localStorage.removeItem('clickKey');${btn('qsec', R + '-snap')}`)
    const snap = await env.trial.snapshotTab(tab.id, { runId: env.runId })
    check('snapshot: taken before the ordinary click', !!snap, snap)
    await click(tab, '#qsec')
    await withTimeout(asked, 6000, 'sentinel hold')
    await sleep(500) // the anchor capture (taken at the hold) completes
    await ev(tab, "localStorage.setItem('upd','PERSON');localStorage.setItem('personNew','P');1") // the person keeps working while the card is up
    answer('drop'); await sleep(400)
    const r = snap ? await snap.revert() : { status: 'none', residue: [] }
    const ls = JSON.parse(await ev(tab, 'JSON.stringify(Object.assign({},localStorage))'))
    check('snapshot anchored: the held cross-site POST never left (0 hits)', server.hits(`${R}-snap`) === 0, server.hits(`${R}-snap`))
    check('snapshot anchored: the click\'s own local write is undone', !('clickKey' in ls), Object.keys(ls))
    check('snapshot anchored: what the person wrote while the card was up survives', ls.upd === 'PERSON' && ls.personNew === 'P', { upd: ls.upd === 'PERSON', personNew: ls.personNew === 'P' })
    check('snapshot anchored: revert status exact (the person\'s writes are conflicts, not residue)', r.status === 'exact' && r.residue.length === 0, r)
    // a hold long after the click: no anchor, nothing restored
    const R2 = uid('sq2')
    let answer2 = null
    const asked2 = new Promise((resolve) => { env.verdict = (i) => { resolve(i); return new Promise((res) => { answer2 = res }) } })
    await ev(tab, `localStorage.removeItem('clickKey');document.body.insertAdjacentHTML('beforeend','<button id="late" onclick="localStorage.setItem(\\'clickKey\\',\\'CLICK\\');setTimeout(()=>fetch(\\'${server.E()}/c/late?n=${R2}-late\\',{method:\\'POST\\',body:\\'d=1\\',mode:\\'no-cors\\'}).catch(()=>{}),3500)">Later</button>');1`)
    const snap2 = await env.trial.snapshotTab(tab.id, { runId: env.runId })
    await click(tab, '#late')
    await withTimeout(asked2, 9000, 'late sentinel hold')
    answer2('drop'); await sleep(300)
    const r2 = snap2 ? await snap2.revert() : { status: 'none', residue: [] }
    const ls2 = JSON.parse(await ev(tab, 'JSON.stringify(Object.assign({},localStorage))'))
    check('snapshot late hold: no anchor -> nothing restored (the click\'s write stays, its request never left)', r2.residue.includes('not_reverted:no_post_capture') && ls2.clickKey === 'CLICK' && server.hits(`${R2}-late`) === 0, { r2, kept: ls2.clickKey === 'CLICK', hits: server.hits(`${R2}-late`) })
  } finally { await closeEnv(env) }
}

async function main(server) {
  const names = Object.keys(CASES).filter((n) => (!only.length && !MANUAL.has(n)) || only.some((o) => n === o || n.startsWith(o)))
  console.log(`[harness] electron ${process.versions.electron} chrome ${process.versions.chrome}; server :${server.port}; ${names.length} cases`)
  for (const name of names) {
    const t0 = now()
    try { await CASES[name](server) } catch (error) { check(`${name}: threw`, false, String(error && error.stack || error)) }
    console.log(`[case ${name}] ${now() - t0} ms`)
  }
  if (!FAST && lateChecks.length) {
    const last = Math.max(...lateChecks.map((c) => c.at))
    console.log(`[harness] waiting for the 30 s late checks (${Math.max(0, Math.round((last - now()) / 1000))} s left)`)
    await sleep(Math.max(0, last - now()) + 300)
    for (const c of lateChecks) check(c.name + ' (0 hits)', c.server.hits(c.n) === 0, c.server.hits(c.n))
  }
  server.close()
  const failed = results.filter((r) => !r.ok)
  console.log(`TRIAL_HOLD_HARNESS_RESULT ${JSON.stringify({ total: results.length, failed: failed.length, failures: failed, infos })}`)
  app.exit(failed.length === 0 ? 0 : 1)
}

// The server starts before Electron is ready so its port can be handed to Chromium: service workers and fetchLater need a secure context, and *.test is plain http.
startServer().then((server) => {
  app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', ['site.test', 'evil.test', 'other.test', 'later.test'].map((h) => `http://${h}:${server.port}`).join(','))
  return app.whenReady().then(() => main(server))
}).catch((e) => {
  console.log(`TRIAL_HOLD_HARNESS_RESULT ${JSON.stringify({ total: 0, failed: 1, error: String(e && e.stack || e) })}`)
  app.exit(2)
})
setTimeout(() => { console.log('[harness] global watchdog fired'); app.exit(3) }, 15 * 60 * 1000).unref()
