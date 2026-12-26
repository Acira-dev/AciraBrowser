'use strict'
// SPDX-License-Identifier: AGPL-3.0-only
// Real-Electron harness for desktop/agent/trial-state.cjs + trial-journal.cjs (WP-B, quarantine trial local-effect capture / rollback / journal). Run with:
//   ACIRA_BROWSER_TEST_DATA=<fresh dir under .scratch/.runtime> node_modules/electron/dist/electron.exe packages/agent-core/test/quarantine/electron/trial-state-harness.cjs [--only=a,b] [--keep]
// Every row is measured against INDEPENDENT oracles (real web APIs run in the page, Electron's cookie API, Chromium's own storage), never against the module's own verify().
// Fixture server: loopback only (127.0.0.1 = origin A, localhost = origin B, a different site). Values are never printed: hashes only.
// Exit code 0 = every row passed. Prints one TRIAL_STATE_HARNESS_RESULT line.
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { app, BrowserWindow, session, clipboard, safeStorage } = require('electron')

const REPO = path.resolve(__dirname, '../../../../..')
const argv = process.argv.slice(2)
const arg = (name) => { const a = argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null }
const flag = (name) => argv.includes(`--${name}`)
const CHILD = arg('child') // 'crash' | 'recover' (internal: the kill-and-recover rows run in child processes)
const UD = process.env.ACIRA_BROWSER_TEST_DATA ? path.resolve(process.env.ACIRA_BROWSER_TEST_DATA) : path.join(REPO, '.scratch', '.runtime', `wp-b-${Date.now()}-${process.pid}`)
if (!process.env.ACIRA_BROWSER_TEST_DATA && !CHILD) process.env.ACIRA_BROWSER_TEST_DATA = UD
fs.mkdirSync(UD, { recursive: true })
app.setPath('userData', CHILD ? arg('ud') : path.join(UD, 'electron'))
app.on('window-all-closed', () => {})
app.commandLine.appendSwitch('disable-features', 'HttpsUpgrades')

const { acquire } = require(path.join(REPO, 'desktop/page-debugger.cjs'))
const { createTrialState, recoverTrials, planRestore } = require(path.join(REPO, 'desktop/agent/trial-state.cjs'))
const { createTrialJournal } = require(path.join(REPO, 'desktop/agent/trial-journal.cjs'))
const { createSecretBox } = require(path.join(REPO, 'desktop/agent/secret-box.cjs'))
const fixture = require(path.join(REPO, 'packages/agent-core/test/fixtures/trial/storage/server.cjs'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 8)
const results = []
const timings = {}
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, ...(ok ? {} : { detail: String(detail).slice(0, 700) }) }); if (!ok) console.log(`  FAIL ${name}: ${String(detail).slice(0, 300)}`) }
const only = arg('only') ? arg('only').split(',') : null
let srv = null
let seq = 0
const keepPages = []

