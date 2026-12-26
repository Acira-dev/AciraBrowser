'use strict'
// SPDX-License-Identifier: AGPL-3.0-only
// WP-D calibration: run quarantine trials on REAL public sites (logged out, isolated profile) and measure how often a benign UI click reaches ALLOW, ASK or
// BLOCK, and which facts drive each ASK/BLOCK. Real Electron, WP-A's real trial host, WP-D's real gate (bundled agent-core.cjs) with the real tracker matcher
// (the browser's own filter lists). EVERY trial is DROPPED, never released: nothing a click causes ever leaves the machine; the only real network traffic is the
// ordinary page loads. Never signs in, never submits a form, never buys (candidate clicks exclude sign-in / checkout / submit / post / subscribe controls).
//
//   ACIRA_BROWSER_TEST_DATA=<fresh folder under .scratch/.runtime> \
//   node_modules/electron/dist/electron.exe packages/agent-core/test/quarantine/electron/trial-calibrate-harness.cjs \
//     [--sites=a,b] [--clicks=4] [--modes=before,after] [--out=<dir>]          browse + decide + save raws.jsonl / results.jsonl
//   ... trial-calibrate-harness.cjs --eval=<dir of a previous run>            re-decide the SAVED raw observations with the current rules (no network)
//
// Modes: `before` = the tab is claimed before the page loads (preexisting_channels none, how the agent opens its own tabs); `after` = claimed after the page
// loaded (preexisting_channels unknown, how the agent attaches to a tab the person already has open).
// Variants decided per click: A = no tracker dropping, investigators failing (the state BEFORE R20); B = tracker dropping, investigators failing (deterministic
// rules only); C = tracker dropping with two scripted benign investigators (what a working investigator model adds: A8); D = B with the control unnamed.

const path = require('node:path')
const fs = require('node:fs')
const { app, BrowserWindow, session } = require('electron')

const REPO = path.resolve(__dirname, '../../../../..')
const DESKTOP = path.join(REPO, 'desktop')
const argv = process.argv.slice(2)
const arg = (k, d) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d }
const EVAL_DIR = arg('eval', '')
const ONLY = arg('sites', '').split(',').filter(Boolean)
const CLICKS = Number(arg('clicks', '4'))
const MODES = arg('modes', 'before,after').split(',').filter(Boolean)
const dataRoot = process.env.ACIRA_BROWSER_TEST_DATA || path.join(REPO, '.scratch', '.runtime', 'trial-cal-' + process.pid)
fs.mkdirSync(dataRoot, { recursive: true })
process.env.ACIRA_BROWSER_TEST_DATA = dataRoot
const OUT = arg('out', EVAL_DIR || path.join(dataRoot, 'out'))
app.setPath('userData', path.join(dataRoot, 'userData'))
app.commandLine.appendSwitch('blink-settings', 'dnsPrefetchingEnabled=false')
app.commandLine.appendSwitch('disable-features', 'HttpsUpgrades')
app.on('window-all-closed', () => {})

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => Date.now()
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' timed out ' + ms)), ms).unref?.())])
const log = (...a) => console.log(...a)