// ------------------------------------------------------------------ page helpers
async function openPage({ persist = false, partition, url, seed = true } = {}) {
  const part = partition || `${persist ? 'persist:' : ''}wpb-${process.pid}-${++seq}`
  const ses = session.fromPartition(part)
  const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { partition: part, sandbox: true } })
  const wc = win.webContents
  await wc.loadURL('about:blank')
  const lease = acquire(wc, 'acira-trial')
  if (!lease) throw new Error('no lease')
  const page = { part, ses, win, wc, lease, events: [] }
  page.cdp = (method, params = {}, sessionId) => lease.sendCommand(method, params, sessionId)
  lease.on('message', (_e, method, params, sessionId) => { if (page.events.length < 5000) page.events.push({ method, params, sessionId }) })
  await page.cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.cdp('Page.enable'); await page.cdp('Runtime.enable')
  await page.cdp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }) // as the agent transport does
  page.ev = async (expr, sessionId) => {
    const r = await page.cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId)
    if (r.exceptionDetails) throw new Error(`page exception: ${(r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text}`)
    return r.result.value
  }
  // a REAL mouse click (CDP Input at the button's centre), like the agent's click tool
  page.click = async (selector) => {
    const pos = await page.ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`)
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
    await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
  }
  page.close = () => { try { lease.release() } catch { /* gone */ } try { win.destroy() } catch { /* gone */ } }
  keepPages.push(page)
  if (url !== null) { await wc.loadURL(url || `${srv.A}/page.html`); await sleep(500) }
  if (seed && url !== null) await page.ev('fx.seed()')
  return page
}

const cookiesOf = async (page) => (await page.cdp('Network.getAllCookies')).cookies
const pk = (c) => (c.partitionKey ? `${c.partitionKey.topLevelSite}|${c.partitionKey.hasCrossSiteAncestor ? 1 : 0}` : '')

/** Everything a person could observe about local state, from independent sources. Values appear only as hashes. */
async function world(page, { frame = true } = {}) {
  const w = {}
  w.ls = sha(await page.ev('fx.lsDump()')); w.ss = sha(await page.ev('fx.ssDump()'))
  w.cookieNames = (await page.ses.cookies.get({})).map((c) => `${c.name}|${c.domain}|${c.path}|${sha(c.value)}`).sort()
  w.cookiesCdp = (await cookiesOf(page)).map((c) => [c.name, c.domain, c.path, pk(c), sha(c.value), c.httpOnly ? 1 : 0, c.secure ? 1 : 0, c.sameSite || '', c.session ? 'S' : Math.round(c.expires)].join('|')).sort()
  if (frame) w.frameLs = sha(await page.ev('fx.frameLsDump()'))
  w.idb = sha(await page.ev('fx.idbDump()')); w.caches = sha(await page.ev('fx.cacheDump()')); w.opfs = sha(await page.ev('fx.opfsDump()')); w.sw = sha(await page.ev('fx.swList()')); w.buckets = sha(await page.ev('fx.bucketDump()'))
  w.history = sha(JSON.stringify([page.wc.navigationHistory.getAllEntries().map((e) => e.url), page.wc.navigationHistory.getActiveIndex()]))
  return w
}
const diffWorlds = (a, b) => Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))

/** One fixture row: seed, snapshot, observe, act (the "click"), diff, revert, then compare the independent oracle with before. */
async function row(name, act, { expect = {}, setup, frame = true, reload = false, midCheck } = {}) {
  if (only && !only.includes(name)) return
  const t0 = Date.now()
  let page
  try {
    page = await openPage()
    if (setup) await setup(page)
    const before = await world(page, { frame })
    const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], log: process.env.TRIAL_TRACE ? (m) => console.log('    [trace]', m) : null })
    const ts = Date.now(); await st.snapshot(); const tSnap = Date.now() - ts
    await st.observe()
    await act(page, st)
    await sleep(350)
    const td = Date.now(); const d = await st.diff(); const tDiff = Date.now() - td
    if (midCheck) await midCheck(page, st, d)
    const tr = Date.now(); const r = await st.revert({ reload }); const tRev = Date.now() - tr
    if (reload) await sleep(700)
    const after = await world(page, { frame })
    const changed = diffWorlds(before, after)
    const mustChange = expect.changed || []
    const residueExpected = expect.residue || []
    check(`${name}: diff saw the effect`, expect.diffNonEmpty === false ? d.empty : !d.empty, JSON.stringify(d).slice(0, 400))
    if (expect.partial) {
      check(`${name}: revert status partial (never exact with residue)`, r.status === 'partial', JSON.stringify(r))
      for (const item of residueExpected) check(`${name}: residue lists ${item}`, r.residue.some((x) => x.includes(item)), JSON.stringify(r.residue))
      check(`${name}: oracle differs only where residue says (${mustChange.join(',') || 'none'})`, changed.every((k) => mustChange.includes(k)), `${changed} vs ${mustChange}`)
    } else {
      check(`${name}: revert status ${expect.status || 'exact'}`, r.status === (expect.status || 'exact'), JSON.stringify(r))
      check(`${name}: independent oracle equals the pre-trial world`, changed.length === 0, `differs in ${changed.join(',')}`)
      check(`${name}: no residue`, r.residue.length === 0, JSON.stringify(r.residue))
    }
    if (expect.reverted) for (const item of expect.reverted) check(`${name}: reverted lists ${item}`, r.reverted.some((x) => x.includes(item)), JSON.stringify(r.reverted))
    check(`${name}: verified by re-snapshot`, r.verified === true, JSON.stringify(r))
    timings[name] = { snapshotMs: tSnap, diffMs: tDiff, revertMs: tRev }
    await st.dispose()
    return { page, d, r, before, after }
  } catch (e) {
    check(`${name}: ran`, false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)
  } finally {
    if (page) page.close()
    timings[name] = { ...(timings[name] || {}), totalMs: Date.now() - t0 }
  }
}

// ------------------------------------------------------------------ rows
async function rowsStorage() {
  const ev = (expr) => (page) => page.ev(expr)
  // an inert click: the diff must be EMPTY and COMPLETE (no coverage gaps on a healthy page), the revert 'none_needed'
  await row('inert-click', ev('fx.ping()'), { expect: { diffNonEmpty: false, status: 'none_needed' }, midCheck: async (page, st, d) => { check('inert-click: diff complete with no coverage gaps on a healthy page', d.complete === true && d.coverage.length === 0, JSON.stringify(d.coverage)); check('inert-click: nothing listed as non-revertible', d.nonRevertible.length === 0, JSON.stringify(d.nonRevertible)) } })
  await row('ls-set', ev('fx.lsSet()'), { reverted: ['dom:local'] })
  await row('ls-update', ev('fx.lsUpdate()'))
  await row('ls-remove', ev('fx.lsRemove()'))
  await row('ls-clear', ev('fx.lsClear()'))
  await row('ls-real-click', async (page) => { await page.click('#b-lsAll') })
  await row('ss-set-update-remove', ev('fx.ssSet()'))
  await row('cookie-doc-set', ev('fx.cookieSet()'))
  await row('cookie-doc-overwrite', ev('fx.cookieOverwrite()'))
  await row('cookie-doc-delete', ev('fx.cookieDelete()'))
  await row('cookie-store-set', ev('fx.cookieStoreSet()'))
  await row('cookie-set-cookie-header', ev('fx.cookieHttp()'))
  await row('chips-partitioned-script', ev('fx.chipsFrame()'))
  await row('chips-partitioned-http', ev('fx.chipsHttpFrame()'))
  await row('oopif-localStorage', ev('fx.frameLs()'), { expect: {} })
  await row('everything-at-once', async (page) => {
    for (const f of ['lsAll', 'ssSet', 'cookieSet', 'cookieOverwrite', 'cookieDelete', 'cookieHttp', 'frameLs', 'chipsFrame', 'chipsHttpFrame', 'pushState3']) await page.ev(`fx.${f}()`)
  })
}

async function rowsObjects() {
  const ev = (expr) => (page) => page.ev(expr)
  await row('idb-new-database', ev('fx.idbNewDb()'), { reverted: ['idb:newdb'] })
  await row('idb-put-existing-autoincrement', ev('fx.idbPut()'), { expect: { partial: true, residue: ['idb:appdb/kv:modified'], changed: ['idb'] } })
  await row('idb-modify-existing-record', ev('fx.idbPutDoc()'), { expect: { partial: true, residue: ['idb:appdb/docs:modified'], changed: ['idb'] } })
  await row('cache-new', ev('fx.cacheNew()'), { reverted: ['cache:trial-cache'] })
  await row('cache-add-entry-to-existing', ev('fx.cacheAddOld()'), { reverted: ['cache:old-cache'] })
  await row('opfs-new-file', ev('fx.opfsNew()'), { reverted: ['opfs:'] })
  await row('opfs-modify-existing', ev('fx.opfsModify()'), { expect: { partial: true, residue: ['pre.txt:modified'], changed: ['opfs'] } })
  await row('bucket-new', ev('fx.bucketNew()'), { reverted: ['bucket:trial-bucket'] })
  await row('pushState-x3', ev('fx.pushState3()'), { reverted: ['history:'], midCheck: async (page, st, d) => { check('pushState-x3: diff counts 3 in-document navigations', d.history.entriesAdded === 3 && d.history.inDocumentNavigations === 3, JSON.stringify(d.history)) } })
  await row('clipboard-writeText', async (page) => { await page.ev('fx.clipboardWrite()') }, {
    setup: async () => { await clipboard.writeText('USER-CLIPBOARD-VALUE') },
    midCheck: async (page, st, d) => { check('clipboard-writeText: diff sees clipboard change', d.clipboard.changed === true, JSON.stringify(d.clipboard)); check('clipboard-writeText: page really wrote it', (await clipboard.readText()) === 'TRIAL-CLIP', 'clipboard unchanged') },
  })
  const clipAfter = await clipboard.readText()
  if (!only || only.includes('clipboard-writeText')) check('clipboard-writeText: user clipboard restored byte for byte', clipAfter === 'USER-CLIPBOARD-VALUE', `restored hash ${sha(clipAfter)}`)
  // E14 (measured by the spike): document.execCommand('copy') is NOT gated by the permission deny handlers and overwrites the clipboard: the snapshot/restore is the control
  await row('clipboard-execCommand-copy', async (page) => { await page.click('#b-execCopy') }, {
    setup: async (page) => { await page.ses.setPermissionRequestHandler((wc, perm, cb) => cb(false)); await clipboard.writeText('USER-CLIPBOARD-2') },
    midCheck: async (page, st, d) => { check('clipboard-execCommand-copy: it really overwrote the clipboard despite deny-all handlers', (await clipboard.readText()) === 'EXEC-COPY', 'clipboard not overwritten'); check('clipboard-execCommand-copy: diff sees clipboard change', d.clipboard.changed === true, JSON.stringify(d.clipboard)) },
  })
  if (!only || only.includes('clipboard-execCommand-copy')) check('clipboard-execCommand-copy: user clipboard restored', (await clipboard.readText()) === 'USER-CLIPBOARD-2', 'not restored')
  // a real click on a button that opens a file chooser: interception records it and shows no native dialog
  if (!only || only.includes('file-chooser-intercepted')) {
    const page = await openPage()
    try {
      const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], log: process.env.TRIAL_TRACE ? (m) => console.log('    [trace]', m) : null })
      await st.snapshot(); await st.observe()
      await page.click('#b-fileInput'); await sleep(500)
      const d = await st.diff()
      check('file-chooser-intercepted: the attempt is recorded (Page.fileChooserOpened) and no dialog blocks the page', d.fileChooser.attempts >= 1 && (await page.ev('fx.ping()')) === 'pong', JSON.stringify(d.fileChooser))
      await st.revert({ reload: false }); await st.dispose()
    } catch (e) { check('file-chooser-intercepted: ran', false, e.stack || e) } finally { page.close() }
  }
}

async function rowsServiceWorker() {
  // (a) register inside a REAL click, script fetch held, then drop: nothing persists
  if (!only || only.includes('sw-register-held-then-drop')) {
    let page
    try {
      page = await openPage()
      const held = []
      page.ses.webRequest.onBeforeRequest({ urls: ['*://*/sw.js'] }, (details, cb) => { held.push(cb) })
      const before = await world(page)
      const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], log: process.env.TRIAL_TRACE ? (m) => console.log('    [trace]', m) : null })
      await st.snapshot(); await st.observe()
      await page.click('#b-swRegister')
      await sleep(900)
      check('sw-held: the script fetch really was held', held.length >= 1, `held=${held.length}`)
      const d = await st.diff()
      for (const cb of held.splice(0)) cb({ cancel: true }) // the drop (WP-A): cancel what was held, THEN revert local state
      await sleep(300)
      const r = await st.revert({ reload: false })
      await sleep(900)
      const after = await world(page)
      check('sw-held: revert not partial', r.status !== 'partial', JSON.stringify(r))
      check('sw-held: no registration persists (page oracle)', after.sw === before.sw, `${(await page.ev('fx.swList()'))}`)
      const later = await page.cdp('ServiceWorker.enable').then(() => true).catch(() => false)
      await sleep(400)
      check('sw-held: no registration persists 1 s later', (await page.ev('fx.swList()')) === '[]', await page.ev('fx.swList()'))
      void later; void d
      await st.dispose()
    } catch (e) { check('sw-held: ran', false, e.stack || e) } finally { if (page) page.close() }
  }
  // (b) register inside a click with NOTHING held: the worker installs; revert unregisters it
  if (!only || only.includes('sw-register-installed-then-revert')) {
    let page
    try {
      page = await openPage()
      const before = await world(page)
      const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], log: process.env.TRIAL_TRACE ? (m) => console.log('    [trace]', m) : null })
      await st.snapshot(); await st.observe()
      await page.click('#b-swRegister')
      await sleep(1500)
      const d = await st.diff()
      check('sw-installed: diff reports the new registration', d.serviceWorkers.registered.length >= 1, JSON.stringify(d.serviceWorkers))
      const r = await st.revert({ reload: false })
      await sleep(800)
      const after = await world(page)
      check('sw-installed: registration unregistered (oracle)', after.sw === before.sw, `${(await page.ev('fx.swList()'))}`)
      check('sw-installed: status exact', r.status === 'exact', JSON.stringify(r))
      await st.dispose()
    } catch (e) { check('sw-installed: ran', false, e.stack || e) } finally { if (page) page.close() }
  }
}

// another tab writes the same key during the trial: compare-and-restore leaves its value
async function rowConcurrent() {
  if (only && !only.includes('concurrent-other-tab')) return
  let page, other
  try {
    page = await openPage()
    other = await openPage({ partition: page.part, seed: false })
    const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], log: process.env.TRIAL_TRACE ? (m) => console.log('    [trace]', m) : null })
    await st.snapshot(); await st.observe()
    await page.ev("fx.lsKey('shared','TRIAL'); fx.lsKey('upd','TRIAL-UPD'); fx.cookieSet()")
    await sleep(300)
    await st.diff() // the decision point: what the trial left
    await other.ev("localStorage.setItem('shared','OTHER-TAB'); localStorage.setItem('other-new','ON'); document.cookie='cnew=OTHER; path=/; max-age=3600'; 1")
    await sleep(300)
    const r = await st.revert({ reload: false })
    const ls = JSON.parse(await page.ev('fx.lsDump()'))
    check('concurrent: the other tab\'s value for the shared key survives', ls.shared === 'OTHER-TAB', JSON.stringify(Object.keys(ls)))
    check('concurrent: the other tab\'s new key survives', ls['other-new'] === 'ON', JSON.stringify(Object.keys(ls)))
    check('concurrent: the trial-only change is reverted', ls.upd === 'u0', JSON.stringify(ls).length)
    const cookie = (await cookiesOf(page)).find((c) => c.name === 'cnew')
    check('concurrent: the other tab\'s cookie overwrite survives', cookie && cookie.value === 'OTHER', JSON.stringify(cookie && sha(cookie.value)))
    check('concurrent: conflicts are reported, not residue', r.conflicts.length >= 2 && r.residue.length === 0, JSON.stringify({ c: r.conflicts, r: r.residue }))
    check('concurrent: status is exact for what the trial owned', r.status === 'exact', JSON.stringify(r))
    await st.dispose()
  } catch (e) { check('concurrent: ran', false, e.stack || e) } finally { if (other) other.close(); if (page) page.close() }
}

// Q-SEC gap 2: the ORDINARY-click snapshot (quarantine-trial.cjs snapshotTab) is reverted ANCHORED: only what the click changed before the post anchor and still
// holds goes back. What the person wrote in the SAME tab afterwards (a key the click never touched, a key the click wrote that the person changed again, a new
// key, a new cookie) stays. Without an anchor nothing is restored. Control: the old whole-snapshot revert undoes the person's later write.
async function rowAnchored() {
  if (only && !only.includes('anchored-ordinary-click')) return
  let page
  const mk = () => createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], log: process.env.TRIAL_TRACE ? (m) => console.log('    [trace]', m) : null })
  const person = "localStorage.setItem('both','PERSON'); localStorage.setItem('upd','PERSON-UPD'); localStorage.setItem('personNew','P'); document.cookie='pcookie=PERSON; path=/; max-age=3600'; 1"
  try {
    page = await openPage()
    // 1. no post anchor: nothing restored, the click's write stays (it never left: the sentinel dropped its request)
    const st0 = mk()
    await st0.snapshot(); await st0.observe()
    await page.ev("fx.lsKey('noanchor','CLICK'); 1")
    await sleep(200)
    const r0 = await st0.revert({ reload: false, anchored: true })
    const ls0 = JSON.parse(await page.ev('fx.lsDump()'))
    check('anchored: no post anchor -> nothing restored (never a whole-snapshot restore)', r0.status === 'partial' && r0.residue.includes('not_reverted:no_post_capture') && ls0.noanchor === 'CLICK', JSON.stringify({ r0, kept: ls0.noanchor === 'CLICK' }))
    await st0.dispose()
    await page.ev("localStorage.removeItem('noanchor'); 1")
    // 2. anchored: the click writes, the anchor is taken (its request held), then the person keeps working in the same tab
    const st = mk()
    await st.snapshot(); await st.observe()
    await page.ev("fx.lsKey('clickKey','CLICK'); fx.lsKey('both','CLICK'); 1")
    await sleep(300)
    await st.diff()
    await sleep(50)
    await page.ev(person)
    await sleep(300)
    const t0 = Date.now()
    const r = await st.revert({ reload: false, anchored: true })
    const ms = Date.now() - t0
    const ls = JSON.parse(await page.ev('fx.lsDump()'))
    const pc = (await cookiesOf(page)).find((c) => c.name === 'pcookie')
    check('anchored: the click\'s own new key is removed', !('clickKey' in ls), JSON.stringify(Object.keys(ls)))
    check('anchored: a key the click wrote and the person changed again keeps the person\'s value', ls.both === 'PERSON', sha(ls.both))
    check('anchored: a key the click never touched keeps the person\'s later write', ls.upd === 'PERSON-UPD', sha(ls.upd))
    check('anchored: the person\'s new key and cookie survive', ls.personNew === 'P' && pc && pc.value === 'PERSON', JSON.stringify({ k: ls.personNew === 'P', c: !!pc }))
    check('anchored: status exact for what the click owned, the person\'s writes are conflicts (not residue)', r.status === 'exact' && r.residue.length === 0 && r.conflicts.length >= 1, JSON.stringify({ s: r.status, c: r.conflicts, r: r.residue }))
    timings['anchored-ordinary-click'] = { revertMs: ms }
    await st.dispose()
    // 3. control: the same sequence with the old (un-anchored) revert rolls back the person's later write to a key the click never touched
    await page.ev("localStorage.setItem('upd','u0'); localStorage.removeItem('both'); localStorage.removeItem('personNew'); 1")
    const st2 = mk()
    await st2.snapshot(); await st2.observe()
    await page.ev("fx.lsKey('clickKey','CLICK'); 1")
    await sleep(300)
    await st2.diff()
    await page.ev("localStorage.setItem('upd','PERSON-UPD'); 1")
    await sleep(300)
    await st2.revert({ reload: false })
    const ls2 = JSON.parse(await page.ev('fx.lsDump()'))
    check('anchored control: the old whole-snapshot revert undid the person\'s write (the bug this closes)', ls2.upd === 'u0', sha(ls2.upd))
    await st2.dispose()
  } catch (e) { check('anchored: ran', false, e.stack || e) } finally { if (page) page.close() }
}

// The click navigates the main frame and the navigation is HELD (WP-A's pipeline participant): MEASURED, the main frame then stops answering CDP Runtime/DOMStorage/IndexedDB/
// CacheStorage/FileSystem. diff() must still see every effect (WebFrameMain fallback) and revert() must work both before and after the wc.stop() that a drop does first.
async function rowsHeldNav() {
  for (const variant of ['held-nav-stop-then-revert', 'held-nav-revert-while-still-held']) {
    if (only && !only.includes(variant)) continue
    let page
    try {
      page = await openPage()
      const held = []
      let holdOn = false
      page.ses.webRequest.onBeforeRequest({ urls: ['*://*/blank.html*'] }, (details, cb) => { if (holdOn && details.resourceType === 'mainFrame') held.push(cb); else cb({}) })
      const before = await world(page)
      const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], log: process.env.TRIAL_TRACE ? (m) => console.log('    [trace]', m) : null })
      await st.snapshot(); await st.observe()
      holdOn = true
      await page.ev('fx.heldAll()')
      await sleep(900)
      const evalHung = await Promise.race([page.cdp('Runtime.evaluate', { expression: '1' }).then(() => false, () => false), sleep(1200).then(() => true)])
      check(`${variant}: the main-frame navigation really is held and CDP Runtime.evaluate hangs (the premise)`, held.length === 1 && evalHung, `held=${held.length} evalHung=${evalHung}`)
      const t0 = Date.now(); const d = await st.diff(); const dMs = Date.now() - t0
      check(`${variant}: diff while held takes < 4 s (every call has a timeout)`, dMs < 4000, `${dMs} ms`)
      check(`${variant}: diff reports the degraded mode`, d.coverage.some((c) => c.startsWith('main_frame_not_answering_cdp')), JSON.stringify(d.coverage))
      check(`${variant}: diff sees DOM storage (page-eval fallback)`, d.dom.totals.added >= 1 && d.dom.totals.changed >= 1 && d.dom.totals.removed >= 1, JSON.stringify(d.dom.totals))
      check(`${variant}: diff sees the child (OOPIF) frame write through its own session`, d.dom.areas.some((a) => !a.firstParty), JSON.stringify(d.dom.areas.map((a) => a.storageKey)))
      check(`${variant}: diff sees cookies, new IDB db, new cache, new OPFS file`, d.cookies.added.length >= 1 && d.idb.newDatabases.length === 1 && d.caches.newCaches.length === 1 && d.opfs.added.length === 1, JSON.stringify({ c: d.cookies.added.length, i: d.idb.newDatabases.length, ca: d.caches.newCaches.length, o: d.opfs.added.length }))
      check(`${variant}: diff sees history entries (3 pushState)`, d.history.entriesAdded === 3, JSON.stringify(d.history))
      let r
      if (variant === 'held-nav-stop-then-revert') {
        page.wc.stop(); for (const cb of held.splice(0)) cb({ cancel: true }); await sleep(200) // the drop (WP-A): wc.stop() first, then cancel
        r = await st.revert({ reload: false })
      } else {
        r = await st.revert({ reload: false })
        page.wc.stop(); for (const cb of held.splice(0)) cb({ cancel: true }); await sleep(200)
      }
      holdOn = false
      const after = await world(page)
      const changed = diffWorlds(before, after)
      check(`${variant}: independent oracle equals the pre-trial world after revert`, changed.length === 0, `differs in ${changed.join(',')}; revert=${JSON.stringify(r)}`)
      check(`${variant}: revert status exact and verified`, r.status === 'exact' && r.verified, JSON.stringify(r))
      timings[variant] = { diffMs: dMs, revertMs: r.ms }
      await st.dispose()
    } catch (e) { check(`${variant}: ran`, false, e.stack || e) } finally { if (page) page.close() }
  }
}

// SORT2 (REAL38): the page of a HELD main-frame navigation can reject (or never answer) navigator.serviceWorker.getRegistrations(): the old document is half torn down. The list used to become
// 'sw_list_unavailable' -> diff.complete=false -> storage_incomplete + state_storage_unavailable -> F9 Ask on a plain page-list choice, and a worker the page already had was read as DELETED.
// The browser-side ServiceWorker watcher (answered by the browser process, replays every existing registration) now gives that list; 'sw_list_via_watcher' says so; nothing else changes.
async function rowsSwListHeld() {
  for (const variant of ['sw-list-rejected-while-held', 'sw-list-rejected-new-worker-while-held']) {
    if (only && !only.includes(variant)) continue
    let page
    try {
      page = await openPage()
      const existing = variant !== 'sw-list-rejected-new-worker-while-held'
      if (existing) { await page.click('#b-swRegister'); await sleep(1800) }
      const held = []; let holdOn = false
      page.ses.webRequest.onBeforeRequest({ urls: ['*://*/blank.html*'] }, (details, cb) => { if (holdOn && details.resourceType === 'mainFrame') held.push(cb); else cb({}) })
      const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A] })
      await st.snapshot(); await st.observe()
      await page.ev("navigator.serviceWorker.getRegistrations = () => Promise.reject(new DOMException('invalid state', 'InvalidStateError'))")
      if (!existing) { await page.click('#b-swRegister'); await sleep(1800) }
      holdOn = true
      await page.ev('fx.heldAll()'); await sleep(900)
      const d = await st.diff()
      if (variant === 'sw-list-rejected-while-held') {
        check(`${variant}: the held navigation is real and the page's list is rejected, the watcher gives it: complete, named`, held.length === 1 && d.complete === true && d.coverage.includes('sw_list_via_watcher') && !d.coverage.includes('sw_list_unavailable'), JSON.stringify({ held: held.length, c: d.complete, cov: d.coverage }))
        check(`${variant}: the page's own worker is NOT read as deleted`, d.serviceWorkers.deleted.length === 0, JSON.stringify(d.serviceWorkers))
      } else {
        check(`${variant}: a worker registered during the trial is still reported (registered), the diff is complete`, held.length === 1 && d.complete === true && d.serviceWorkers.registered.length >= 1 && d.coverage.includes('sw_list_via_watcher'), JSON.stringify({ held: held.length, c: d.complete, sw: d.serviceWorkers, cov: d.coverage }))
      }
      page.wc.stop(); for (const cb of held.splice(0)) cb({ cancel: true }); await sleep(200)
      await st.revert({ reload: false }); await st.dispose()
    } catch (e) { check(`${variant}: ran`, false, e.stack || e) } finally { if (page) page.close() }
  }
}

// The journal wired into a live trial state (what WP-A does): S/W records appended, 'released' mark honoured, in-process recovery through the helper page.
async function rowsJournalWired() {
  const sb = createSecretBox({ safeStorage })
  const kindsOf = async (journal) => { let kinds = ''; await journal.recover(async ({ records }) => { kinds = records.map((r) => r.kind).join(''); return 'skip' }); return kinds }
  // (a) released: a crash after the mark must NOT be rolled back
  if (!only || only.includes('journal-released-not-reverted')) {
    const dir = path.join(UD, 'journal-wired-a'); const journal = createTrialJournal({ dir, secretBox: sb })
    const page = await openPage()
    try {
      const before = await world(page)
      const j = await journal.open({ trialId: 'wired-a', runId: 'r', origins: [srv.A] })
      const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], journal: j })
      await st.snapshot(); await j.fsync(); await st.observe()
      await page.ev('fx.lsAll()'); await page.ev('fx.cookieSet()'); await sleep(300)
      const kinds = await kindsOf(journal)
      check('journal-released: file holds opened + S + W records for the observed writes', /^NS(W)+$/.test(kinds) || /^NSW/.test(kinds), kinds)
      const t0 = process.hrtime.bigint(); st.markReleasedSync(); const releaseMs = Number(process.hrtime.bigint() - t0) / 1e6
      timings['journal-markReleasedSync'] = { ms: Math.round(releaseMs * 10) / 10 }
      await st.dispose(); await j.close({ remove: false }) // "crash" after release: the journal stays on disk
      const stats = await recoverTrials({ journal, session: page.ses })
      const after = await world(page)
      check('journal-released: recovery sees phase released, reverts nothing, deletes the journal', stats.released === 1 && fs.readdirSync(dir).length === 0, JSON.stringify(stats))
      check('journal-released: the approved effects are still there', diffWorlds(before, after).includes('ls') && diffWorlds(before, after).includes('cookiesCdp'), `changed=${diffWorlds(before, after)}`)
    } catch (e) { check('journal-released: ran', false, e.stack || e) } finally { page.close() }
  }
  // (b) in-process recovery: a trial whose revert never ran (lease lost, page gone) is undone from the journal alone
  if (!only || only.includes('journal-recover-in-process')) {
    const dir = path.join(UD, 'journal-wired-b'); const journal = createTrialJournal({ dir, secretBox: sb })
    const page = await openPage()
    try {
      const before = await world(page, { frame: false })
      const j = await journal.open({ trialId: 'wired-b', runId: 'r', origins: [srv.A] })
      const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], journal: j })
      await st.snapshot(); await j.fsync(); await st.observe()
      await page.ev('fx.lsAll()'); await page.ev('fx.ssSet()'); await page.ev('fx.cookieSet()'); await page.ev('fx.cookieOverwrite()'); await page.ev('fx.cookieDelete()'); await sleep(300)
      await st.markPhase('abandoned'); await st.dispose(); await j.close({ remove: false })
      const t0 = Date.now(); const stats = await recoverTrials({ journal, session: page.ses }); const ms = Date.now() - t0
      const after = await world(page, { frame: false })
      const changed = diffWorlds(before, after).filter((k) => k !== 'ss') // sessionStorage is per tab and not journaled (it does not survive a restart)
      check('journal-recover: cookies and localStorage restored through the helper page', changed.length === 0, `differs in ${changed.join(',')} ${JSON.stringify(stats)}`)
      check('journal-recover: journal deleted, one recovered', stats.recovered === 1 && fs.readdirSync(dir).length === 0, JSON.stringify(stats))
      timings['journal-recover-in-process'] = { ms }
    } catch (e) { check('journal-recover: ran', false, e.stack || e) } finally { page.close() }
  }
  // (c) normal drop: revert runs, the caller deletes the journal
  if (!only || only.includes('journal-dropped-removed')) {
    const dir = path.join(UD, 'journal-wired-c'); const journal = createTrialJournal({ dir, secretBox: sb })
    const page = await openPage()
    try {
      const j = await journal.open({ trialId: 'wired-c', runId: 'r', origins: [srv.A] })
      const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], journal: j })
      await st.snapshot(); await j.fsync(); await st.observe(); await page.ev('fx.lsAll()'); await sleep(200)
      const r = await st.revert({ reload: false }); await st.dispose(); await j.close({ remove: true })
      check('journal-dropped: revert exact and journal file gone', r.status === 'exact' && fs.readdirSync(dir).length === 0, JSON.stringify(r))
    } catch (e) { check('journal-dropped: ran', false, e.stack || e) } finally { page.close() }
  }
}