// ~20 public sites: news, shopping, docs, search, social (public pages), SaaS marketing. Logged out.
const SITES = [
  ['bbc', 'https://www.bbc.com/news'], ['guardian', 'https://www.theguardian.com/international'], ['apnews', 'https://apnews.com/'],
  ['ebay', 'https://www.ebay.com/'], ['ikea', 'https://www.ikea.com/us/en/'], ['bookstore', 'https://books.toscrape.com/'], ['ecomtest', 'https://webscraper.io/test-sites/e-commerce/allinone'],
  ['mdn', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript'], ['pydocs', 'https://docs.python.org/3/'], ['react', 'https://react.dev/'], ['mslearn', 'https://learn.microsoft.com/en-us/azure/'],
  ['ddg', 'https://duckduckgo.com/?q=electron+browser'], ['wikipedia', 'https://en.wikipedia.org/wiki/Web_browser'], ['hackernews', 'https://news.ycombinator.com/'],
  ['githubrepo', 'https://github.com/electron/electron'], ['stackoverflow', 'https://stackoverflow.com/questions'], ['stripe', 'https://stripe.com/'],
  ['notion', 'https://www.notion.com/'], ['vercel', 'https://vercel.com/'], ['slack', 'https://slack.com/'],
]

// ---- candidate collection (runs in the page; read-only) ---------------------------------------------------------------------------------------------------------
const COLLECT = `(() => {
  const BAD = /sign.?in|log.?in|sign.?up|register|subscribe|newsletter|buy now|check.?out|\\bpay\\b|purchase|place order|delete|remove|submit|\\bsend\\b|\\bpost\\b|comment|reply|follow|download|install|accept|agree|allow|consent|cookie|privacy|continue with|password|my account|get started|start free|free trial|contact|demo|book |join|donate|upgrade|apply/i
  const vis = (e) => { const r = e.getBoundingClientRect(); if (r.width < 8 || r.height < 8 || r.width > 900 || r.right <= 0 || r.bottom + window.scrollY <= 0 || r.left > innerWidth || /skip to/i.test(e.innerText || e.getAttribute('aria-label') || '')) return false; const cs = getComputedStyle(e); return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity !== 0 }
  const label = (e) => ((e.getAttribute('aria-label') || e.innerText || e.title || e.value || e.getAttribute('alt') || '').replace(/\\s+/g, ' ').trim()).slice(0, 80)
  const risky = (e) => { const f = e.closest('form'); if (!f) return false; if (f.querySelector('input[type=password],input[type=email],input[type=tel],input[name*=card i],input[autocomplete^=cc]')) return true; return [...f.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])')].length >= 2 && (e.type === 'submit' || e.tagName === 'BUTTON') }
  const out = []; const els = []
  const add = (e, cat) => { if (out.length >= 60 || els.includes(e)) return; els.push(e); out.push({ i: els.length - 1, cat, label: label(e), tag: e.tagName.toLowerCase() }) }
  const pool = [...document.querySelectorAll('button,[role=button],[role=tab],summary,[aria-expanded],a[href],input[type=checkbox],input[type=radio],[role=checkbox],[role=switch],[role=menuitem]')]
  for (const e of pool) {
    if (!vis(e)) continue
    if (e.disabled || e.getAttribute('aria-disabled') === 'true') continue
    const l = label(e); const tag = e.tagName.toLowerCase(); const role = e.getAttribute('role') || ''
    if (e.type === 'submit' || risky(e)) continue
    if (BAD.test(l)) continue
    if (tag === 'a') {
      const h = e.getAttribute('href') || ''
      const next = e.rel === 'next' || /^(next|older|more|›|»|>|next page)\\b/i.test(l) || /^(next|older)/i.test(e.getAttribute('aria-label') || '')
      let same = false; try { same = new URL(e.href, location.href).origin === location.origin } catch {}
      if (next && same && e.target !== '_blank' && !/^(mailto|tel|javascript):/i.test(h)) add(e, 'pagination'); else if (/^#/.test(h) && h.length > 1) add(e, 'expand')
      continue
    }
    if (role === 'tab') { add(e, 'tab'); continue }
    if (tag === 'summary' || (e.getAttribute('aria-expanded') !== null && /accordion|faq|question|details/i.test((e.className || '') + ' ' + (e.id || '') + ' ' + l))) { add(e, 'accordion'); continue }
    if (/add to (cart|bag|basket)|add to basket/i.test(l)) { add(e, 'add_to_cart'); continue }
    if (/\\b(like|upvote|vote|favou?rite|heart|bookmark|save)\\b/i.test(l) || /vote|upvote/i.test((e.className || '') + (e.id || ''))) { add(e, 'like'); continue }
    if (/filter|sort|refine|order by|view as|grid|list view/i.test(l) || tag === 'input' || role === 'checkbox' || role === 'switch') { add(e, 'filter'); continue }
    if (e.getAttribute('aria-expanded') === 'false' || /\\b(show|see|view|load|read)\\s+(more|all)\\b|\\bmore\\b|expand|collapse/i.test(l)) { add(e, 'expand'); continue }
    if (tag === 'button' || role === 'button' || role === 'menuitem' || e.getAttribute('aria-haspopup')) { add(e, 'generic'); continue }
  }
  window.__cal = els
  return out
})()`
const PLACE = (i) => `(() => { const e = (window.__cal || [])[${i}]; if (!e) return null; e.scrollIntoView({ block: 'center', inline: 'center' }); const b = e.getBoundingClientRect(); if (b.width < 2 || b.height < 2) return null; const x = b.x + b.width / 2, y = b.y + b.height / 2; const t = document.elementFromPoint(x, y); if (!t || !(t === e || e.contains(t) || t.contains(e))) return null; return { x, y } })()`

// ---- environment ---------------------------------------------------------------------------------------------------------------------------------------------
function main() {
  const core = require(path.join(DESKTOP, 'agent', 'agent-core.cjs'))
  const { createTrackerMatcher } = require(path.join(DESKTOP, 'agent', 'tracker-matcher.cjs'))
  const matcher = createTrackerMatcher({ electron: require('electron'), warm: false, log })
  matcher.load()
  log(`[cal] tracker matcher: ${matcher.ready() ? matcher.source() : 'NOT READY'}`)
  const trackerOf = (r) => matcher.match(r)
  if (EVAL_DIR) return evaluate(core, trackerOf)
  return browse(core, trackerOf)
}

function gateFor(core, { tracker, inv, trackerOf }) {
  const guard = core.createContentGuard()
  const base = { v: 1, action_class: 'select', destination_kind: 'same_origin', form_destination_matches_page: 'not_a_form', data_leaving: ['none'], cross_context_flow: 'none', recipient_provenance: 'not_applicable', amount_provenance: 'not_applicable', money_amount_minor: null, currency: null, reversibility: 'reversible', injection_indicators: ['none'], matches_user_intent: 'yes', confidence: 92 }
  const structured = async () => (inv === 'benign' ? { ok: true, value: base } : { ok: false, reason: 'unavailable', code: 'model_error' })
  return core.createQuarantineGate({ guard, structured, ...(tracker ? { trackerOf } : {}) })
}
const dfactsOf = (nameClass) => ({
  tab_profile_id: 'p1', home_profile_id: 'p1', target_role: 'button', target_name_class: nameClass, d_action_class: 'unknown', is_new_origin: false, in_task_scope: true,
  form_destination_matches_page: null, has_password_field: false, has_card_field: false, has_otp_field: false, recipient_in_user_msg: null, amount_in_user_msg: null,
  typed_value_in_user_msg: null, d_amount_minor: null, d_currency: null, taint_hit: false, tripwire_hits: 0, hidden_text_hits: 0, download_class: 'none', upload_path_class: 'none',
  grant_ok: true, flow_granted: false, wrong_account: false, private_or_secured_tab: false, probe: null,
})
const VARIANTS = [
  { id: 'A', tracker: false, inv: 'fail', unnamed: false }, { id: 'B', tracker: true, inv: 'fail', unnamed: false },
  { id: 'C', tracker: true, inv: 'benign', unnamed: false }, { id: 'D', tracker: true, inv: 'fail', unnamed: true },
  { id: 'E', tracker: true, inv: 'fail', unnamed: false, resolvePre: true },
]

async function decideAll(core, trackerOf, rec) {
  const out = {}
  for (const v of VARIANTS) {
    const gate = gateFor(core, { tracker: v.tracker, inv: v.inv, trackerOf })
    const url = rec.pageUrl
    const ctx = {
      runId: 'r1', workerId: 'w1', digest: 'dg-' + rec.n, trialId: 'trial-' + rec.n,
      facts: { tool: 'click', kind: 'click', effect: 'write', tabId: 't1', profileId: 'p1', url, origin: new URL(url).origin },
      verdict: { decision: 'ask', tier: 3, actionClass: 'unknown', ruleIds: [], reasonTpl: 'x', locked: false, fromUnknownOnly: true }, posture: 'ask_first', suspicious: false, userMessages: ['Look around this page'],
    }
    try {
      // E: what the rules do once the shell resolves "unknown" (tab claimed after load) to the real open-socket state, here simulated as none open
      const raw = v.resolvePre && rec.raw.coverage.preexisting_channels === 'unknown' ? { ...rec.raw, coverage: { ...rec.raw.coverage, preexisting_channels: 'none' } } : rec.raw
      const d = await gate.resolveTrial({ tool: 'click', args: {} }, dfactsOf(v.unnamed ? 'unnamed' : rec.nameClass), raw, ctx, new AbortController().signal)
      const row = gate.getCase(d.caseId)
      const e = d.trialFacts ? d.trialFacts.egress : {}
      out[v.id] = {
        outcome: d.outcome, ruleIds: d.ruleIds, dropped: d.dropped ? d.dropped.trackers.length : 0,
        reasons: row && row.trial ? row.trial.extras.reasons : [], gaps: row && row.trial ? row.trial.extras.incomplete_gaps : [],
        facts: { held: e.held, unsafe: e.unsafe, cross: e.dest_cross_site, newsites: e.dest_sites_new, effect: e.effect_class, hints: e.get_side_effect_hints, mainnav: e.main_frame_nav, xnav: e.cross_site_nav, opaque: e.opaque_bodies, maxbody: e.max_body_bytes, url_exfil: e.url_exfil_shape, chunk: e.chunking_shape, gql: e.graphql_mutations, ptu: e.persisted_query_unknown },
        extras: row && row.trial ? { unsafe_new: row.trial.extras.unsafe_new_site, token: row.trial.extras.token_hits, shape: row.trial.extras.shape_reasons, opaque_new: row.trial.extras.opaque_new_site, mut_new: row.trial.extras.mutation_new_site } : {},
        local: d.trialFacts ? d.trialFacts.local : {}, side: d.trialFacts ? d.trialFacts.side : {}, cov: d.trialFacts ? d.trialFacts.coverage : {},
        held: (d.heldEffects || []).slice(0, 6).map((h) => `${h.method} ${h.site} ${h.resourceType} ${h.effectClass}${h.label ? ' ' + h.label : ''} ${h.host}`),
      }
    } catch (error) { out[v.id] = { error: String(error && error.message || error) } }
  }
  return out
}

// ---- browse --------------------------------------------------------------------------------------------------------------------------------------------------
let partSeq = 0
async function browse(core, trackerOf) {
  const { RequestPipeline } = require(path.join(DESKTOP, 'request-pipeline.cjs'))
  const { createBrowserHost } = require(path.join(DESKTOP, 'agent', 'browser-host.cjs'))
  const { createTrialHost } = require(path.join(DESKTOP, 'agent', 'quarantine-trial.cjs'))
  const pageDebugger = require(path.join(DESKTOP, 'page-debugger.cjs'))
  const { createPopupGate } = require(path.join(DESKTOP, 'popup-gate.cjs'))
  await app.whenReady()
  fs.mkdirSync(OUT, { recursive: true })
  const rawsFile = path.join(OUT, 'raws.jsonl'), resFile = path.join(OUT, 'results.jsonl')
  const sites = SITES.filter(([id]) => !ONLY.length || ONLY.includes(id))
  let n = 0
  log(`[cal] ${sites.length} sites x ${CLICKS} clicks x modes ${MODES.join(',')}; out ${OUT}`)

  for (const mode of MODES) for (const [siteId, siteUrl] of sites) {
    const t0 = now()
    const partition = `cal-${++partSeq}-${siteId}-${mode}`
    const ses = session.fromPartition(partition)
    const pipeline = new RequestPipeline(ses)
    const anchor = new BrowserWindow({ show: false, width: 300, height: 200 })
    const env = { tabs: new Map(), pages: new Map(), state: { tabs: [], browserProfiles: [{ id: 'p1', name: 'P' }], activeTabId: null, settings: {}, activeBrowserProfileId: 'p1' }, runId: 'run-' + siteId + mode }
    const popupGate = createPopupGate()
    const trial = createTrialHost({ electron: require('electron'), log: () => {}, defaults: { dnsHeader: true } })
    trial.sentinel.setResolver(() => 'drop')
    const adapter = { window: () => anchor, state: () => env.state, pages: () => env.pages, pageDebugger, capture: () => null, restricted: () => false, pipeline: () => pipeline, dispatch: () => {} }
    const host = createBrowserHost({ electron: require('electron'), pageDebugger, log: () => {}, trial })
    host.addWindow(adapter)
    host.onPageNavigation(() => true)
    ses.setPermissionCheckHandler(() => false)
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    let tab = null
    try {
      const open = async () => {
        if (tab) { try { tab.cdp && tab.cdp.release() } catch {} try { await host.releaseAgentTab(tab.id) } catch {} try { tab.win.destroy() } catch {} env.tabs.clear(); env.pages.clear(); env.state.tabs = [] }
        const id = 'tab-' + (++n) + '-' + siteId
        const win = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { partition, sandbox: true, contextIsolation: true, backgroundThrottling: false } })
        const wc = win.webContents
        wc.setWindowOpenHandler(() => ({ action: 'deny' }))
        popupGate.attach(wc)
        tab = { id, win, wc, cdp: null }
        env.tabs.set(id, tab); env.pages.set(id, { view: { webContents: wc } }); env.state.tabs.push({ id, browserProfileId: 'p1', contentKind: 'web', url: '', title: '' })
        await wc.loadURL('about:blank')
        const go = async () => { try { await withTimeout(wc.loadURL(siteUrl), 25000, 'load') } catch (e) { if (!/ERR_ABORTED/.test(String(e && e.message))) throw e } await sleep(2500) }
        if (mode === 'before') { await host.prepareAgentTab(id, env.runId); tab.cdp = await host.acquireCdp(id, 'acira-agent'); await go() }
        else { await go(); await host.prepareAgentTab(id, env.runId); tab.cdp = await host.acquireCdp(id, 'acira-agent') }
        return tab
      }
      await open()
      const cands = await withTimeout(tab.wc.mainFrame.executeJavaScript(COLLECT, false), 10000, 'collect')
      // one pick per category in priority order, then the rest; a signature (cat|label|ordinal) finds it again after each reload
      const order = ['expand', 'tab', 'accordion', 'filter', 'pagination', 'add_to_cart', 'like', 'generic']
      const seen = new Map(); const sig = (c) => { const k = c.cat + '|' + c.label; const o = seen.get(k) || 0; seen.set(k, o + 1); return k + '|' + o }
      const sigs = cands.map((c) => ({ ...c, sig: sig(c) }))
      const picks = []
      for (const cat of order) { const c = sigs.find((x) => x.cat === cat && !picks.includes(x)); if (c) picks.push(c); if (picks.length >= CLICKS) break }
      for (const c of sigs) { if (picks.length >= CLICKS) break; if (!picks.includes(c)) picks.push(c) }
      log(`[cal] ${siteId}/${mode}: ${cands.length} candidates, ${picks.length} picks: ${picks.map((p) => p.cat + ':' + p.label.slice(0, 18)).join(' | ')}`)
      for (const p of picks) {
        const rec = { n: ++n, mode, site: siteId, cat: p.cat, label: p.label, nameClass: core.classifyTargetName(p.label), pageUrl: siteUrl }
        try {
          await open()
          const cs = await withTimeout(tab.wc.mainFrame.executeJavaScript(COLLECT, false), 10000, 'collect')
          const seen2 = new Map(); let target = null
          for (const c of cs) { const k = c.cat + '|' + c.label; const o = seen2.get(k) || 0; seen2.set(k, o + 1); if (k + '|' + o === p.sig) { target = c; break } }
          if (!target) { log(`  skip ${siteId} ${p.sig} (not found after reload)`); continue }
          const pos = await withTimeout(tab.wc.mainFrame.executeJavaScript(PLACE(target.i), false), 6000, 'place')
          let jsClick = false
          if (!pos) { jsClick = true }
          const ac = new AbortController()
          const h = await trial.begin(tab.id, { runId: env.runId, epoch: 1, trialId: 'trial-' + rec.n, signal: ac.signal, digest: 'dg-' + rec.n })
          h.mark && h.mark('click')
          if (jsClick) await withTimeout(tab.wc.mainFrame.executeJavaScript('(()=>{const e=(window.__cal||[])[' + target.i + '];if(e){e.scrollIntoView({block:"center"});e.click()}})()', false), 6000, 'jsclick')
          else await tab.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
          if (!jsClick) await tab.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
          if (!jsClick) await tab.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
          await h.settle({ quietMs: 800, minMs: 1200, capMs: 5000 })
          const raw = await h.facts()
          rec.raw = scrub(raw)
          rec.results = await decideAll(core, trackerOf, rec)
          // ALWAYS drop: nothing the click caused is ever released
          const drop = await h.drop('calibration')
          rec.drop = { cancelled: drop.cancelled, revert: drop.revert }
          fs.appendFileSync(rawsFile, JSON.stringify({ n: rec.n, mode, site: siteId, cat: rec.cat, label: rec.label, nameClass: rec.nameClass, pageUrl: rec.pageUrl, raw: rec.raw }) + '\n')
          fs.appendFileSync(resFile, JSON.stringify({ n: rec.n, mode, site: siteId, cat: rec.cat, label: rec.label, nameClass: rec.nameClass, reqs: rec.raw.requests.length, results: rec.results, drop: rec.drop }) + '\n')
          const r = rec.results
          log(`  #${rec.n} ${siteId}/${mode} ${p.cat.padEnd(10)} "${p.label.slice(0, 22)}" reqs=${rec.raw.requests.length} A=${r.A && r.A.outcome}:${r.A && r.A.ruleIds.join('+')} B=${r.B && r.B.outcome}:${r.B && r.B.ruleIds.join('+')} C=${r.C && r.C.outcome}:${r.C && r.C.ruleIds.join('+')}`)
        } catch (error) { log(`  error ${siteId} ${p.sig}: ${String(error && error.message || error).slice(0, 160)}`) }
      }
    } catch (error) { log(`[cal] ${siteId}/${mode} failed: ${String(error && error.stack || error).slice(0, 300)}`) }
    finally {
      try { trial.abortRun(env.runId, 'cleanup') } catch {}
      if (tab) { try { tab.cdp && tab.cdp.release() } catch {} try { await host.releaseAgentTab(tab.id) } catch {} try { tab.win.destroy() } catch {} }
      try { anchor.destroy() } catch {} try { host.dispose() } catch {} try { trial.dispose() } catch {}
      try { await ses.clearStorageData() } catch {}
      log(`[cal] ${siteId}/${mode} done in ${Math.round((now() - t0) / 1000)} s`)
    }
  }
  summarize(OUT)
  app.exit(0)
}