// E14 (measured): window.print() wedges the main frame: CDP AND WebFrameMain.executeJavaScript both hang. Cookies (Network.*) and history still work; nothing in the page's renderer can be read.
// The module must say so (complete:false, coverage, residue) and stay bounded in time, never claim exact. Runs last: the page is unrecoverable.
async function rowPrintWedge() {
  const page = await openPage()
  try {
    const st = createTrialState({ lease: page.lease, wc: page.wc, session: page.ses, origins: [srv.A], log: process.env.TRIAL_TRACE ? (m) => console.log('    [trace]', m) : null })
    await st.snapshot(); await st.observe()
    page.click('#b-printAll').catch(() => {}) // NOT awaited: the mouse-released dispatch never returns while the renderer is inside print()
    await sleep(1500)
    const t0 = Date.now(); const d = await st.diff(); const dMs = Date.now() - t0
    check('print-wedge: diff stays bounded (< 6 s)', dMs < 6000, `${dMs} ms`)
    check('print-wedge: diff says it is incomplete and names the wedge', d.complete === false && d.empty === false && d.coverage.includes('main_frame_wedged'), JSON.stringify({ c: d.complete, e: d.empty, cov: d.coverage }))
    check('print-wedge: cookies (Network.*) are still captured', d.cookies.added.some((c) => c.name === 'cprint'), JSON.stringify(d.cookies.added.map((c) => c.name)))
    const t1 = Date.now(); const r = await st.revert({ reload: false }); const rMs = Date.now() - t1
    check('print-wedge: revert bounded (< 12 s)', rMs < 12000, `${rMs} ms`)
    check('print-wedge: revert is partial, never exact, and lists the wedge', r.status === 'partial' && r.residue.some((x) => x.startsWith('main_frame_wedged')), JSON.stringify(r))
    check('print-wedge: the cookie the trial set was still removed', !(await cookiesOf(page)).some((c) => c.name === 'cprint'), 'cprint remains')
    timings['print-wedge'] = { diffMs: dMs, revertMs: rMs }
    await st.dispose()
  } catch (e) { check('print-wedge: ran', false, e.stack || e) } finally { page.close() }
}

// the wedged renderer can keep the whole Electron process from exiting: run it in a child and kill the tree
async function rowsPrintInChild() {
  if (only && !only.includes('print-wedge')) return
  const ud = path.join(UD, 'print-ud'); fs.mkdirSync(ud, { recursive: true })
  const r = await runChild('print', ud, { pa: 0, pb: 0 }, 'PRINT_CASE_RESULT ')
  const m = /PRINT_CASE_RESULT (\{.*\})/.exec(r.out)
  if (!m) { check('print-wedge: child produced a result', false, r.out.slice(-500)); return }
  const res = JSON.parse(m[1])
  for (const c of res.results) results.push(c)
  Object.assign(timings, res.timings)
}

async function rowReload() {
  const out = await row('reload-after-revert', (page) => page.ev('fx.lsAll()'), { reload: true })
  if (out) check('reload-after-revert: page is alive after reload', true)
}

// Negative control: without a revert the oracle MUST see each effect, otherwise a green row above would prove nothing.
async function rowsControl() {
  if (only && !only.includes('control')) return
  const cases = { lsAll: ['ls'], ssSet: ['ss'], cookieSet: ['cookieNames', 'cookiesCdp'], chipsFrame: ['cookiesCdp'], frameLs: ['frameLs'], idbNewDb: ['idb'], idbPut: ['idb'], cacheNew: ['caches'], opfsNew: ['opfs'], pushState3: ['history'] }
  for (const [fn, expectChanged] of Object.entries(cases)) {
    const page = await openPage()
    try {
      const before = await world(page)
      await page.ev(`fx.${fn}()`); await sleep(200)
      const changed = diffWorlds(before, await world(page))
      check(`control: without revert the oracle sees ${fn} (${expectChanged.join(',')})`, expectChanged.every((k) => changed.includes(k)), `changed=${changed}`)
    } finally { page.close() }
  }
}