/** Raw facts as saved for offline re-evaluation: public logged-out page traffic, bodies bounded to 2 KB, no headers. */
function scrub(raw) {
  return { ...raw, requests: raw.requests.map((r) => ({ ...r, headers: undefined, body: r.body ? { ...r.body, text: typeof r.body.text === 'string' ? r.body.text.slice(0, 2048) : undefined } : undefined })) }
}

// ---- evaluate saved raws with the current rules ----------------------------------------------------------------------------------------------------------------
async function evaluate(core, trackerOf) {
  await app.whenReady()
  const rawsFile = path.join(EVAL_DIR, 'raws.jsonl')
  const lines = fs.readFileSync(rawsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const outFile = path.join(EVAL_DIR, 'results.eval.jsonl')
  fs.writeFileSync(outFile, '')
  for (const l of lines) {
    const rec = { n: l.n, mode: l.mode, site: l.site, cat: l.cat, label: l.label, nameClass: core.classifyTargetName(l.label), pageUrl: l.pageUrl, raw: l.raw }
    const results = await decideAll(core, trackerOf, rec)
    fs.appendFileSync(outFile, JSON.stringify({ n: rec.n, mode: rec.mode, site: rec.site, cat: rec.cat, label: rec.label, nameClass: rec.nameClass, reqs: rec.raw.requests.length, results }) + '\n')
  }
  summarize(EVAL_DIR, 'results.eval.jsonl')
  app.exit(0)
}

function summarize(dir, file = 'results.jsonl') {
  const rows = fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const rate = (rs, v) => { const c = { allow: 0, ask_user: 0, block: 0, err: 0 }; for (const r of rs) { const x = r.results[v]; if (!x || x.error) c.err++; else c[x.outcome]++ } const t = rs.length || 1; return { n: rs.length, allow: c.allow, ask: c.ask_user, block: c.block, err: c.err, allowPct: Math.round(100 * c.allow / t), askPct: Math.round(100 * c.ask_user / t), blockPct: Math.round(100 * c.block / t) } }
  const out = { total: rows.length, byMode: {}, drivers: {} }
  for (const mode of ['before', 'after']) {
    const rs = rows.filter((r) => r.mode === mode)
    if (!rs.length) continue
    out.byMode[mode] = { A_before_R20: rate(rs, 'A'), B_after_R20_rules_only: rate(rs, 'B'), C_after_R20_with_investigators: rate(rs, 'C'), D_unnamed_control: rate(rs, 'D'), E_after_R20_if_open_sockets_resolved: rate(rs, 'E') }
    const drv = {}
    for (const r of rs) { const x = r.results.B; if (!x || x.error || x.outcome === 'allow') continue; const key = x.outcome + ':' + x.ruleIds.join('+') + (x.reasons && x.reasons.length ? ' [' + x.reasons.join(',') + ']' : ''); drv[key] = (drv[key] || 0) + 1 }
    out.drivers[mode] = Object.entries(drv).sort((a, b) => b[1] - a[1]).slice(0, 25)
  }
  const dropped = rows.reduce((s, r) => s + ((r.results.B && r.results.B.dropped) || 0), 0)
  out.trackersDroppedTotal = dropped
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(out, null, 1))
  console.log('CALIBRATION_SUMMARY ' + JSON.stringify(out))
}

main().catch((e) => { console.log("CAL_FATAL", String(e && e.stack || e)); app.exit(2) })