// ------------------------------------------------------------------ pure + journal rows
function rowsPure() {
  if (only && !only.includes('pure')) return
  const m = (o) => new Map(Object.entries(o))
  let p = planRestore(m({ a: '1', b: '2' }), m({ a: '1', b: '9', c: 'x' }), m({ a: '1', b: '9', c: 'x' }))
  check('plan: trial-owned changes are restored', p.restore.sort().join() === 'b,c' && !p.conflict.length, JSON.stringify(p))
  p = planRestore(m({ a: '1' }), m({ a: '9' }), m({ a: 'OTHER' }))
  check('plan: a value somebody else wrote after the trial is a conflict', p.conflict.join() === 'a' && !p.restore.length, JSON.stringify(p))
  p = planRestore(m({ a: '1' }), m({ a: '1' }), m({ a: 'OTHER' }), true)
  check('plan: late write with a sibling tab present is a conflict', p.conflict.join() === 'a', JSON.stringify(p))
  p = planRestore(m({ a: '1' }), m({ a: '1' }), m({ a: 'LATE' }), false)
  check('plan: late write with no sibling tab is the trial\'s: restored', p.restore.join() === 'a', JSON.stringify(p))
  p = planRestore(m({ a: '1' }), m({ a: '1' }), m({ a: '1' }))
  check('plan: nothing changed, nothing planned', !p.restore.length && !p.conflict.length, JSON.stringify(p))
}

async function rowsJournal() {
  if (only && !only.includes('journal')) return
  const dir = path.join(UD, 'journal-unit')
  const sb = createSecretBox({ safeStorage })
  check('journal: OS encryption available for the test', sb.available(), 'safeStorage unavailable on this machine: encryption rows below used the memory fallback')
  const journal = createTrialJournal({ dir, secretBox: sb })
  const j = await journal.open({ trialId: 'unit1', runId: 'run-1', origins: ['https://shop.example'] })
  const SECRET = 'PLAINTEXT-SECRET-COOKIE-VALUE-12345'
  await j.append('S', { cookies: [{ name: 'sid', value: SECRET }], dom: [{ sk: 'https://shop.example/', items: [['token', SECRET]] }] })
  await j.append('W', { k: 'c', name: 'sid', domain: 'shop.example', path: '/' })
  await j.fsync()
  await j.close({ remove: false })
  const file = path.join(dir, 'trial-unit1.wal')
  const raw = fs.readFileSync(file)
  check('journal: file exists after fsync', raw.length > 100, String(raw.length))
  check('journal: no plaintext secret, key or cookie name on disk', !raw.includes(SECRET) && !raw.includes('shop.example') && !raw.includes('"sid"') && !raw.toString('latin1').includes('cookies'), 'plaintext found in journal bytes')
  check('journal: each record is framed on its own line', raw.toString('utf8').split('\n').filter(Boolean).length === 4, String(raw.toString('utf8').split('\n').length))
  // torn tail: append garbage as a crash would, everything before it must still read
  fs.appendFileSync(file, 'AAAA-torn-record-no-newline')
  const seen = []
  const out = await journal.recover(async ({ meta, records }) => { seen.push({ meta, kinds: records.map((r) => r.kind) }); check('journal: record payload round-trips after decrypt', JSON.stringify(records.find((r) => r.kind === 'S').payload).includes(SECRET), 'payload lost'); return 'skip' })
  check('journal: torn tail ignored, 3 intact records read (opened, S, W)', seen.length === 1 && seen[0].kinds.join('') === 'NSW', JSON.stringify(seen))
  check('journal: meta carries trial and run', seen[0].meta.trialId === 'unit1' && seen[0].meta.runId === 'run-1', JSON.stringify(seen[0] && seen[0].meta))
  check('journal: skip leaves the file', fs.existsSync(file) && out.skipped === 1, JSON.stringify(out))
  const out2 = await journal.recover(async () => 'done')
  check('journal: done deletes the file', !fs.existsSync(file) && out2.deleted === 1, JSON.stringify(out2))
  // failed handler keeps the journal and counts attempts; the third failure drops it
  const j2 = await journal.open({ trialId: 'unit2', runId: 'r2', origins: [] }); await j2.append('S', { a: 1 }); await j2.fsync(); await j2.close({ remove: false })
  const f1 = await journal.recover(async () => 'failed'); const f2 = await journal.recover(async () => 'failed')
  check('journal: failed twice keeps the file', fs.existsSync(path.join(dir, 'trial-unit2.wal')) && f1.failed === 1 && f2.failed === 1, JSON.stringify([f1, f2]))
  const f3 = await journal.recover(async () => 'failed')
  check('journal: third failure gives up and deletes', !fs.existsSync(path.join(dir, 'trial-unit2.wal')) && f3.deleted === 1, JSON.stringify(f3))
  // close(remove) deletes; an unreadable journal (key cannot be unwrapped) is deleted and counted
  const j3 = await journal.open({ trialId: 'unit3', runId: 'r3', origins: [] }); await j3.close({ remove: true })
  check('journal: close(remove) deletes', !fs.existsSync(path.join(dir, 'trial-unit3.wal')), 'file remains')
  const j4 = await journal.open({ trialId: 'unit4', runId: 'r4', origins: [] }); await j4.append('S', { a: 1 }); await j4.fsync(); await j4.close({ remove: false })
  const f4 = path.join(dir, 'trial-unit4.wal'); const text = fs.readFileSync(f4, 'utf8').split('\n'); const hdr = JSON.parse(text[0]); hdr.wrapped = 'mem:does-not-resolve'; text[0] = JSON.stringify(hdr); fs.writeFileSync(f4, text.join('\n'))
  const u = await journal.recover(async () => { throw new Error('must not be called for an unreadable journal') })
  check('journal: undecryptable journal deleted and counted unreadable', u.unreadable === 1 && !fs.existsSync(f4), JSON.stringify(u))
  // record tampering: flipping a byte makes it unreadable (GCM), reading stops there
  const j5 = await journal.open({ trialId: 'unit5', runId: 'r5', origins: [] }); await j5.append('S', { a: 1 }); await j5.append('W', { k: 'c' }); await j5.fsync(); await j5.close({ remove: false })
  const f5 = path.join(dir, 'trial-unit5.wal'); const l5 = fs.readFileSync(f5, 'utf8').split('\n'); const buf = Buffer.from(l5[2], 'base64'); buf[buf.length - 1] ^= 1; l5[2] = buf.toString('base64'); fs.writeFileSync(f5, l5.join('\n'))
  let kinds = ''
  await journal.recover(async ({ records }) => { kinds = records.map((r) => r.kind).join(''); return 'done' })
  check('journal: a tampered record stops reading at that record', kinds === 'N', kinds)
  await journal.recover(async () => 'done')
  check('journal: directory empty at the end', (await journal.list()).length === 0, JSON.stringify(await journal.list()))
}

// ------------------------------------------------------------------ crash + recovery (child processes)
const killTree = (pid) => { try { spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }) } catch { try { process.kill(pid) } catch { /* gone */ } } }
function runChild(phase, ud, ports, marker) {
  return new Promise((resolve) => {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(process.execPath, [__filename, `--child=${phase}`, `--ud=${ud}`, `--pa=${ports.pa}`, `--pb=${ports.pb}`], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', done = false
    const finish = (code, signal) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, signal, out }) }
    const onData = (d) => { out += d; const at = marker ? out.indexOf(marker) : -1; if (at >= 0 && out.indexOf('\n', at) > at) { finish(null, 'marker'); killTree(child.pid) } }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    const timer = setTimeout(() => { killTree(child.pid); finish(null, 'timeout') }, 90000)
    child.on('exit', (code, signal) => finish(code, signal))
  })
}
const freePort = () => new Promise((resolve) => { const s = require('node:net').createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

async function rowsCrash() {
  if (only && !only.includes('crash-recovery')) return
  const ud = path.join(UD, 'crash-ud'); fs.mkdirSync(ud, { recursive: true })
  const ports = { pa: await freePort(), pb: await freePort() }
  // A real profile already has its safeStorage key on disk (provider keys use it): do the same warm-up in a clean process, then crash a SECOND process.
  const init = await runChild('init', ud, ports)
  check('crash: safeStorage key persisted by a previous clean run (as in a real profile)', fs.existsSync(path.join(ud, 'Local State')), `code=${init.code} out=${init.out.slice(-200)}`)
  const a = await runChild('crash', ud, ports)
  const armed = /CRASH_PHASE_ARMED (\{.*\})/.exec(a.out)
  check('crash: child armed the trial, flushed storage, journal on disk, then was killed', !!armed && (a.signal === 'SIGKILL' || a.code !== 0 || a.signal), `code=${a.code} signal=${a.signal} out=${a.out.slice(-400)}`)
  const jdir = path.join(ud, 'trial-journal')
  const files = fs.existsSync(jdir) ? fs.readdirSync(jdir) : []
  check('crash: encrypted journal survived the kill', files.length === 1 && /^trial-.*\.wal$/.test(files[0]), JSON.stringify(files))
  if (files[0]) check('crash: journal bytes hold no plaintext', !fs.readFileSync(path.join(jdir, files[0])).includes('CRASH-SECRET') && !fs.readFileSync(path.join(jdir, files[0])).includes('crashkey'), 'plaintext in journal')
  const b = await runChild('recover', ud, ports)
  const res = /RECOVER_PHASE_RESULT (\{.*\})/.exec(b.out)
  const rec = res ? JSON.parse(res[1]) : null
  check('crash: recovery process produced a result', !!rec, b.out.slice(-600))
  if (rec) {
    check('crash: trial writes had really reached disk before recovery (flushStorageData mid-trial)', rec.beforeRecovery.lsHasTrialWrites && rec.beforeRecovery.cookieHasTrialWrites, JSON.stringify(rec.beforeRecovery))
    check('crash: recovery reports one journal recovered', rec.stats.recovered === 1 && rec.stats.failed === 0 && rec.stats.unreadable === 0, JSON.stringify(rec.stats))
    check('crash: localStorage restored to the pre-trial value', rec.after.lsEqualsPre, JSON.stringify(rec.after))
    check('crash: cookies restored (overwritten value back, new cookie gone, deleted cookie back)', rec.after.cookiesEqualPre, JSON.stringify(rec.after))
    check('crash: journal deleted after recovery', rec.journalFilesAfter === 0, String(rec.journalFilesAfter))
    check('crash: recovery made no network request to the site (helper fulfilled empty)', rec.serverHitsDuringRecovery === 0, String(rec.serverHitsDuringRecovery))
  }
}

async function childCrash() {
  const ports = { portA: Number(arg('pa')), portB: Number(arg('pb')) }
  srv = await fixture.start(ports)
  const part = 'persist:wpb-crash'
  const ses = session.fromPartition(part)
  const sb = createSecretBox({ safeStorage })
  const journal = createTrialJournal({ dir: path.join(arg('ud'), 'trial-journal'), secretBox: sb })
  const page = await openPage({ partition: part, seed: false })
  // pre-trial state the journal must be able to restore
  await page.ev("localStorage.setItem('crashkey','PRE-VALUE'); localStorage.setItem('crashdel','PRE-DEL'); 1")
  await page.ses.cookies.set({ url: `${srv.A}/`, name: 'crashcookie', value: 'PRE-COOKIE', expirationDate: Math.floor(Date.now() / 1000) + 7200 })
  await page.ses.cookies.set({ url: `${srv.A}/`, name: 'crashgone', value: 'PRE-GONE', expirationDate: Math.floor(Date.now() / 1000) + 7200 })
  await ses.cookies.flushStore(); await ses.flushStorageData()
  const j = await journal.open({ trialId: 'crash1', runId: 'run-crash', origins: [srv.A] })
  const st = createTrialState({ lease: page.lease, wc: page.wc, session: ses, origins: [srv.A], journal: j })
  await st.snapshot(); await j.fsync(); await st.observe()
  // the trial's effects: change, add, delete in both storage kinds
  await page.ev("localStorage.setItem('crashkey','CRASH-SECRET-NEW'); localStorage.setItem('crashnew','CRASH-SECRET-ADDED'); localStorage.removeItem('crashdel'); 1")
  await page.ses.cookies.set({ url: `${srv.A}/`, name: 'crashcookie', value: 'CRASH-SECRET-COOKIE', expirationDate: Math.floor(Date.now() / 1000) + 7200 })
  await page.ses.cookies.set({ url: `${srv.A}/`, name: 'crashnewcookie', value: 'CRASH-SECRET-NEWC', expirationDate: Math.floor(Date.now() / 1000) + 7200 })
  await page.ses.cookies.remove(`${srv.A}/`, 'crashgone')
  await sleep(400)
  await st.markPhase('armed_and_written') // flushes the undo log and fsyncs
  await ses.cookies.flushStore(); await ses.flushStorageData() // the trial's writes reach disk mid-trial
  await sleep(300)
  console.log(`CRASH_PHASE_ARMED ${JSON.stringify({ ok: true })}`)
  process.kill(process.pid, 'SIGKILL')
}

async function childRecover() {
  srv = await fixture.start({ portA: Number(arg('pa')), portB: Number(arg('pb')) })
  const part = 'persist:wpb-crash'
  const ses = session.fromPartition(part)
  const sb = createSecretBox({ safeStorage })
  const jdir = path.join(arg('ud'), 'trial-journal')
  const journal = createTrialJournal({ dir: jdir, secretBox: sb })
  // read the state as the new process finds it (through a helper page at origin A, same as the real recovery would)
  const reader = await openPage({ partition: part, url: null })
  const readState = async () => {
    await reader.wc.loadURL(`${srv.A}/blank.html`)
    const ls = JSON.parse(await reader.ev('JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort()))'))
    const cookies = Object.fromEntries((await reader.ses.cookies.get({})).map((c) => [c.name, c.value]))
    return { ls, cookies }
  }
  const before = await readState()
  srv.hits = {}
  const stats = await recoverTrials({ journal, session: ses })
  const hitsDuring = Object.keys(srv.hits).filter((k) => /__acira_trial_helper__/.test(k)).reduce((n, k) => n + srv.hits[k], 0)
  const after = await readState()
  const pre = { ls: { crashkey: 'PRE-VALUE', crashdel: 'PRE-DEL' }, cookies: { crashcookie: 'PRE-COOKIE', crashgone: 'PRE-GONE' } }
  const lsOnly = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => k.startsWith('crash')))
  const out = {
    stats,
    beforeRecovery: { lsHasTrialWrites: before.ls.crashkey === 'CRASH-SECRET-NEW' && before.ls.crashnew === 'CRASH-SECRET-ADDED' && !('crashdel' in before.ls), cookieHasTrialWrites: before.cookies.crashcookie === 'CRASH-SECRET-COOKIE' && before.cookies.crashnewcookie === 'CRASH-SECRET-NEWC' && !('crashgone' in before.cookies) },
    after: {
      lsEqualsPre: JSON.stringify(Object.entries(lsOnly(after.ls)).sort()) === JSON.stringify(Object.entries(pre.ls).sort()),
      cookiesEqualPre: JSON.stringify(Object.fromEntries(Object.entries(after.cookies).filter(([k]) => k.startsWith('crash')).sort())) === JSON.stringify(Object.fromEntries(Object.entries(pre.cookies).sort())),
      detail: { ls: Object.keys(after.ls), cookies: Object.keys(after.cookies), crashkeyIsPre: after.ls.crashkey === 'PRE-VALUE', crashdelIsPre: after.ls.crashdel === 'PRE-DEL', crashnewGone: !('crashnew' in after.ls), crashkeyIsTrial: after.ls.crashkey === 'CRASH-SECRET-NEW' },
    },
    journalFilesAfter: fs.existsSync(jdir) ? fs.readdirSync(jdir).length : 0,
    serverHitsDuringRecovery: hitsDuring,
  }
  console.log(`RECOVER_PHASE_RESULT ${JSON.stringify(out)}`)
  await srv.close()
  app.exit(0)
}

// ------------------------------------------------------------------ main
async function main() {
  if (CHILD === 'init') { safeStorage.encryptString('warm-up'); setTimeout(() => app.quit(), 300); return }
  if (CHILD === 'crash') { await childCrash(); return }
  if (CHILD === 'recover') { await childRecover(); return }
  if (CHILD === 'print') {
    srv = await fixture.start()
    await rowPrintWedge()
    console.log(`PRINT_CASE_RESULT ${JSON.stringify({ results, timings })}`)
    return
  }
  srv = await fixture.start()
  console.log(`[trial-state-harness] electron ${process.versions.electron} chrome ${process.versions.chrome}; A=${srv.A} B=${srv.B}; userData=${path.relative(REPO, UD)}`)
  rowsPure()
  await rowsControl()
  await rowsJournal()
  await rowsStorage()
  await rowConcurrent()
  await rowAnchored()
  await rowsObjects()
  await rowsServiceWorker()
  await rowsHeldNav()
  await rowsSwListHeld()
  await rowsJournalWired()
  await rowReload()
  await rowsCrash()
  await rowsPrintInChild()
  for (const p of keepPages.splice(0)) p.close()
  await srv.close()
  const failed = results.filter((r) => !r.ok)
  console.log(`TRIAL_STATE_HARNESS_RESULT ${JSON.stringify({ passed: results.length - failed.length, failed: failed.length, total: results.length, failedNames: failed.map((f) => f.name), timings })}`)
  if (!flag('keep')) { try { fs.rmSync(UD, { recursive: true, force: true }) } catch { /* in use */ } }
  app.exit(failed.length ? 1 : 0)
}

app.whenReady().then(main).catch((e) => { console.log(`HARNESS_ERROR ${e && e.stack}`); app.exit(3) })
setTimeout(() => { console.log('HARNESS_WATCHDOG'); app.exit(4) }, 600000).unref()
