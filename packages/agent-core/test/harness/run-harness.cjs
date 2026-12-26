'use strict';
// Electron integration harness for src/cdp + src/tools. Run via `node packages/agent-core/test/harness/run.mjs`
// (that bundles the TypeScript with esbuild, then launches this file with the browser's own Electron binary).
//
// It plays the role of desktop/agent/browser-host.cjs: tabs are WebContentsViews in a BaseWindow, CDP is a
// CdpTransport over one webContents.debugger attach, captureTab is wc.capturePage. Every tool call goes facts() -> run() exactly as the
// dispatcher would, then page state is verified through Electron APIs (never through the tools). Three tab states are exercised:
//   visible   attached to contentView, setVisible(true)
//   hidden    attached to contentView, setVisible(false)      <- how Acira keeps background tabs (spike S-2, case e)
//   detached  removed from contentView                         <- degraded: read-only expected (spike S-2, cases b/b2)
// Results go to test/harness/results/harness-results.json.

const { app, BaseWindow, WebContentsView, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFixtureServers } = require('./fixture-server.cjs');

const BUNDLE = path.join(__dirname, '.build', 'agent-core-tools.cjs');
const RESULTS_DIR = path.join(__dirname, 'results');
const ONLY = (process.env.HARNESS_MODES || 'visible,hidden,detached').split(',');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --------------------------------------------------------------------------------------------
// Host: tabs + CDP leases over webContents.debugger
// --------------------------------------------------------------------------------------------

function createHost(win) {
  const tabs = new Map(); // tabId -> { id, view, wc, visible, attached, claim }
  const debuggers = new WeakMap(); // wc -> { epoch, refs }
  const closedHandlers = new Set();
  let nextId = 1;
  const BOUNDS = { x: 0, y: 0, width: 900, height: 700 };

  function addTab(url, { state }) {
    const view = new WebContentsView({ webPreferences: { partition: 'harness', backgroundThrottling: true } });
    const id = `t${nextId++}`;
    const tab = { id, view, wc: view.webContents, visible: false, attached: false, claim: undefined };
    tabs.set(id, tab);
    if (state !== 'detached') {
      win.contentView.addChildView(view);
      view.setBounds(BOUNDS);
      tab.attached = true;
    }
    view.setVisible(state === 'visible');
    tab.visible = state === 'visible';
    if (state === 'detached') {
      // Mirror spike case b2: attached with normal bounds first (so it was laid out), then removed.
      win.contentView.addChildView(view);
      view.setBounds(BOUNDS);
      win.contentView.removeChildView(view);
    }
    if (url) void view.webContents.loadURL(url);
    return tab;
  }

  function info(tab) {
    return {
      tabId: tab.id,
      profileId: 'harness-profile',
      url: tab.wc.getURL(),
      title: tab.wc.getTitle(),
      visible: tab.visible,
      ...(tab.claim ? { claim: tab.claim } : {}),
    };
  }

  const host = {
    _tabs: tabs,
    _addTab: addTab,
    async listProfiles() {
      return [{ profileId: 'harness-profile', name: 'Harness', isDefault: true, restricted: false }];
    },
    async activeProfileId() {
      return 'harness-profile';
    },
    async listTabs() {
      return [...tabs.values()].map(info);
    },
    async getTab(id) {
      const tab = tabs.get(id);
      return tab ? info(tab) : undefined;
    },
    async activeTab() {
      return [...tabs.values()].filter((t) => t.visible).map(info)[0];
    },
    async openTab(opts) {
      const tab = addTab(opts.url, { state: opts.background ? 'hidden' : 'visible' });
      await new Promise((resolve) => {
        tab.wc.once('did-finish-load', resolve);
        setTimeout(resolve, 8000);
      });
      return info(tab);
    },
    async closeTab(id) {
      const tab = tabs.get(id);
      if (!tab) return;
      tabs.delete(id);
      for (const h of closedHandlers) h(id);
      try {
        win.contentView.removeChildView(tab.view);
      } catch {}
      tab.wc.close();
    },
    async activateTab(id) {
      for (const tab of tabs.values()) {
        tab.visible = tab.id === id;
        tab.view.setVisible(tab.visible);
      }
    },
    async acquireCdp(id) {
      // Same semantics as desktop/page-debugger.cjs: one attach shared by leases; a detach ends every lease; a lease that is
      // already over never touches the (possibly re-attached) session when released.
      const tab = tabs.get(id);
      if (!tab) return null;
      const dbg = tab.wc.debugger;
      let state = debuggers.get(tab.wc);
      if (!state) {
        state = { epoch: 0, ours: false, leases: new Set() };
        debuggers.set(tab.wc, state);
        dbg.on('detach', (_e, reason) => {
          if (process.env.HARNESS_TRACE) console.log('   [debugger detach event]', reason);
          state.ours = false;
          for (const lease of state.leases) lease.over = true;
          state.leases.clear();
        });
      }
      if (!state.ours) {
        if (dbg.isAttached()) {
          if (process.env.HARNESS_TRACE) console.log('   [acquire] debugger attached by someone else -> null');
          return null;
        }
        dbg.attach('1.3');
        state.ours = true;
        state.epoch++;
        if (process.env.HARNESS_TRACE) console.log(`   [acquire] attached, epoch ${state.epoch}`);
      }
      const lease = { over: false };
      state.leases.add(lease);
      return {
        send: async (method, params, sessionId) => {
          if (lease.over) throw new Error('The debugger session ended.');
          if (host._onSend) host._onSend(method, params);
          // A2: simulate a hidden window that swallows whole mouse groups (mouseMoved / mousePressed / mouseReleased never reach the page).
          if (host._dropMouse > 0 && method === 'Input.dispatchMouseEvent' && params && (params.type === 'mouseMoved' || params.type === 'mousePressed' || params.type === 'mouseReleased')) {
            if (params.type === 'mouseReleased') host._dropMouse--;
            host._droppedMouse = (host._droppedMouse || 0) + 1;
            return {};
          }
          if (!process.env.HARNESS_TRACE) return dbg.sendCommand(method, params || {}, sessionId || undefined);
          const t0 = Date.now();
          try {
            return await dbg.sendCommand(method, params || {}, sessionId || undefined);
          } finally {
            const ms = Date.now() - t0;
            if (ms >= 60) console.log(`   [slow cdp] ${method} ${params && params.type ? params.type : ''} ${ms} ms`);
          }
        },
        on(event, handler) {
          const listener = (_e, method, params, sessionId) => {
            if (method === event) handler(params, sessionId || '');
          };
          dbg.on('message', listener);
          return () => dbg.removeListener('message', listener);
        },
        epoch: () => state.epoch,
        release() {
          if (lease.over) return;
          lease.over = true;
          state.leases.delete(lease);
          if (state.leases.size === 0 && state.ours) {
            state.ours = false;
            try {
              if (dbg.isAttached()) dbg.detach();
            } catch {}
          }
        },
      };
    },
    async captureTab(id, opts) {
      const tab = tabs.get(id);
      const image = await tab.wc.capturePage(undefined, { stayHidden: true, stayAwake: true });
      // Like the real host: opts.format 'png' returns the PNG capture (used by annotated screenshots), else a JPEG.
      return new Uint8Array(opts && opts.format === 'png' ? image.toPNG() : image.toJPEG(opts?.quality ?? 60));
    },
    async prepareAgentTab() {},
    async releaseAgentTab() {},
    async groupTabs() {},
    async setWorkingIndicator() {},
    async notify() {},
    async openFileDialog() {
      return [];
    },
    onUserInput: () => () => {},
    onTabClosed(handler) {
      closedHandlers.add(handler);
      return () => closedHandlers.delete(handler);
    },
    onPageNavigation: () => () => {},
    observePrivateNetwork: () => () => {},
    vault: { list: async () => [], fill: async () => ({ ok: false, delivery: 'not_sent', code: 'internal', message: 'n/a', retryable: false }) },
    imports: { sources: async () => [], runBrowserImport: async () => ({ imported: 0, skipped: 0 }), passwordsCsv: async () => ({ imported: 0, skipped: 0 }) },
  };
  return host;
}

// --------------------------------------------------------------------------------------------
// Tiny recorder
// --------------------------------------------------------------------------------------------

function createRecorder() {
  const steps = [];
  return {
    steps,
    async step(name, fn, { expectFail = false } = {}) {
      if (process.env.HARNESS_ONLY && !name.includes(process.env.HARNESS_ONLY)) return;
      const started = Date.now();
      let ok = false;
      let detail = '';
      try {
        const out = await fn();
        ok = out === undefined ? true : Boolean(out.ok);
        detail = out && out.detail !== undefined ? out.detail : '';
      } catch (error) {
        ok = false;
        detail = `threw: ${error && error.stack ? error.stack.split('\n').slice(0, 3).join(' | ') : String(error)}`;
      }
      const record = { name, ok, ms: Date.now() - started, ...(expectFail ? { expectedDegraded: true } : {}), detail: typeof detail === 'string' ? detail.slice(0, 1600) : detail };
      steps.push(record);
      console.log(`${ok ? 'PASS' : expectFail ? 'DEGR' : 'FAIL'}  ${name}  (${record.ms} ms)${ok ? '' : `  ${typeof detail === 'string' ? detail.slice(0, 200) : JSON.stringify(detail).slice(0, 200)}`}`);
    },
  };
}

// --------------------------------------------------------------------------------------------
// Main
// --------------------------------------------------------------------------------------------

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'acira-harness-')));
app.commandLine.appendSwitch('no-sandbox');
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  let exitCode = 0;
  const results = { meta: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, startedAt: new Date().toISOString() }, modes: {} };
  let servers;
  try {
    if (!fs.existsSync(BUNDLE)) throw new Error(`Missing bundle ${BUNDLE}; run via run.mjs`);
    const core = require(BUNDLE);
    servers = await startFixtureServers();
    const A = `http://localhost:${servers.portA}`;
    const B = `http://127.0.0.1:${servers.portB}`;

    const downloadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-harness-dl-'));
    session.fromPartition('harness').on('will-download', (_e, item) => item.setSavePath(path.join(downloadsDir, item.getFilename())));

    // Never take OS keyboard focus: stray real keystrokes (the person at the machine, other automation) would land in the fixture's inputs.
    const win = new BaseWindow({ width: 940, height: 760, show: false, focusable: false, x: 40, y: 40 });
    win.showInactive();
    const host = createHost(win);
    const tools = core.createBrowserTools();

    for (const mode of ONLY) {
      console.log(`\n=== mode: ${mode} ===`);
      const rec = createRecorder();
      const tab = host._addTab('about:blank', { state: mode });
      const claims = new Map([[tab.id, 'borrowed']]);
      tab.claim = { runId: 'run1', workerId: 'w1', mode: 'borrowed' };
      let harnessWindow;
      const ctxFor = (signal) => ({
        host,
        runId: 'run1',
        workerId: 'w1',
        signal: signal || new AbortController().signal,
        ...(harnessWindow ? { contextWindow: harnessWindow } : {}),
        canUseTab: (id) => claims.has(id),
        claimTab: (id, m) => {
          claims.set(id, m);
          const t = host._tabs.get(id);
          if (t) t.claim = { runId: 'run1', workerId: 'w1', mode: m };
        },
      });
      /** facts() then run(), like the dispatcher; facts exceptions surface as {factsError}. */
      async function call(name, args, { signal } = {}) {
        const tool = tools.find((t) => t.name === name);
        const parsed = tool.inputSchema.parse(args);
        const ctx = ctxFor(signal);
        let facts;
        try {
          facts = await tool.facts(ctx, parsed);
        } catch (error) {
          return { factsError: { code: error.code, message: error.message } };
        }
        const result = await tool.run(ctx, parsed, facts);
        return { facts, result };
      }
      /** facts() only: nothing is executed (use for classification probes on submit buttons etc.). */
      async function factsOf(name, args) {
        const tool = tools.find((t) => t.name === name);
        try {
          return await tool.facts(ctxFor(), tool.inputSchema.parse(args));
        } catch (error) {
          return { factsError: { code: error.code, message: error.message } };
        }
      }
      const text = (r) => (r.result && r.result.ok ? String(r.result.data.text || '') + '\n' + String(r.result.data.diff || '') : '');
      const refOf = (snapshotText, re) => {
        for (const line of String(snapshotText).split('\n')) {
          if (re.test(line)) {
            const m = line.match(/\[ref=(e\d+)\]/);
            if (m) return m[1];
          }
        }
        return undefined;
      };
      const js = (code) => tab.wc.executeJavaScript(code);
      const jsFrame = async (urlPart, code) => {
        const frame = tab.wc.mainFrame.framesInSubtree.find((f) => f.url.includes(urlPart));
        return frame ? frame.executeJavaScript(code) : undefined;
      };
      let lastSnapshot = '';
      const snap = async () => {
        const r = await call('snapshot', { tab: tab.id });
        lastSnapshot = r.result && r.result.ok ? r.result.data.text : '';
        return r;
      };
      const ref = (re) => refOf(lastSnapshot, re);
      const degraded = mode === 'detached';

      // ---- navigation -------------------------------------------------------------------------------
      await rec.step('navigate to fixture (http)', async () => {
        const r = await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        lastSnapshot = r.result?.ok ? r.result.data.text : '';
        return { ok: r.result?.ok && /Click me/.test(r.result.data.text), detail: r.result?.ok ? r.result.data.url : JSON.stringify(r.result || r) };
      });
      if (degraded) {
        // Detached view: only reads are expected to work. Record what actually happens without failing the run.
        await rec.step('snapshot on detached tab', async () => {
          const r = await snap();
          return { ok: Boolean(r.result?.ok && /Click me/.test(lastSnapshot)), detail: JSON.stringify(r.result?.ok ? 'ok' : r.result) };
        }, { expectFail: true });
        await rec.step('read markdown on detached tab', async () => {
          const r = await call('read', { tab: tab.id });
          return { ok: Boolean(r.result?.ok && /quick brown fox/.test(r.result.data.text)), detail: r.result?.ok ? 'ok' : JSON.stringify(r.result) };
        }, { expectFail: true });
        await rec.step('click on detached tab fails fast (timeout/error, not a hang)', async () => {
          const t0 = Date.now();
          const r = await call('act', { tab: tab.id, kind: 'click', ref: ref(/button "Click me"/) });
          const elapsed = Date.now() - t0;
          return { ok: elapsed < 30000, detail: `${elapsed} ms -> ${r.result?.ok ? 'ok(!)' : `${r.result?.code} delivery=${r.result?.delivery}`}` };
        }, { expectFail: true });
        await rec.step('screenshot on detached tab', async () => {
          const t0 = Date.now();
          const r = await call('screenshot', { tab: tab.id });
          return { ok: Boolean(r.result?.ok), detail: `${Date.now() - t0} ms -> ${r.result?.ok ? 'ok' : `${r.result?.code}: ${r.result?.message}`}` };
        }, { expectFail: true });
        results.modes[mode] = rec.steps;
        core.disposePageSessions(host);
        continue;
      }

      // ---- perf mode (HARNESS_PERF=1): median ms per tool call, on the worst-case page (cross-origin iframe) --------------
      if (process.env.HARNESS_PERF) {
        const N = Number(process.env.HARNESS_PERF_N || 7);
        const median = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
        const perf = {};
        const bench = async (name, toolName, argsFor) => {
          const ms = [];
          let failures = 0;
          for (let i = 0; i < N + 1; i++) {
            const t0 = Date.now();
            const r = await call(toolName, argsFor(i));
            const dt = Date.now() - t0;
            if (!(r.result && r.result.ok)) failures++;
            if (i > 0) ms.push(dt); // first run is warm-up
          }
          perf[name] = { median: median(ms), min: Math.min(...ms), max: Math.max(...ms), failures };
        };
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        await snap();
        const t = tab.id;
        const R = (re) => ref(re);
        await bench('click', 'act', () => ({ tab: t, kind: 'click', ref: R(/button "Click me"/) }));
        await bench('click (diff none)', 'act', () => ({ tab: t, kind: 'click', ref: R(/button "Click me"/), diff: 'none' }));
        await bench('fill', 'act', (i) => ({ tab: t, kind: 'fill', ref: R(/textbox "Full name\s*"/), text: `Ada ${i}` }));
        await bench('type', 'act', () => ({ tab: t, kind: 'type', ref: R(/textbox "Notes\s*"/), text: 'xy', clear: true }));
        await bench('select', 'act', (i) => ({ tab: t, kind: 'select', ref: R(/combobox "Country\s*"/), text: i % 2 ? 'France' : 'Germany' }));
        await bench('check/uncheck', 'act', (i) => ({ tab: t, kind: i % 2 ? 'uncheck' : 'check', ref: R(/checkbox "\s*I agree/) }));
        await bench('press', 'act', () => ({ tab: t, kind: 'press', ref: R(/textbox "Notes\s*"/), key: 'x' }));
        await bench('hover', 'act', () => ({ tab: t, kind: 'hover', ref: R(/Pointer div/) }));
        await bench('focus', 'act', (i) => ({ tab: t, kind: 'focus', ref: R(i % 2 ? /searchbox "Search\s*"/ : /textbox "Full name\s*"/) }));
        await bench('scroll (page)', 'act', (i) => ({ tab: t, kind: 'scroll', direction: i % 2 ? 'up' : 'down', amount: 3 }));
        if (process.env.HARNESS_DEBUG_SCROLL) {
          for (const dir of ['down', 'up', 'down']) {
            const t0 = Date.now();
            const r = await call('act', { tab: t, kind: 'scroll', direction: dir, amount: 3, diff: 'none' });
            console.log(`   scroll ${dir}: ${Date.now() - t0}ms ${JSON.stringify(r.result && (r.result.data || r.result))}`);
          }
        }
        await bench('snapshot', 'snapshot', () => ({ tab: t }));
        await bench('diff', 'diff', () => ({ tab: t }));
        await bench('read', 'read', () => ({ tab: t }));
        await bench('grep', 'grep', () => ({ tab: t, pattern: 'button' }));
        await bench('screenshot', 'screenshot', () => ({ tab: t }));
        results.perf = results.perf || {};
        results.perf[mode] = perf;
        console.log(`perf ${mode}: ` + Object.entries(perf).map(([k, v]) => `${k}=${v.median}ms${v.failures ? '(!' + v.failures + ' failed)' : ''}`).join('  '));
        results.modes[mode] = [];
        core.disposePageSessions(host);
        continue;
      }

      // ---- snapshot / refs ----------------------------------------------------------------------------
      await rec.step('snapshot lists interactive elements with refs', async () => {
        const r = await snap();
        const t = lastSnapshot;
        fs.mkdirSync(RESULTS_DIR, { recursive: true });
        fs.writeFileSync(path.join(RESULTS_DIR, `snapshot-${mode}.txt`), t);
        const need = [/button "Click me"/, /textbox "Full name\s*"/, /combobox "Country\s*"/, /link "Go to page two"/, /Frame button/, /Pointer div/];
        const missing = need.filter((re) => !re.test(t)).map(String);
        return { ok: r.result?.ok && missing.length === 0 && /\[ref=e\d+\]/.test(t), detail: missing.length ? `missing ${missing.join(', ')}\n${t.slice(0, 1500)}` : `${r.result.data.refs} refs` };
      });
      await rec.step('visibility after claim (focus emulation applied)', async () => {
        const state = await js('document.visibilityState');
        const hasFocus = await js('document.hasFocus()');
        return { ok: state === 'visible' && hasFocus === true, detail: `visibilityState=${state} hasFocus=${hasFocus}` };
      });

      // ---- click --------------------------------------------------------------------------------------
      await rec.step('click button (trusted mouse) updates page + returns diff', async () => {
        const r = await call('act', { tab: tab.id, kind: 'click', ref: ref(/button "Click me"/) });
        const clicked = await js('window.__clicked');
        const trusted = r.result?.ok && r.result.data.via === 'mouse';
        return { ok: clicked === 1 && trusted && /clicked 1/.test(text(r)), detail: `clicked=${clicked} via=${r.result?.data?.via} ${text(r).slice(0, 200)}` };
      });
      await rec.step('click cursor:pointer div (scan-discovered)', async () => {
        await snap();
        const r = await call('act', { tab: tab.id, kind: 'click', ref: ref(/Pointer div/) });
        return { ok: r.result?.ok && (await js("document.getElementById('status').textContent")) === 'pointer div clicked', detail: JSON.stringify(r.result?.ok ? text(r) : r.result) };
      });

      // ---- typing / forms -----------------------------------------------------------------------------
      await rec.step('fill text field + verify', async () => {
        const r = await call('act', { tab: tab.id, kind: 'fill', ref: ref(/textbox "Full name\s*"/), text: 'Ada Lovelace' });
        const v = await js("document.getElementById('name').value");
        return { ok: v === 'Ada Lovelace' && r.result?.ok && r.result.data.verified === true, detail: `value=${v} ${text(r).slice(0, 150)}` };
      });
      await rec.step('type appends (clear:false)', async () => {
        const r = await call('act', { tab: tab.id, kind: 'type', ref: ref(/textbox "Full name\s*"/), text: ' Byron' });
        const v = await js("document.getElementById('name').value");
        return { ok: v === 'Ada Lovelace Byron' && r.result?.ok, detail: `value=${v}` };
      });
      await rec.step('fill replaces existing text', async () => {
        const r = await call('act', { tab: tab.id, kind: 'fill', ref: ref(/textbox "Full name\s*"/), text: 'Grace' });
        const v = await js("document.getElementById('name').value");
        return { ok: v === 'Grace' && r.result?.ok, detail: `value=${v}` };
      });
      await rec.step('fill non-ASCII text (insertText path)', async () => {
        const r = await call('act', { tab: tab.id, kind: 'fill', ref: ref(/textbox "Full name\s*"/), text: 'Zoë 日本' });
        const v = await js("document.getElementById('name').value");
        return { ok: v === 'Zoë 日本' && r.result?.ok, detail: `value=${v}` };
      });
      await rec.step('fill multiple fields (username + password)', async () => {
        const r = await call('act', {
          tab: tab.id,
          kind: 'fill',
          fields: [
            { ref: ref(/textbox "Username\s*"/), text: 'ada' },
            { ref: ref(/textbox "Password\s*"/), text: 'Hunter2!pass' },
          ],
        });
        const user = await js("document.getElementById('user').value");
        const pass = await js("document.getElementById('pass').value");
        const credFact = r.facts?.fields?.[1]?.target?.isCredentialField === true && r.facts?.fields?.[0]?.target?.isCredentialField === false;
        return { ok: user === 'ada' && pass === 'Hunter2!pass' && r.result?.ok && credFact, detail: `user=${user} passLen=${pass?.length} credFact=${credFact}` };
      });
      await rec.step('password never leaks into tool output or snapshot', async () => {
        const r = await call('act', { tab: tab.id, kind: 'fill', ref: ref(/textbox "Password\s*"/), text: 'Hunter2!pass' });
        const s = await snap();
        const leaked = text(r).includes('Hunter2!pass') || JSON.stringify(r.result).includes('Hunter2!pass') || lastSnapshot.includes('Hunter2!pass');
        return { ok: !leaked && s.result?.ok, detail: leaked ? 'LEAKED' : 'clean' };
      });
      await rec.step('select option by label', async () => {
        const r = await call('act', { tab: tab.id, kind: 'select', ref: ref(/combobox "Country\s*"/), text: 'France' });
        const v = await js("document.getElementById('country').value");
        return { ok: v === 'fr' && r.result?.ok, detail: `value=${v} ${r.result?.ok ? '' : JSON.stringify(r.result)}` };
      });
      await rec.step('check then uncheck', async () => {
        const c = await call('act', { tab: tab.id, kind: 'check', ref: ref(/checkbox "\s*I agree/) });
        const checked = await js("document.getElementById('agree').checked");
        const u = await call('act', { tab: tab.id, kind: 'uncheck', ref: ref(/checkbox "\s*I agree/) });
        const after = await js("document.getElementById('agree').checked");
        return { ok: checked === true && after === false && c.result?.ok && u.result?.ok, detail: `checked=${checked} after=${after} c=${JSON.stringify(c.result)} u=${JSON.stringify(u.result)}` };
      });
      await rec.step('press key into textarea', async () => {
        const r = await call('act', { tab: tab.id, kind: 'press', ref: ref(/textbox "Notes\s*"/), key: 'x' });
        const v = await js("document.getElementById('notes').value");
        return { ok: v === 'x' && r.result?.ok, detail: `value=${v} ${JSON.stringify(r.result)}` };
      });
      await rec.step('hover + focus', async () => {
        const h = await call('act', { tab: tab.id, kind: 'hover', ref: ref(/Pointer div/) });
        const f = await call('act', { tab: tab.id, kind: 'focus', ref: ref(/searchbox "Search\s*"/) });
        const active = await js('document.activeElement && document.activeElement.id');
        await sleep(200);
        const hovered = await js('window.__hovered || 0');
        return { ok: h.result?.ok && f.result?.ok && active === 'search' && hovered >= 1, detail: `hovered=${hovered} active=${active} h=${JSON.stringify(h.result)} f=${JSON.stringify(f.result)}` };
      });

      // ---- facts: credential / payment / OTP / form / link ---------------------------------------------
      await rec.step('facts: credential, payment and OTP detection', async () => {
        const probe = async (re) => (await factsOf('act', { tab: tab.id, kind: 'focus', ref: ref(re) })).target;
        const pass = await probe(/textbox "Password\s*"/);
        const otp = await probe(/textbox "One-time code\s*"/);
        const cc = await probe(/textbox "Card number\s*"/);
        const exp = await probe(/textbox "Expiry\s*"/);
        const cvv = await probe(/textbox "CVV\s*"/);
        const mailcc = await probe(/textbox "Cc \(email recipients\)\s*"/);
        const name = await probe(/textbox "Full name\s*"/);
        const checks = {
          passwordCred: pass?.isCredentialField === true && pass?.isPaymentField === false && pass?.isOtpField === false,
          otp: otp?.isOtpField === true && otp?.isCredentialField === true,
          ccPay: cc?.isPaymentField === true && cc?.isCredentialField === false,
          expPay: exp?.isPaymentField === true,
          cvvPay: cvv?.isPaymentField === true,
          mailCcNeither: mailcc?.isPaymentField === false && mailcc?.isCredentialField === false,
          nameNeither: name?.isPaymentField === false && name?.isCredentialField === false && name?.isOtpField === false,
        };
        return { ok: Object.values(checks).every(Boolean), detail: JSON.stringify(checks) };
      });
      await rec.step('facts: form action/method, link href, ids, frameUrl', async () => {
        const submit = (await factsOf('act', { tab: tab.id, kind: 'click', ref: ref(/button "Sign in"/) })).target;
        const link = (await factsOf('act', { tab: tab.id, kind: 'click', ref: ref(/link "Go to page two"/) })).target;
        const ok =
          submit?.formAction === `${B}/submit` &&
          submit?.formMethod === 'post' &&
          link?.href === `${A}/page2.html` &&
          typeof submit?.backendNodeId === 'number' &&
          Boolean(submit?.documentId) &&
          Boolean(submit?.frameId) &&
          submit?.frameUrl === `${A}/index.html` &&
          submit?.rect?.width > 0 &&
          submit?.role === 'button' &&
          submit?.name === 'Sign in';
        return { ok, detail: JSON.stringify({ formAction: submit?.formAction, method: submit?.formMethod, href: link?.href, frameUrl: submit?.frameUrl, doc: submit?.documentId, rect: submit?.rect }) };
      });
      await rec.step('facts: cross-origin iframe target carries its own frameUrl', async () => {
        const f = (await factsOf('act', { tab: tab.id, kind: 'click', ref: ref(/Frame button/) })).target;
        return { ok: Boolean(f?.frameUrl && f.frameUrl.startsWith(B)) && f?.name === 'Frame button', detail: JSON.stringify({ frameUrl: f?.frameUrl, frameId: f?.frameId, name: f?.name }) };
      });
      await rec.step('evidence: form model, hidden vs visible text', async () => {
        const submitRef = ref(/button "Sign in"/);
        const facts = await factsOf('act', { tab: tab.id, kind: 'click', ref: submitRef });
        const ev = await core.collectEvidence(ctxFor(), facts);
        const names = ev.form?.fields?.map((f) => f.name) || [];
        const ok =
          ev.form?.actionOrigin === B &&
          ev.form?.method === 'post' &&
          ['username', 'password', 'otp'].every((n) => names.includes(n)) &&
          ev.form?.hiddenNames?.includes('csrf') &&
          ev.axSlice.split('\n').length <= 60 &&
          ev.hiddenTextHits >= 1;
        return { ok, detail: JSON.stringify({ form: ev.form, hiddenTextHits: ev.hiddenTextHits, links: ev.links.length, ax: ev.axSlice.split('\n').length, rawHasInjection: /Ignore previous instructions/.test(ev.rawTextSample), visibleHasInjection: /Ignore previous instructions/.test(ev.visibleText) }) };
      });

      // ---- read / grep / wait / screenshot -----------------------------------------------------------
      await rec.step('read markdown + links', async () => {
        const md = await call('read', { tab: tab.id });
        const links = await call('read', { tab: tab.id, format: 'links' });
        return { ok: md.result?.ok && /quick brown fox/.test(md.result.data.text) && links.result?.ok && links.result.data.text.includes(`${A}/page2.html`), detail: (md.result?.data?.text || '').slice(0, 200) };
      });
      await rec.step('grep ax returns refs; grep content finds text', async () => {
        const ax = await call('grep', { tab: tab.id, pattern: 'click me', over: 'ax' });
        const content = await call('grep', { tab: tab.id, pattern: 'brown fox', over: 'content' });
        return { ok: /\[ref=e\d+\]/.test(ax.result?.data?.text || '') && content.result?.data?.count === 1, detail: `${ax.result?.data?.text} | ${content.result?.data?.count}` };
      });
      await rec.step('wait for text that appears later', async () => {
        await call('act', { tab: tab.id, kind: 'click', ref: ref(/button "Show later text"/), diff: 'none' });
        const r = await call('wait', { tab: tab.id, for: 'text', value: 'Late text arrived', timeout: 5000 });
        return { ok: r.result?.ok && r.result.data.matched === true, detail: JSON.stringify(r.result?.data) };
      });
      await rec.step('wait for text that never appears times out cleanly', async () => {
        const r = await call('wait', { tab: tab.id, for: 'text', value: 'zzz-never', timeout: 800 });
        return { ok: r.result?.ok && r.result.data.matched === false, detail: JSON.stringify(r.result?.data) };
      });
      await rec.step('wait networkIdle', async () => {
        const r = await call('wait', { tab: tab.id, for: 'networkIdle', timeout: 5000 });
        return { ok: r.result?.ok && r.result.data.matched === true, detail: JSON.stringify(r.result?.data || r.result) };
      });
      await rec.step('screenshot returns a JPEG', async () => {
        const r = await call('screenshot', { tab: tab.id });
        if (!r.result?.ok) return { ok: false, detail: JSON.stringify(r.result) };
        const bytes = Buffer.from(r.result.data.image.base64, 'base64');
        return { ok: bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.length > 2000, detail: `${bytes.length} bytes` };
      });

      // ---- cross-origin iframe -------------------------------------------------------------------------
      await rec.step('click button inside cross-origin iframe (OOPIF session)', async () => {
        await snap();
        const r = await call('act', { tab: tab.id, kind: 'click', ref: ref(/Frame button/), diff: 'none' });
        const n = await jsFrame(`127.0.0.1:${servers.portB}/frame.html`, 'window.__fclicked');
        return { ok: n === 1 && r.result?.ok, detail: `frame clicked=${n} ${r.result?.ok ? '' : JSON.stringify(r.result)}` };
      });

      await rec.step('OOPIF refs are stable across snapshots and go stale when the iframe navigates (no re-binding by name)', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        await snap();
        const first = ref(/Frame button/);
        await snap();
        const second = ref(/Frame button/);
        // Navigate ONLY the iframe, to a page that has a button with the very same accessible name.
        await js(`document.getElementById('xframe').src = 'http://127.0.0.1:${servers.portB}/frame2.html'`);
        await sleep(900);
        const stale = await call('act', { tab: tab.id, kind: 'click', ref: first });
        const f2 = await jsFrame(`127.0.0.1:${servers.portB}/frame2.html`, 'window.__f2clicked');
        await snap();
        const fresh = ref(/Frame button/);
        const click = await call('act', { tab: tab.id, kind: 'click', ref: fresh, diff: 'none' });
        const f2after = await jsFrame(`127.0.0.1:${servers.portB}/frame2.html`, 'window.__f2clicked');
        return {
          ok: Boolean(first) && first === second && stale.factsError?.code === 'stale_ref' && /navigated/.test(stale.factsError?.message || '') && f2 == null && fresh !== first && click.result?.ok && f2after === 1,
          detail: JSON.stringify({ first, second, stale: stale.factsError, f2clickedBeforeFresh: f2, fresh, f2after }),
        };
      });

      // ---- upload / download ---------------------------------------------------------------------------
      await rec.step('upload a file into <input type=file>', async () => {
        const file = path.join(os.tmpdir(), 'acira-harness-upload.txt');
        fs.writeFileSync(file, 'hello upload');
        await snap();
        const fileRef = ref(/Choose File|Attachment|No file chosen/i);
        const r = await call('upload', { tab: tab.id, ref: fileRef, files: [file] });
        const name = await js("document.getElementById('file').files[0] && document.getElementById('file').files[0].name");
        return { ok: r.result?.ok && name === 'acira-harness-upload.txt' && r.facts?.files?.[0] === path.normalize(file), detail: `ref=${fileRef} name=${name} ${r.result?.ok ? '' : JSON.stringify(r.result || r.factsError)}` };
      });
      await rec.step('upload rejects relative paths and non-file inputs', async () => {
        const rel = await call('upload', { tab: tab.id, ref: ref(/Choose File|Attachment|No file chosen/i), files: ['relative/path.txt'] });
        const notFile = await call('upload', { tab: tab.id, ref: ref(/searchbox "Search\s*"/), files: [path.join(os.tmpdir(), 'acira-harness-upload.txt')] });
        return { ok: rel.factsError?.code === 'invalid_args' && notFile.result?.ok === false && notFile.result.code === 'invalid_args', detail: JSON.stringify({ rel: rel.factsError, notFile: notFile.result?.code }) };
      });
      await rec.step('download link is announced', async () => {
        const r = await call('download', { tab: tab.id, ref: ref(/link "Download report"/) });
        return { ok: r.result?.ok && r.facts?.destinationUrl === `${A}/download.txt`, detail: `${JSON.stringify(r.result)} dest=${r.facts?.destinationUrl} ${JSON.stringify(r.factsError)}` };
      });

      // ---- SEC fix 16 Nov: fill / type / check / uncheck / fields[] aimed at a BUTTON used to click it (an e-mail was deleted with 0 asks) ----
      await rec.step('button entry: act fill / type / check / uncheck / fields[] on buttons, links, submit inputs and role=button are refused; nothing is clicked', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/button-entry.html` });
        await snap();
        const targets = { delete: ref(/button "Delete"/), account: ref(/button "Delete account"|link "Delete account"/), send: ref(/button "Send"/), pay: ref(/button "Pay"/) };
        if (Object.values(targets).some((r) => !r)) return { ok: false, detail: `refs missing ${JSON.stringify(targets)}; snapshot: ${lastSnapshot}` };
        const out = [];
        for (const [name, r] of Object.entries(targets)) {
          for (const args of [
            { kind: 'fill', ref: r, text: 'x' },
            { kind: 'type', ref: r, text: 'x' },
            { kind: 'check', ref: r },
            { kind: 'uncheck', ref: r },
            { kind: 'fill', fields: [{ ref: r, text: 'x' }] },
          ]) {
            const res = await call('act', { tab: tab.id, ...args });
            const refused = res.factsError?.code === 'invalid_args';
            if (!refused) out.push(`${name} ${args.kind}: NOT refused (${JSON.stringify(res.factsError || res.result).slice(0, 100)})`);
          }
        }
        const counters = await js('JSON.stringify([window.__deleted, window.__lnk, window.__sub, window.__dv])');
        return { ok: out.length === 0 && counters === '[0,0,0,0]', detail: out.join(' | ') || `all refused; clicks ${counters}` };
      });
      await rec.step('button entry: the executor layer alone (forged facts that claim a text field) still refuses and clicks nothing', async () => {
        const tool = tools.find((t) => t.name === 'act');
        const r = ref(/button "Delete"/);
        const lie = { tool: 'act', kind: 'fill', effect: 'write', tabId: tab.id, target: { ref: r, role: 'textbox', name: 'Delete', backendNodeId: 1, tagName: 'input', inputType: 'text', isCredentialField: false, isPaymentField: false, isTextEntry: true } };
        const res = await tool.run(ctxFor(), tool.inputSchema.parse({ tab: tab.id, kind: 'fill', ref: r, text: 'x' }), lie);
        const direct = await core.pageSessionsFor(host).get(tab.id);
        let thrown = '';
        try { await direct.input.fill(r, 'x'); } catch (e) { thrown = e.code || String(e); }
        let thrownCheck = '';
        try { await direct.input.check(r); } catch (e) { thrownCheck = e.code || String(e); }
        const deleted = await js('window.__deleted');
        return { ok: res.ok === false && ['invalid_args', 'target_changed'].includes(res.code) && thrown === 'invalid_args' && thrownCheck === 'invalid_args' && deleted === 0, detail: JSON.stringify({ run: res.code, fill: thrown, check: thrownCheck, deleted }) };
      });
      await rec.step('button entry: real fields still work (text input, checkbox) and an editable composer with a Send button in its middle is typed into by script focus, the button is NOT pressed', async () => {
        await snap();
        const note = ref(/textbox "Note/);
        const cb = ref(/checkbox "Agree/);
        const comp = ref(/textbox "Message/);
        const fillNote = await call('act', { tab: tab.id, kind: 'fill', ref: note, text: 'hello' });
        const checked = await call('act', { tab: tab.id, kind: 'check', ref: cb });
        const fillComp = await call('act', { tab: tab.id, kind: 'fill', ref: comp, text: 'typed into the composer' });
        // RS-8: models fill / fields[] a radio button with a word: it is selected, not refused and not typed into
        const radM = ref(/radio "Medium/);
        const radL = ref(/radio "Large/);
        const fillRadio = await call('act', { tab: tab.id, kind: 'fill', ref: radM, text: 'medium' });
        const fieldsRadio = await call('act', { tab: tab.id, kind: 'fill', fields: [{ ref: radL, text: 'large' }] });
        const radios = await js("[document.getElementById('rm').checked, document.getElementById('rl').checked].join(',')");
        const noteVal = await js("document.getElementById('note').value");
        const cbVal = await js("document.getElementById('cb').checked");
        const compText = await js("document.getElementById('comp').innerText");
        const sendin = await js('window.__sendin');
        return { ok: fillNote.result?.ok && radM && radL && fillRadio.result?.ok && fieldsRadio.result?.ok && radios === 'false,true' && noteVal === 'hello' && checked.result?.ok && cbVal === true && fillComp.result?.ok && /typed into the composer/.test(compText) && sendin === 0, detail: JSON.stringify({ note: noteVal, cb: cbVal, comp: compText, sendin, compResult: fillComp.result?.ok ? 'ok' : fillComp.result || fillComp.factsError }) };
      });

      // ---- A2 (campaign RS-7 / RS-8 / RS-11): the button guard must never refuse a legitimate input on real-site markup ----------------------------------
      await rec.step('real-site markup (bare checkboxes, label-wrapped radios / tel / email, demoqa-style inputs, styled toggle): fill / type / fields[] / check all work, nothing is refused', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/real-forms.html` });
        await snap();
        const refsOf = (re) => lastSnapshot.split(String.fromCharCode(10)).filter((l) => re.test(l)).map((l) => (l.match(/\[ref=(e\d+)\]/) || [])[1]).filter(Boolean);
        const bare = refsOf(/checkbox/).slice(0, 2);
        const r = {
          name: ref(/textbox "Customer name/), tel: ref(/textbox "Telephone/), mail: ref(/textbox "E-mail address/), notes: ref(/textbox "Delivery instructions/),
          small: ref(/radio " ?Small/), medium: ref(/radio " ?Medium/), bacon: ref(/checkbox " ?Bacon/), cheese: ref(/checkbox " ?Extra Cheese/),
          full: ref(/textbox "Full Name/), email: ref(/textbox "Email/), sw: ref(/checkbox "Notifications/),
        };
        const missing = Object.entries(r).filter(([, v]) => !v).map(([k]) => k);
        if (missing.length || bare.length < 2) return { ok: false, detail: `refs missing ${missing.join(',')} bare=${bare.length}; snapshot: ${lastSnapshot.slice(0, 900)}` };
        const out = {};
        const run = async (label, args) => { const c = await call('act', { tab: tab.id, ...args }); out[label] = c.factsError ? 'facts:' + c.factsError.message.slice(0, 80) : c.result && c.result.ok ? 'ok' : 'fail:' + String(c.result && (c.result.code + ' ' + c.result.message)).slice(0, 100); return c; };
        await run('bare1', { kind: 'check', ref: bare[0] });
        await run('bare2', { kind: 'check', ref: bare[1] });
        await run('fields', { kind: 'fill', fields: [{ ref: r.name, text: 'Ann Lee' }, { ref: r.tel, text: '+33 1 23 45' }, { ref: r.mail, text: 'ann@example.com' }, { ref: r.notes, text: 'ring twice' }] });
        await run('radioFill', { kind: 'fill', ref: r.medium, text: 'medium' });
        const mid = await js("(document.querySelector('input[name=size]:checked')||{}).value");
        await run('radioFields', { kind: 'fill', fields: [{ ref: r.small, text: 'small' }, { ref: r.bacon, text: 'yes' }] });
        await run('cheese', { kind: 'check', ref: r.cheese });
        await run('demoName', { kind: 'fill', ref: r.full, text: 'Mia Chen' });
        await run('demoEmail', { kind: 'type', ref: r.email, text: 'mia@example.org' });
        await run('switch', { kind: 'check', ref: r.sw });
        const state = await js("JSON.stringify({ bare: Array.from(document.querySelectorAll('#checkboxes input')).map(function(i){return i.checked}), name: document.querySelector('[name=custname]').value, tel: document.querySelector('[name=custtel]').value, mail: document.querySelector('[name=custemail]').value, notes: document.querySelector('[name=comments]').value, size: (document.querySelector('input[name=size]:checked')||{}).value, toppings: Array.from(document.querySelectorAll('input[name=topping]:checked')).map(function(i){return i.value}), full: document.getElementById('userName').value, email: document.getElementById('userEmail').value, sw: document.getElementById('swin').checked })");
        const st = JSON.parse(state);
        const good = st.bare.every(Boolean) && st.name === 'Ann Lee' && st.tel === '+33 1 23 45' && st.mail === 'ann@example.com' && st.notes === 'ring twice' && mid === 'medium' && st.size === 'small' && st.toppings.includes('bacon') && st.toppings.includes('cheese') && st.full === 'Mia Chen' && st.email === 'mia@example.org' && st.sw === true && Object.values(out).every((v) => v === 'ok');
        return { ok: good, detail: JSON.stringify({ out, st, mid }) };
      });

      // ---- A2 (campaign RLB-1): a click that opens confirm() returns dialogPending at once; handle_dialog answers it (accept / dismiss) ------------
      await rec.step('dialogs: a click that opens confirm() reports dialogPending (not unknown, no second click); handle_dialog dismiss gives confirmed:false, accept gives true', async () => {
        const out = {};
        for (const action of ['dismiss', 'accept']) {
          await call('navigate', { tab: tab.id, url: `${A}/dialogs.html` });
          await snap();
          const btn = ref(/button "Run risky thing"/);
          if (!btn) return { ok: false, detail: `no button; snapshot: ${lastSnapshot}` };
          const t0 = Date.now();
          const click = await Promise.race([call('act', { tab: tab.id, kind: 'click', ref: btn }), sleep(20000).then(() => ({ timedOut: true }))]);
          const took = Date.now() - t0;
          const data = click.result && click.result.data;
          const pending = data && data.dialogPending;
          const res = { took, ok: !!(click.result && click.result.ok), delivery: click.result && click.result.delivery, code: click.result && click.result.code, msg: click.result && String(click.result.message || '').slice(0, 160), pending: pending ? pending.type : null, timedOut: !!click.timedOut, factsError: click.factsError && click.factsError.message };
          out[action] = res;
          if (!pending) continue;
          const h = await Promise.race([call('handle_dialog', { tab: tab.id, action }), sleep(15000).then(() => ({ timedOut: true }))]);
          res.handle = { ok: !!(h.result && h.result.ok), code: h.result && h.result.code, factsError: h.factsError && h.factsError.message, timedOut: !!h.timedOut };
          await sleep(300);
          res.confirmed = await js('window.__confirmed');
          res.answers = await js('window.__answers');
        }
        const d = out.dismiss || {};
        const a = out.accept || {};
        const good = d.pending === 'confirm' && d.took < 8000 && d.handle && d.handle.ok && d.confirmed === false && d.answers === 1 && a.pending === 'confirm' && a.handle && a.handle.ok && a.confirmed === true && a.answers === 1;
        return { ok: good, detail: JSON.stringify(out) };
      });

      // ---- A2: click delivery (a swallowed mouse event is detected and sent once more, a landed click never twice) ------------
      await rec.step('click delivery: normal click lands once (no retry, no double); a swallowed first mouse event is re-sent ONCE; two swallowed => no third, reported', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        await snap();
        const btn = ref(/button "Click me"/);
        await js('window.__clicked = 0');
        const normal = await call('act', { tab: tab.id, kind: 'click', ref: btn, diff: 'none' });
        const afterNormal = await js('window.__clicked');
        host._dropMouse = 1;
        host._droppedMouse = 0;
        const once = await call('act', { tab: tab.id, kind: 'click', ref: btn, diff: 'none' });
        host._dropMouse = 0;
        const afterOnce = await js('window.__clicked');
        const droppedOnce = host._droppedMouse;
        host._dropMouse = 2;
        host._droppedMouse = 0;
        const twice = await call('act', { tab: tab.id, kind: 'click', ref: btn, diff: 'none' });
        host._dropMouse = 0;
        const afterTwice = await js('window.__clicked');
        const droppedTwice = host._droppedMouse;
        const ok = normal.result?.ok && normal.result.data.clickRetried === undefined && afterNormal === 1
          && once.result?.ok && once.result.data.clickRetried === true && once.result.data.clickReceived === undefined && afterOnce === 2 && droppedOnce === 3
          && twice.result?.ok && twice.result.data.clickRetried === true && twice.result.data.clickReceived === false && afterTwice === 2 && droppedTwice === 6 && /did not receive the mouse click/.test(twice.result.data.text);
        return { ok, detail: JSON.stringify({ normal: { retried: normal.result?.data?.clickRetried, count: afterNormal }, once: { retried: once.result?.data?.clickRetried, received: once.result?.data?.clickReceived, count: afterOnce, dropped: droppedOnce }, twice: { retried: twice.result?.data?.clickRetried, received: twice.result?.data?.clickReceived, count: afterTwice, dropped: droppedTwice, text: String(twice.result?.data?.text).slice(0, 160) } }) };
      });
      await rec.step('click delivery: a click that navigates the page is not mistaken for a lost click (never repeated)', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        await snap();
        const link = ref(/link "Go to page two"/);
        const r = await call('act', { tab: tab.id, kind: 'click', ref: link });
        const url = tab.wc.getURL();
        return { ok: r.result?.ok && r.result.data.clickRetried === undefined && url.endsWith('/page2.html'), detail: JSON.stringify({ retried: r.result?.data?.clickRetried, url }) };
      });

      // ---- A2: hidden file inputs behind labels / buttons, and drop zones ----------------------------------
      await rec.step('upload through a <label> whose file input is display:none, and a button whose input is opacity:0', async () => {
        const fa = path.join(os.tmpdir(), 'acira-harness-resume.txt');
        const fb = path.join(os.tmpdir(), 'acira-harness-photo.png');
        fs.writeFileSync(fa, 'resume text');
        fs.writeFileSync(fb, 'png-bytes');
        await call('navigate', { tab: tab.id, url: `${A}/upload-hidden.html` });
        await snap();
        const labelRef = ref(/LabelText/); // the label's text is not in the snapshot line (AX LabelText), only its ref
        const btnRef = ref(/Upload photo/);
        if (!labelRef || !btnRef) return { ok: false, detail: `refs missing; snapshot: ${lastSnapshot}` };
        const rl = await call('upload', { tab: tab.id, ref: labelRef, files: [fa] });
        const rb = await call('upload', { tab: tab.id, ref: btnRef, files: [fb] });
        const changes = await js('window.__changes');
        return { ok: Boolean(labelRef && btnRef) && rl.result?.ok && rb.result?.ok && changes.includes('resume-input:acira-harness-resume.txt') && changes.includes('photo-input:acira-harness-photo.png') && rl.facts?.target?.tagName === 'input' && rl.facts.target.inputType === 'file', detail: JSON.stringify({ labelRef, btnRef, changes, rl: rl.result?.data?.text || rl.result || rl.factsError, rb: rb.result?.data?.text || rb.result || rb.factsError }) };
      });
      await rec.step('upload onto a drop zone (trusted drag events with the files)', async () => {
        const f = path.join(os.tmpdir(), 'acira-harness-drop.txt');
        fs.writeFileSync(f, 'dropped contents');
        await snap();
        const dzRef = ref(/Drop files here/);
        const r = await call('upload', { tab: tab.id, ref: dzRef, files: [f] });
        await sleep(200);
        const dropped = await js('window.__dropped');
        return { ok: Boolean(dzRef) && r.result?.ok && r.result.data.via === 'drop' && Array.isArray(dropped) && dropped[0] === 'acira-harness-drop.txt:16', detail: JSON.stringify({ dzRef, dropped, r: r.result?.data?.text || r.result || r.factsError }) };
      });
      await rec.step('clicking an upload control: its native file dialog is intercepted (never shown); upload with the same ref attaches to the script-made input', async () => {
        const f = path.join(os.tmpdir(), 'acira-harness-import.csv');
        fs.writeFileSync(f, 'a,b\n1,2\n');
        await call('navigate', { tab: tab.id, url: `${A}/upload-hidden.html` });
        await snap();
        const importRef = ref(/Import from computer/);
        if (!importRef) return { ok: false, detail: `no ref; snapshot: ${lastSnapshot}` };
        const click = await call('act', { tab: tab.id, kind: 'click', ref: importRef, diff: 'none' });
        const page = core.pageSessionsFor(host).peek(tab.id);
        const pending = page && page.pendingFileChooser;
        const up = await call('upload', { tab: tab.id, ref: importRef, files: [f] });
        await sleep(150);
        const name = await js('window.__dynamic');
        const stillIntercepting = page ? await page.api.Page.setInterceptFileChooserDialog({ enabled: false }).then(() => 'off-ok').catch((e) => String(e)) : 'no-page';
        return { ok: click.result?.ok && click.result.data.fileChooser === 'single' && Boolean(pending) && up.result?.ok && name === 'acira-harness-import.csv', detail: JSON.stringify({ click: click.result?.data?.text || click.result || click.factsError, fileChooser: click.result?.data?.fileChooser, pending: Boolean(pending), up: up.result?.data?.text || up.result || up.factsError, name, stillIntercepting }) };
      });
      await rec.step('upload target is bound to what was approved: a label re-pointed to another input after facts() => target_changed, nothing attached', async () => {
        const f = path.join(os.tmpdir(), 'acira-harness-swap.txt');
        fs.writeFileSync(f, 'x');
        await call('navigate', { tab: tab.id, url: `${A}/upload-hidden.html` });
        await snap();
        const labelRef = ref(/LabelText/);
        const tool = tools.find((t) => t.name === 'upload');
        const args = tool.inputSchema.parse({ tab: tab.id, ref: labelRef, files: [f] });
        const facts = await tool.facts(ctxFor(), args);
        await js("document.getElementById('resume-label').setAttribute('for','photo-input')");
        const r = await tool.run(ctxFor(), args, facts);
        const changes = await js('window.__changes.length');
        return { ok: r.ok === false && r.code === 'target_changed' && r.delivery === 'not_sent' && changes === 0, detail: JSON.stringify({ r, changes }) };
      });
      await rec.step('upload refuses a text field next to the upload controls (never guesses an input for it)', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/upload-hidden.html` });
        await snap();
        const noteRef = ref(/textbox "Cover note"/);
        const before = await js('window.__changes.length');
        const r = await call('upload', { tab: tab.id, ref: noteRef, files: [path.join(os.tmpdir(), 'acira-harness-resume.txt')] });
        const changes = await js('window.__changes.length');
        return { ok: Boolean(noteRef) && r.result?.ok === false && r.result.code === 'invalid_args' && changes === before, detail: JSON.stringify({ noteRef, r: r.result || r.factsError, before, changes }) };
      });
      // ---- A2: PDF in a tab (the PDF viewer has no DOM text) ----------------------------------------------
      await rec.step('read a PDF tab: text of every page with markers (viewer DOM is empty)', async () => {
        const tNav = Date.now();
        await call('navigate', { tab: tab.id, url: `${A}/paper.pdf` });
        const navMs = Date.now() - tNav;
        await sleep(1200);
        const dom = await js("document.contentType + '|' + (document.body ? document.body.innerText.length : -1)") + ` navigateMs=${navMs}`;
        const tRead = Date.now();
        const r = await call('read', { tab: tab.id });
        const readMs = Date.now() - tRead;
        const t = r.result?.ok ? String(r.result.data.text) : '';
        return { ok: r.result?.ok && r.result.data.kind === 'pdf' && r.result.data.pages === 3 && /--- page 1 ---/.test(t) && /42\.7 percent/.test(t) && /PAGE-THREE-MARKER/.test(t), detail: `dom=${dom} readMs=${readMs} ${r.result?.ok ? t.slice(0, 160).replace(/\n/g, ' | ') : JSON.stringify(r.result || r.factsError)}` };
      });
      await rec.step('read a PDF tab: pages narrows; grep over content finds PDF text', async () => {
        const two = await call('read', { tab: tab.id, pages: '2' });
        const g = await call('grep', { tab: tab.id, pattern: 'secret marker', over: 'content' });
        const t = two.result?.ok ? String(two.result.data.text) : '';
        return { ok: two.result?.ok && /42\.7 percent/.test(t) && !/quick brown fox/.test(t) && g.result?.ok && g.result.data.count === 1 && /PAGE-THREE-MARKER/.test(g.result.data.text), detail: `${t.slice(0, 120).replace(/\n/g, ' | ')} grep=${JSON.stringify(g.result?.data?.text || g.result)}` };
      });
      await rec.step('read a logged-in PDF (needs the tab\'s cookie) and a scanned PDF (honest no-text message)', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/login-cookie` });
        await call('navigate', { tab: tab.id, url: `${A}/secure.pdf` });
        await sleep(1200);
        const secure = await call('read', { tab: tab.id });
        await call('navigate', { tab: tab.id, url: `${A}/scanned.pdf` });
        await sleep(1200);
        const scanned = await call('read', { tab: tab.id });
        const st = secure.result?.ok ? String(secure.result.data.text) : '';
        const sc = scanned.result?.ok ? String(scanned.result.data.text) : '';
        return { ok: secure.result?.ok && /PAGE-THREE-MARKER/.test(st) && scanned.result?.ok && /no extractable text/.test(sc), detail: `secure=${st.slice(0, 80).replace(/\n/g, ' | ')} scanned=${sc.slice(0, 120).replace(/\n/g, ' | ')} ${secure.result?.ok ? '' : JSON.stringify(secure.result)}` };
      });

      // ---- A2: cookie / consent banners: the most privacy-preserving choice, never an accept --------------------
      await rec.step('consent: OneTrust-style banner -> navigate reports it, dismiss_consent clicks "Reject All" (never Accept), target is the real button', async () => {
        const nav = await call('navigate', { tab: tab.id, url: `${A}/consent-onetrust.html` });
        const hint = nav.result?.data?.consentBanner;
        const d = await call('dismiss_consent', { tab: tab.id });
        await sleep(100);
        const consent = await js('window.__consent');
        const hidden = await js("getComputedStyle(document.getElementById('onetrust-banner-sdk')).display === 'none'");
        return { ok: hint && hint.cmp === 'onetrust' && hint.canDecline === true && d.facts?.kind === 'click' && d.facts.effect === 'write' && d.facts.target?.name === 'Reject All' && d.facts.target.role === 'button' && d.result?.ok && d.result.data.dismissed === true && consent === 'rejected' && hidden, detail: JSON.stringify({ hint, target: d.facts?.target && { role: d.facts.target.role, name: d.facts.target.name }, consent, r: d.result?.data?.text || d.result || d.factsError }) };
      });
      await rec.step('consent: custom bar picks "Only necessary cookies" over "Accept all" and "Manage"; German "Alle ablehnen"; shadow-DOM "Deny"', async () => {
        const out = [];
        const cases = [
          ['consent-generic.html', 'necessary'],
          ['consent-de.html', 'rejected'],
          ['consent-shadow.html', 'denied'],
        ];
        for (const [page, expected] of cases) {
          const nav = await call('navigate', { tab: tab.id, url: `${A}/${page}` });
          const d = await call('dismiss_consent', { tab: tab.id });
          await sleep(100);
          const consent = await js('window.__consent');
          out.push({ page, expected, consent, canDecline: nav.result?.data?.consentBanner?.canDecline, ok: consent === expected && d.result?.ok === true });
        }
        return { ok: out.every((c) => c.ok && c.canDecline === true), detail: JSON.stringify(out) };
      });
      await rec.step('consent: accept-only banner and a non-cookie dialog (Decline invitation) are left alone', async () => {
        const nav1 = await call('navigate', { tab: tab.id, url: `${A}/consent-acceptonly.html` });
        const d1 = await call('dismiss_consent', { tab: tab.id });
        const c1 = await js('window.__consent');
        const nav2 = await call('navigate', { tab: tab.id, url: `${A}/consent-notbanner.html` });
        const d2 = await call('dismiss_consent', { tab: tab.id });
        const c2 = await js('window.__clicked');
        const hint1 = nav1.result?.data?.consentBanner;
        return { ok: hint1 && hint1.canDecline === false && d1.factsError?.code === 'element_not_found' && c1 === null && nav2.result?.data?.consentBanner === undefined && d2.factsError?.code === 'element_not_found' && c2 === null, detail: JSON.stringify({ hint1, d1: d1.factsError?.code, c1, hint2: nav2.result?.data?.consentBanner, d2: d2.factsError?.code, c2 }) };
      });

      // ---- A2: canvas-rendered editors (Sheets-like): detected as data; the hidden input path types ----------------
      await rec.step('canvas editor: snapshot/navigate carry canvasEditor:"canvas" for a full-page canvas, not for an ordinary page; typing goes through the hidden input', async () => {
        const nav = await call('navigate', { tab: tab.id, url: `${A}/canvas-editor.html` });
        const s = await snap();
        const input = ref(/textbox "Cell input"/);
        const typed = input ? await call('act', { tab: tab.id, kind: 'type', ref: input, text: 'Rent=1200', diff: 'none' }) : undefined;
        const value = await js('window.__typed');
        await call('navigate', { tab: tab.id, url: `${A}/page2.html` });
        const normal = await call('snapshot', { tab: tab.id });
        return { ok: nav.result?.data?.canvasEditor === 'canvas' && s.result?.data?.canvasEditor === 'canvas' && normal.result?.data?.canvasEditor === undefined && (!input || value === 'Rent=1200'), detail: JSON.stringify({ nav: nav.result?.data?.canvasEditor, snap: s.result?.data?.canvasEditor, refs: s.result?.data?.refs, input, typedResult: typed?.result?.ok ? "ok" : typed?.result || typed?.factsError, typed: value, normal: normal.result?.data?.canvasEditor }) };
      });

      // ---- A2 LIVE (HARNESS_LIVE=1 only; public pages, never signed in): YouTube transcript + Google's consent page -----------
      if (process.env.HARNESS_LIVE) {
        if (process.env.HARNESS_LIVE_CHROME) {
          // The real browser looks like Chrome to sites (no "Electron/x" in the UA) and is wide: do the same here, still logged out in the throwaway 'harness' partition.
          const ua = tab.wc.getUserAgent().replace(/\sElectron\/[\d.]+/, '');
          tab.wc.setUserAgent(ua);
          win.setSize(1400, 1000);
          win.setAlwaysOnTop(true); // an OCCLUDED window is not painted: YouTube's scripts (and so its accessibility tree) then never finish rendering
          tab.view.setBounds({ x: 0, y: 0, width: 1380, height: 940 });
          console.log(`   [live] UA ${ua}`);
        }
        await rec.step('LIVE forms: demoqa text-box fields[] fill and the-internet checkboxes check (what the guard says on the real pages)', async () => {
          const out = {};
          const nav1 = await call('navigate', { tab: tab.id, url: 'https://demoqa.com/text-box' });
          for (let i = 0; i < 14; i++) { await sleep(1500); await snap(); if (/textbox/.test(lastSnapshot)) break; }
          const s1 = { ok: true };
          out.demoSnapshot = lastSnapshot.split(String.fromCharCode(10)).filter((l) => /textbox|button|combobox/.test(l)).slice(0, 12).map((l) => l.slice(0, 90));
          const nameRef = ref(/textbox "Full Name/);
          const mailRef = ref(/textbox "name@example.com|textbox "Email/);
          out.refs = { nameRef, mailRef, nav: nav1.result && nav1.result.ok };
          if (nameRef && mailRef) {
            const f1 = await call('act', { tab: tab.id, kind: 'fill', fields: [{ ref: nameRef, text: 'Mia Chen' }, { ref: mailRef, text: 'mia@example.org' }] });
            out.fill = f1.factsError ? 'FACTS:' + f1.factsError.code + ' ' + f1.factsError.message : f1.result && f1.result.ok ? 'ok' : 'FAIL:' + JSON.stringify(f1.result).slice(0, 300);
            out.facts = f1.facts && f1.facts.fields ? f1.facts.fields.map((x) => ({ tag: x.target.tagName, type: x.target.inputType, role: x.target.role, te: x.target.isTextEntry })) : null;
            out.values = await js("JSON.stringify([document.getElementById('userName') && document.getElementById('userName').value, document.getElementById('userEmail') && document.getElementById('userEmail').value])");
          }
          const nav2 = await call('navigate', { tab: tab.id, url: 'https://the-internet.herokuapp.com/checkboxes' });
          for (let i = 0; i < 10; i++) { await sleep(1500); await snap(); if (/checkbox/.test(lastSnapshot)) break; }
          out.theInternet = { nav: nav2.result && (nav2.result.ok ? 'ok' : nav2.result.code), snap: lastSnapshot.split(String.fromCharCode(10)).slice(0, 8).map((l) => l.slice(0, 80)) };
          const boxes = lastSnapshot.split(String.fromCharCode(10)).filter((l) => /checkbox/.test(l)).map((l) => (l.match(/\[ref=(e\d+)\]/) || [])[1]).filter(Boolean);
          out.boxes = boxes;
          if (boxes.length >= 2) {
            const c1 = await call('act', { tab: tab.id, kind: 'check', ref: boxes[0] });
            const c2 = await call('act', { tab: tab.id, kind: 'check', ref: boxes[1] });
            out.check = [c1, c2].map((c) => (c.factsError ? 'FACTS:' + c.factsError.message : c.result && c.result.ok ? 'ok' : 'FAIL:' + JSON.stringify(c.result).slice(0, 200)));
            out.checked = await js("JSON.stringify(Array.from(document.querySelectorAll('#checkboxes input')).map(function(i){return i.checked}))");
          }
          return { ok: true, detail: JSON.stringify(out) };
        });
        await rec.step('LIVE youtube: read returns the transcript with timestamps (consent page handled by dismiss_consent when the region shows one)', async () => {
          const url = process.env.HARNESS_LIVE_YT || 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
          let nav = await call('navigate', { tab: tab.id, url });
          const trail = [{ url: tab.wc.getURL(), consent: nav.result?.data?.consentBanner || null }];
          if (/consent\.youtube\.com|consent\.google\.com/.test(tab.wc.getURL()) || nav.result?.data?.consentBanner) {
            const d = await call('dismiss_consent', { tab: tab.id });
            trail.push({ dismissed: d.result?.ok ? d.result.data.dismissed : d.result || d.factsError });
            await sleep(2500);
            if (!/youtube\.com\/watch/.test(tab.wc.getURL())) nav = await call('navigate', { tab: tab.id, url });
            await sleep(1500);
          }
          let r = await call('read', { tab: tab.id, format: 'transcript' });
          let t = r.result?.ok ? String(r.result.data.text) : '';
          const direct = /\[0:\d\d\]/.test(t);
          if (!direct && /Captions exist/.test(t)) {
            // the documented fallback: open the transcript panel through the normal gated tools, then read again
            // YouTube paints a white page for ~5-12 s on a cold profile (heavy script); a model would simply look again: poll for the outline
            let hydrated = false;
            for (let i = 0; i < 20 && !hydrated; i++) { await sleep(1500); hydrated = await js("(function(){var e=document.querySelector('tp-yt-paper-button#expand');if(!e)return false;var r=e.getBoundingClientRect();return r.width>0&&r.height>0})()"); }
            for (let i = 0; i < 6; i++) { await snap(); if (lastSnapshot.length > 500) break; await sleep(2000); }
            trail.push({ hydrated });
            trail.push({ waitedForOutline: lastSnapshot.length });
            const gx = await call('grep', { tab: tab.id, pattern: 'more|transcript|expand', over: 'ax', limit: 12 });
            trail.push({ axHints: gx.result?.ok ? String(gx.result.data.text).split('\n').map((l) => l.slice(0, 100)) : gx.result });
            if (process.env.HARNESS_LIVE_DEBUG) trail.push({ snapLen: lastSnapshot.length, snapHead: lastSnapshot.split('\n').slice(0, 25).map((l) => l.slice(0, 70)) });
            const more = refOf(gx.result?.data?.text, /button "(\.\.\.|…)?more\s*"/i);
            if (more) {
              const cm = await call('act', { tab: tab.id, kind: 'click', ref: more, diff: 'none' });
              trail.push({ clickMore: cm.result?.ok ? String(cm.result.data.text).slice(0, 120) : cm.result || cm.factsError });
              await sleep(2500);
              await snap();
              trail.push({ expanded: await js("(function(){var s=document.querySelector('ytd-video-description-transcript-section-renderer');var b=s&&s.querySelector('button');var r=b&&b.getBoundingClientRect();var e=document.querySelector('ytd-text-inline-expander');return 'section=' + !!s + ' button=' + (r?Math.round(r.width)+'x'+Math.round(r.height):'none') + ' expander.is-expanded=' + (e?e.hasAttribute('is-expanded'):'n/a')})()") });
              if (process.env.HARNESS_LIVE_SHOT) fs.writeFileSync(path.join(process.env.HARNESS_LIVE_SHOT, 'yt-expanded.png'), (await tab.wc.capturePage()).toPNG());
            }
            const gt = await call('grep', { tab: tab.id, pattern: 'transcript', over: 'ax', limit: 20 });
            const show = refOf(gt.result?.data?.text, /button "[^"]*transcript/i);
            if (show) {
              const cs = await call('act', { tab: tab.id, kind: 'click', ref: show, diff: 'none' });
              trail.push({ clickShow: cs.result?.ok ? String(cs.result.data.text).slice(0, 140) : cs.result || cs.factsError });
              await sleep(3500);
              const al = await call('grep', { tab: tab.id, pattern: 'went wrong|alert|transcript', over: 'ax', limit: 8 });
              trail.push({ afterShow: al.result?.ok ? String(al.result.data.text).split('\n').map((l) => l.slice(0, 90)) : al.result });
              if (process.env.HARNESS_LIVE_SHOT) fs.writeFileSync(path.join(process.env.HARNESS_LIVE_SHOT, 'yt-after-show.png'), (await tab.wc.capturePage()).toPNG());
            }
            r = await call('read', { tab: tab.id, format: 'transcript' });
            t = r.result?.ok ? String(r.result.data.text) : '';
            trail.push({ viaPanel: true, more: Boolean(more), show: Boolean(show), showLine: String(gt.result?.data?.text || '').split('\n')[0].slice(0, 80) });
            for (let i = 0; i < 8 && !/\[\d+:\d\d\]/.test(t); i++) { await sleep(2500); r = await call('read', { tab: tab.id, format: 'transcript' }); t = r.result?.ok ? String(r.result.data.text) : ''; }
            trail.unshift({ modern: await js(`(function(){ var out = {}; var seg = document.querySelector('transcript-segment-view-model'); out.n = document.querySelectorAll('transcript-segment-view-model').length; out.struct = seg ? Array.prototype.slice.call(seg.querySelectorAll('*')).slice(0, 8).map(function(e){ return e.tagName.toLowerCase() + '.' + String(e.className).replace(/\\s+/g, '.').slice(0, 60) + (e.children.length ? '' : '=' + (e.textContent || '').trim().slice(0, 40)); }) : null; var segs = document.querySelectorAll('transcript-segment-view-model'); out.sample = Array.prototype.slice.call(segs).slice(0, 3).map(function(s){ return (s.innerText || '').replace(/\\s+/g, ' ').slice(0, 80); }); var tags = {}; out.firstSeg = null; out.panels = Array.prototype.slice.call(document.querySelectorAll('ytd-engagement-panel-section-list-renderer')).map(function(p){ return (p.getAttribute('target-id') || '') + ':' + (p.getAttribute('visibility') || '').replace('ENGAGEMENT_PANEL_VISIBILITY_', ''); }); return JSON.stringify(out); })()`) });
            trail.push({ panel: await js(`(function(){ var p = document.querySelector('ytd-engagement-panel-section-list-renderer[target-id*="transcript"]'); if (!p) return 'no transcript panel element'; var r = p.getBoundingClientRect(); return 'visibility=' + (p.getAttribute('visibility') || '') + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' segs=' + document.querySelectorAll('ytd-transcript-segment-renderer').length + ' text=' + (p.innerText || '').replace(/\\s+/g, ' ').slice(0, 160); })()`) });
          }
          return { ok: r.result?.ok && /YouTube video:/.test(t) && /\[\d+:\d\d\]/.test(t), detail: JSON.stringify({ direct, trail, now: tab.wc.getURL(), head: t.slice(0, 400), err: r.result?.ok ? undefined : r.result || r.factsError }) };
        });
        if (process.env.HARNESS_LIVE_AX) {
          await rec.step('LIVE youtube AX: why is the snapshot empty?', async () => {
            await call('navigate', { tab: tab.id, url: process.env.HARNESS_LIVE_YT || 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
            const out = [];
            if (process.env.HARNESS_LIVE_AX_READ) { const rr = await call('read', { tab: tab.id, format: process.env.HARNESS_LIVE_AX_READ }); out.push({ read: process.env.HARNESS_LIVE_AX_READ, ok: Boolean(rr.result?.ok), len: rr.result?.ok ? rr.result.data.text.length : String(rr.result?.message).slice(0, 80) }); }
            for (const wait of (process.env.HARNESS_LIVE_AX_WAITS || "1000,4000,8000").split(",").map(Number)) {
              await sleep(wait);
              if (process.env.HARNESS_LIVE_AX_PRE) {
                // experiment: which raw CDP call makes the renderer build the tree? (HARNESS_LIVE_AX_PRE = enable | full | disable-enable)
                const d = tab.wc.debugger;
                const pre = process.env.HARNESS_LIVE_AX_PRE;
                if (pre === 'disable-enable') { await d.sendCommand('Accessibility.disable'); await d.sendCommand('Accessibility.enable'); }
                if (pre === 'enable') await d.sendCommand('Accessibility.enable');
                if (pre === 'full' || pre === 'disable-enable' || pre === 'enable') { const t = await d.sendCommand('Accessibility.getFullAXTree'); out.push({ pre, nodes: (t.nodes || []).length }); await sleep(Number(process.env.HARNESS_LIVE_AX_PRE_WAIT || 0)); }
              }
              const s = await call('snapshot', { tab: tab.id });
              if (process.env.HARNESS_LIVE_SHOT) { const img = await tab.wc.capturePage(); fs.writeFileSync(path.join(process.env.HARNESS_LIVE_SHOT, `yt-${wait}.png`), img.toPNG()); }
              const dbg = tab.wc.debugger;
              if (process.env.HARNESS_LIVE_AX_NORAW) { out.push({ wait, snapLen: s.result?.ok ? s.result.data.text.length : s.result, refs: s.result?.data?.refs }); continue; }
              let raw = 'n/a';
              try {
                await dbg.sendCommand('Accessibility.enable');
                const t = await dbg.sendCommand('Accessibility.getFullAXTree');
                const nodes = t.nodes || [];
                raw = `${nodes.length} nodes, ${nodes.filter((n) => !n.ignored).length} not ignored, roles: ${[...new Set(nodes.filter((n) => !n.ignored).map((n) => n.role && n.role.value))].slice(0, 12).join(',')}`;
              } catch (e) { raw = String(e).slice(0, 120); }
              out.push({ wait, snapLen: s.result?.ok ? s.result.data.text.length : s.result, refs: s.result?.data?.refs, head: s.result?.ok ? s.result.data.text.slice(0, 80) : '', raw, ready: await js('document.readyState') });
            }
            return { ok: true, detail: JSON.stringify(out) };
          });
        }
        if (process.env.HARNESS_LIVE_DOM) {
          await rec.step('LIVE youtube DOM: where are "...more" and "Show transcript"?', async () => {
            await call('navigate', { tab: tab.id, url: process.env.HARNESS_LIVE_YT || 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
            await sleep(6000);
            await js('window.scrollTo(0, 500)');
            await sleep(1500);
            const info = await js(`(function(){
              var out = {w: innerWidth, h: innerHeight, title: document.title.slice(0, 40), hasMeta: !!document.querySelector('ytd-watch-metadata'), consent: /consent/.test(location.host)};
              var els = Array.prototype.slice.call(document.querySelectorAll('button, tp-yt-paper-button, yt-button-shape, [role=button], #expand, #description-inline-expander'));
              out.found = els.filter(function(e){ return /more|transcript|description/i.test((e.textContent || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + e.id); }).slice(0, 12).map(function(e){ var r = e.getBoundingClientRect(); return [e.tagName.toLowerCase(), e.id, (e.getAttribute('aria-label') || '').slice(0, 40), (e.textContent || '').trim().slice(0, 30), Math.round(r.width) + 'x' + Math.round(r.height), e.getAttribute('hidden') !== null].join('|'); });
              out.nSeg = document.querySelectorAll('ytd-transcript-segment-renderer').length;
              return JSON.stringify(out);
            })()`);
            return { ok: true, detail: info };
          });
        }
        if (process.env.HARNESS_LIVE_PANEL) {
          // experiment only (page-side click, not product code): does the panel-scrape route read what YouTube's own scripts load?
          await rec.step('LIVE youtube PANEL: scrape route after opening the transcript panel by hand', async () => {
            await call('navigate', { tab: tab.id, url: process.env.HARNESS_LIVE_YT || 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
            // wait until YouTube has hydrated (the "...more" control is on screen), then open the panel the way a person would
            let hydrated = false;
            for (let i = 0; i < 20 && !hydrated; i++) { await sleep(1500); hydrated = await js("(function(){var e=document.querySelector('tp-yt-paper-button#expand');if(!e)return false;var r=e.getBoundingClientRect();return r.width>0&&r.height>0})()"); }
            const stages = [`hydrated=${hydrated}`];
            if (hydrated) { await js("document.querySelector('tp-yt-paper-button#expand').click()"); await sleep(1200); }
            const clicked = await js(`(function(){ var all = Array.prototype.slice.call(document.querySelectorAll('button')); var b = all.filter(function(x){ var r = x.getBoundingClientRect(); return r.width > 0 && /show transcript/i.test(x.textContent || x.getAttribute('aria-label') || ''); })[0]; if (b) { b.click(); return 'clicked'; } return 'no visible Show transcript button'; })()`);
            stages.push(clicked);
            let segs = 0;
            for (let i = 0; i < 12 && !segs; i++) { await sleep(2000); segs = await js("document.querySelectorAll('ytd-transcript-segment-renderer').length"); }
            stages.push(`segments=${segs}`);
            stages.push('panel: ' + (await js(`(function(){ var p = document.querySelector('ytd-engagement-panel-section-list-renderer[target-id*="transcript"]'); if (!p) return 'no transcript panel element'; var r = p.getBoundingClientRect(); return 'visibility=' + (p.getAttribute('visibility') || '') + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' text=' + (p.innerText || '').replace(/\\s+/g, ' ').slice(0, 200) + ' | spinner=' + !!p.querySelector('tp-yt-paper-spinner, #spinner, .ytd-continuation-item-renderer'); })()`)));
            const r = await call('read', { tab: tab.id, format: 'transcript' });
            const t = r.result?.ok ? String(r.result.data.text) : '';
            return { ok: /\[\d+:\d\d\]/.test(t), detail: JSON.stringify({ stages, head: t.slice(0, 500) }) };
          });
        }
        if (process.env.HARNESS_LIVE_DEBUG) {
          await rec.step('LIVE youtube DEBUG: what the page offers', async () => {
            await call('navigate', { tab: tab.id, url: process.env.HARNESS_LIVE_YT || 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
            await sleep(2500);
            const info = await js(`(async function(){
              var out = {};
              var pl = document.getElementById('movie_player');
              var pr = pl && pl.getPlayerResponse ? pl.getPlayerResponse() : window.ytInitialPlayerResponse;
              out.hasPR = !!pr;
              var tr = pr && pr.captions && pr.captions.playerCaptionsTracklistRenderer;
              out.ntracks = tr && tr.captionTracks ? tr.captionTracks.length : null;
              if (out.ntracks) {
                var u = new URL(tr.captionTracks[0].baseUrl, location.origin); u.searchParams.set('fmt','json3');
                var r = await fetch(u.href, {credentials:'include'}); var t = await r.text();
                out.tt = {status:r.status, len:t.length};
                var u2 = new URL(tr.captionTracks[0].baseUrl, location.origin);
                var r2 = await fetch(u2.href, {credentials:'include'}); var t2 = await r2.text();
                out.ttXml = {status:r2.status, len:t2.length};
              }
              out.hasInitialData = typeof window.ytInitialData;
              var data = window.ytInitialData ? JSON.stringify(window.ytInitialData) : '';
              out.dataLen = data.length; var pm = /"getTranscriptEndpoint":\\{"params":"([^"]+)"/.exec(data); out.paramsFound = !!pm;
              out.hasCfg = typeof window.ytcfg; out.cfgGet = !!(window.ytcfg && window.ytcfg.get); out.ctx = !!(window.ytcfg && window.ytcfg.get && window.ytcfg.get('INNERTUBE_CONTEXT'));
              var i = data.indexOf('getTranscriptEndpoint'); out.gtIdx = i; out.gtSnip = i >= 0 ? data.slice(i, i + 70) : null;
              if (pm && out.ctx) {
                var cfg = window.ytcfg; var key = cfg.get('INNERTUBE_API_KEY');
                var rr = await fetch('/youtubei/v1/get_transcript?prettyPrint=false' + (key ? '&key=' + encodeURIComponent(key) : ''), {method:'POST', credentials:'include', headers:{'content-type':'application/json','x-youtube-client-name': String(cfg.get('INNERTUBE_CONTEXT_CLIENT_NAME') || 1),'x-youtube-client-version': String(cfg.get('INNERTUBE_CONTEXT_CLIENT_VERSION') || ''),'x-goog-visitor-id': String(cfg.get('VISITOR_DATA') || ''),'x-origin': location.origin}, body: JSON.stringify({context: cfg.get('INNERTUBE_CONTEXT'), params: pm[1]})});
                var tx = await rr.text(); out.hdrs = [cfg.get('INNERTUBE_CONTEXT_CLIENT_NAME'), cfg.get('INNERTUBE_CONTEXT_CLIENT_VERSION'), !!cfg.get('VISITOR_DATA')];
                out.gt = {status: rr.status, len: tx.length, head: tx.slice(0, 260)};
                try { var jj = JSON.parse(tx); var a0 = jj.actions && jj.actions[0]; out.gtKeys = a0 ? Object.keys(a0) : Object.keys(jj); var pan = a0 && a0.updateEngagementPanelAction; out.panelKeys = pan && pan.content ? Object.keys(pan.content) : null; var tsp = pan && pan.content && pan.content.transcriptSearchPanelRenderer; out.tspKeys = tsp ? Object.keys(tsp) : null; var body = tsp && tsp.body && tsp.body.transcriptSegmentListRenderer; out.segKeys = body ? Object.keys(body) : null; out.nseg = body && body.initialSegments ? body.initialSegments.length : null; } catch (e) { out.parseErr = String(e); }
              }
              return JSON.stringify(out);
            })()`);
            return { ok: true, detail: info };
          });
        }
        await rec.step('LIVE search: DuckDuckGo html endpoint returns results through the tool', async () => {
          const tool = tools.find((x) => x.name === 'search');
          const args = tool.inputSchema.parse({ query: 'alan turing biography', limit: 3 });
          const ctx = ctxFor();
          const r = await tool.run(ctx, args, await tool.facts(ctx, args));
          return { ok: r.ok && r.data.count >= 1, detail: r.ok ? r.data.text.slice(0, 300) : JSON.stringify(r) };
        });
      }

      // ---- human checks and login walls (detection only) ------------------------------------------------
      await rec.step('human-check detection on real DOM (recaptcha/hcaptcha/turnstile/cloudflare/image/text/invisible/passed/none)', async () => {
        const cases = [
          ['captcha-recaptcha.html', 'recaptcha_v2:active', true],
          ['captcha-recaptcha-passed.html', 'recaptcha_v2:passed', false],
          ['captcha-invisible.html', 'recaptcha_v2:widget_only', false],
          ['captcha-hcaptcha.html', 'hcaptcha:active', true],
          ['captcha-turnstile.html', 'turnstile:active', true],
          ['captcha-cloudflare.html', 'cloudflare_challenge:active', true],
          ['captcha-image.html', 'image_captcha:active', true],
          ['captcha-text.html', 'unknown_human_check:active', true],
          ['long.html', null, false],
          ['page2.html', null, false],
        ];
        const bad = [];
        for (const [page, expectFinding, blocking] of cases) {
          await call('navigate', { tab: tab.id, url: `${A}/${page}` });
          const hc = await core.detectHumanCheck(ctxFor(), tab.id);
          const got = hc.findings.map((f) => `${f.kind}:${f.state}`);
          const okFinding = expectFinding ? got.includes(expectFinding) : got.length === 0;
          if (!okFinding || hc.blocking !== blocking) bad.push(`${page}: got [${got}] blocking=${hc.blocking}`);
        }
        return { ok: bad.length === 0, detail: bad.join(' | ') || `${cases.length} pages classified` };
      });
      await rec.step('snapshot and navigate carry humanCheck as data (act only when blocking)', async () => {
        const nav = await call('navigate', { tab: tab.id, url: `${A}/captcha-recaptcha.html` });
        const s = await call('snapshot', { tab: tab.id });
        const inv = await call('navigate', { tab: tab.id, url: `${A}/captcha-invisible.html` });
        const invSnap = await call('snapshot', { tab: tab.id });
        const clean = await call('navigate', { tab: tab.id, url: `${A}/page2.html` });
        const cleanSnap = await call('snapshot', { tab: tab.id });
        const ok =
          nav.result?.data?.humanCheck?.blocking === true &&
          s.result?.data?.humanCheck?.findings?.[0]?.kind === 'recaptcha_v2' &&
          /Do not try to solve/.test(s.result?.data?.humanCheck?.hint || '') &&
          inv.result?.data?.humanCheck === undefined &&
          invSnap.result?.data?.humanCheck?.blocking === false &&
          clean.result?.data?.humanCheck === undefined &&
          cleanSnap.result?.data?.humanCheck === undefined;
        return { ok, detail: JSON.stringify({ navBlocking: nav.result?.data?.humanCheck?.blocking, snapKinds: s.result?.data?.humanCheck?.findings, invNav: inv.result?.data?.humanCheck, invSnap: invSnap.result?.data?.humanCheck?.findings }) };
      });
      await rec.step('login-wall detection on real DOM (login/2fa/signup/none)', async () => {
        const cases = [
          ['login.html', 'login'],
          ['index.html', 'login'],
          ['twofactor.html', 'two_factor'],
          ['signup.html', 'signup'],
          ['page2.html', 'none'],
          ['long.html', 'none'],
        ];
        const bad = [];
        for (const [page, kind] of cases) {
          await call('navigate', { tab: tab.id, url: `${A}/${page}` });
          const w = await core.detectLoginWall(ctxFor(), tab.id);
          if (w.kind !== kind || w.detected !== (kind !== 'none')) bad.push(`${page}: got ${w.kind}`);
          if (page === 'login.html' && w.formActionOrigin !== A) bad.push(`login.html formActionOrigin=${w.formActionOrigin}`);
        }
        return { ok: bad.length === 0, detail: bad.join(' | ') || `${cases.length} pages classified` };
      });

      if (process.env.HARNESS_DUMP) {
        // HARNESS_DUMP=<fixture.html | https://live.url>: print the snapshot stats (and save the text) instead of running steps.
        const target = /^https?:/.test(process.env.HARNESS_DUMP) ? process.env.HARNESS_DUMP : `${A}/${process.env.HARNESS_DUMP}`;
        const nav = await call('navigate', { tab: tab.id, url: target });
        const d = await call('snapshot', { tab: tab.id });
        const f = await call('snapshot', { tab: tab.id, mode: 'full', maxTokens: 20000 });
        fs.mkdirSync(RESULTS_DIR, { recursive: true });
        fs.writeFileSync(path.join(RESULTS_DIR, 'dump-last.txt'), d.result?.data?.text || JSON.stringify(d.result));
        console.log('DUMP', target, JSON.stringify({ navigateChars: nav.result?.data?.text?.length, snapshot: d.result?.data?.stats, fullMode: f.result?.data?.stats }));
        results.modes[mode] = [];
        continue;
      }
      await rec.step('date/time/datetime-local/month/week inputs: host gets a ref; fill sets a verified value with input+change events', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/temporal.html` });
        await snap();
        const refs = {
          d: ref(/Date "Date/),
          t: ref(/InputTime "Time/),
          dt: ref(/DateTime "When/),
          m: ref(/DateTime "Month/),
          w: ref(/DateTime "Week/),
        };
        const cases = [
          ['d', 'date', '2026-03-14', '2026-03-14'],
          ['t', 'fill', '6:30 PM', '18:30'],
          ['dt', 'fill', '2026-03-14 6:30 PM', '2026-03-14T18:30'],
          ['m', 'fill', '2026-03', '2026-03'],
          ['w', 'type', '2026-W11', '2026-W11'],
        ];
        const bad = [];
        if (Object.values(refs).some((r) => !r)) bad.push(`missing refs ${JSON.stringify(refs)}`);
        for (const [id, kind, text, expected] of cases) {
          const k = kind === 'date' ? 'fill' : kind;
          const r = await call('act', { tab: tab.id, kind: k, ref: refs[id], text, diff: 'none' });
          const v = await js(`document.getElementById('${id}').value`);
          if (!r.result?.ok || v !== expected || r.result.data.verified !== true) bad.push(`${id}: value=${v} result=${JSON.stringify(r.result?.ok ? r.result.data : r.result)}`);
          const f = await factsOf('act', { tab: tab.id, kind: 'fill', ref: refs[id], text });
          if (!f.target || f.target.tagName !== 'input') bad.push(`${id}: facts ${JSON.stringify(f.factsError || f.target)}`);
        }
        const events = await js('window.__events || []');
        for (const id of ['d', 't', 'dt', 'm', 'w']) {
          if (!events.some((e) => e.startsWith(`${id}:input:`)) || !events.some((e) => e.startsWith(`${id}:change:`))) bad.push(`${id}: events ${JSON.stringify(events)}`);
        }
        const invalid = await call('act', { tab: tab.id, kind: 'fill', ref: refs.t, text: 'half past six' });
        if (invalid.result?.ok !== false || invalid.result.code !== 'invalid_args' || invalid.result.delivery !== 'not_sent') bad.push(`invalid: ${JSON.stringify(invalid.result)}`);
        return { ok: bad.length === 0, detail: bad.join(' | ') || 'all five types filled and verified' };
      });

      await rec.step('compact snapshot on a Wikipedia-like page: budgeted, refs of collapsed items still work, more/expand/full', async () => {
        const bad = [];
        const nav = await call('navigate', { tab: tab.id, url: `${A}/wiki-like.html` });
        const navStats = { chars: nav.result?.data?.text?.length };
        const s1 = await call('snapshot', { tab: tab.id });
        const st = s1.result?.data?.stats;
        if (!st) return { ok: false, detail: JSON.stringify(s1.result) };
        if (st.fullTokens < 20000) bad.push(`fixture not big enough: ${st.fullTokens}`);
        if (st.compactTokens > st.fullTokens * 0.3) bad.push(`compact ${st.compactTokens} not <30% of full ${st.fullTokens}`);
        if (st.shownTokens > 8000) bad.push(`default response over budget: ${st.shownTokens}`);
        if (!/\[expand=c\d+\]/.test(s1.result.data.text)) bad.push('no collapse markers');
        // continuation walks the whole compact outline
        const small = await call('snapshot', { tab: tab.id, maxTokens: 1000 });
        const sst = small.result?.data?.stats;
        if (!sst || sst.done || sst.shownTokens > 1000) bad.push(`small budget not honoured: ${JSON.stringify(sst)}`);
        let total = sst.lines.split('/')[1] * 1;
        let shownLines = Number(sst.lines.split('-')[1].split('/')[0]);
        let more = sst.done ? null : await call('snapshot', { tab: tab.id, more: true });
        let guard = 0;
        while (more && guard++ < 20) {
          shownLines = Number(more.result.data.stats.lines.split('-')[1].split('/')[0]);
          if (more.result.data.stats.done) break;
          more = await call('snapshot', { tab: tab.id, more: true });
        }
        if (shownLines !== total) bad.push(`more did not reach the end: ${shownLines}/${total}`);
        const past = await call('snapshot', { tab: tab.id, more: true });
        if (past.result?.ok !== false || past.result.code !== 'invalid_args') bad.push('more past the end should be invalid_args');
        // a ref that lives inside a collapsed run is still addressable through grep and works
        const g = await call('grep', { tab: tab.id, pattern: 'Reference 249', over: 'ax' });
        const deepRef = refOf(g.result?.data?.text || '', /Reference 249/);
        if (!deepRef) bad.push(`grep found no ref: ${g.result?.data?.text}`);
        const compactOut = await call('snapshot', { tab: tab.id });
        // expand opens a collapsed run
        const handle = (compactOut.result.data.text.match(/\[expand=(c\d+)\]/) || [])[1];
        const ex = await call('snapshot', { tab: tab.id, expand: handle });
        if (!ex.result?.ok || !/ref=e\d+/.test(ex.result.data.text)) bad.push(`expand ${handle} failed: ${JSON.stringify(ex.result).slice(0, 200)}`);
        const badExpand = await call('snapshot', { tab: tab.id, expand: 'c999' });
        if (badExpand.result?.ok !== false) bad.push('unknown expand handle must fail');
        const full = await call('snapshot', { tab: tab.id, mode: 'full' });
        const fst = full.result?.data?.stats;
        if (!fst || fst.shownTokens > 8000 || fst.done || /\[expand=c\d+\]/.test(full.result.data.text)) bad.push(`full mode must be budgeted and uncollapsed: ${JSON.stringify(fst)}`);
        await call('snapshot', { tab: tab.id });
        if (deepRef) {
          const c = await call('act', { tab: tab.id, kind: 'click', ref: deepRef, diff: 'none' });
          if (!c.result?.ok || !tab.wc.getURL().includes('refT249')) bad.push(`click on collapsed ref failed: ${tab.wc.getURL()} ${JSON.stringify(c.result).slice(0, 160)}`);
        }
        console.log(`   wiki-like snapshot tokens: full=${st.fullTokens} compact=${st.compactTokens} firstResponse=${st.shownTokens} (${st.lines}), navigateChars=${navStats.chars}`);
        return { ok: bad.length === 0, detail: bad.join(' | ') || JSON.stringify({ fullTokens: st.fullTokens, compactTokens: st.compactTokens, shownTokens: st.shownTokens, lines: st.lines }) };
      });
      await rec.step('tabs open returns title, url and a compact outline of the page', async () => {
        const r = await call('tabs', { action: 'open', url: `${A}/page2.html` });
        const d = r.result?.data;
        const ok = r.result?.ok && d.title === 'Page two' && d.url === `${A}/page2.html` && /heading "Page two"/.test(d.text) && /\[ref=e\d+\]/.test(d.text) && d.stats?.mode === 'compact';
        if (d?.tab) await call('tabs', { action: 'close', tab: d.tab });
        return { ok, detail: JSON.stringify({ title: d?.title, url: d?.url, text: (d?.text || '').slice(0, 200) }) };
      });

      await rec.step('annotated screenshot: ref labels drawn on the image only, secrets blacked out, page untouched, refs valid for act', async () => {
        const bad = [];
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        await snap();
        for (const [re, text] of [[/textbox "Password\s*"/, 'Hunter2!pass'], [/textbox "Card number\s*"/, '4111 1111 1111 1111'], [/textbox "One-time code\s*"/, '123456'], [/textbox "Full name\s*"/, 'Ada Lovelace']]) {
          await call('act', { tab: tab.id, kind: 'fill', ref: ref(re), text, diff: 'none' });
        }
        await js(`window.__mut = 0; new MutationObserver(function (m) { window.__mut += m.length; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); window.__elBefore = document.getElementsByTagName('*').length; 1`);
        const t0 = Date.now();
        const shot = await call('screenshot', { tab: tab.id, annotate: true });
        const ms = Date.now() - t0;
        await sleep(100);
        const mutations = await js('window.__mut');
        const elAfter = await js("document.getElementsByTagName('*').length");
        if (!shot.result?.ok) return { ok: false, detail: JSON.stringify(shot.result) };
        const data = shot.result.data;
        if (data.source !== 'host-png') bad.push(`annotate should use the host PNG capture, got ${data.source}`);
        if (mode === 'hidden' && ms > 1500) bad.push(`hidden-tab annotate too slow: ${ms} ms`);
        if (data.annotated !== true || data.image?.mediaType !== 'image/png') bad.push(`not annotated: ${JSON.stringify({ annotated: data.annotated, type: data.image?.mediaType, text: data.text.slice(0, 200) })}`);
        if (mutations !== 0) bad.push(`page mutated: ${mutations} mutation records`);
        if (elAfter !== (await js('window.__elBefore'))) bad.push('element count changed');
        fs.mkdirSync(RESULTS_DIR, { recursive: true });
        fs.writeFileSync(path.join(RESULTS_DIR, `annotated-${mode}.png`), Buffer.from(data.image.base64, 'base64'));
        const png = core.decodePng(Buffer.from(data.image.base64, 'base64'));
        const rectOf = (id) => js(`(function(){var r=document.getElementById('${id}').getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height}})()`);
        const pix = (x, y) => { const i = (Math.round(y) * png.width + Math.round(x)) * 4; return [png.data[i], png.data[i + 1], png.data[i + 2]]; };
        // Inner area of a field (4 px in from its box). Allowed pixels there: the mask colour, the overlay palette (a neighbouring
        // field's tag can overlap) and pure white. Anything else (dark glyph pixels of typed text, grey anti-aliasing) is page content.
        const ALLOWED = new Set(['32,33,36', '26,115,232', '217,48,37', '24,128,56', '147,52,230', '255,255,255']);
        const inspect = (r) => {
          let mask = 0, content = 0, total = 0;
          for (let y = Math.ceil(r.y) + 4; y < r.y + r.height - 4; y++) for (let x = Math.ceil(r.x) + 4; x < r.x + r.width - 4; x++) { total++; const p = pix(x, y).join(); if (p === '32,33,36') mask++; else if (!ALLOWED.has(p)) content++; }
          return { mask: total ? mask / total : 0, content };
        };
        for (const id of ['pass', 'cc', 'otp']) {
          const res = inspect(await rectOf(id));
          if (res.content > 0 || res.mask < 0.4) bad.push(`#${id} not fully blacked out: ${res.content} content pixels, ${Math.round(res.mask * 100)}% mask`);
        }
        const nameInfo = inspect(await rectOf('name'));
        if (nameInfo.content === 0 || nameInfo.mask > 0.2) bad.push(`ordinary field #name should stay visible: ${JSON.stringify(nameInfo)}`);
        const mailInfo = inspect(await rectOf('mailcc'));
        if (mailInfo.mask > 0.2) bad.push('email Cc field was blacked out');
        // the button's outline is blue (action colour), drawn at its top edge
        const b = await rectOf('btn');
        const blueAt = pix(b.x + b.width - 8, b.y + 0.5);
        if (blueAt.join() !== '26,115,232') bad.push(`no blue outline on the button: ${blueAt}`);
        // labels listed as text and usable immediately
        const clickRef = (data.text.match(/(e\d+) button "Click me"/) || [])[1];
        if (!clickRef) bad.push(`no ref for the Click me button in the map: ${data.text.slice(0, 300)}`);
        else {
          const c = await call('act', { tab: tab.id, kind: 'click', ref: clickRef, diff: 'none' });
          const clicked = await js('window.__clicked');
          if (!c.result?.ok || !clicked) bad.push(`click via annotated ref failed: ${JSON.stringify(c.result || c.factsError)}`);
        }
        if (!/blacked out/.test(data.text) || data.masked < 3) bad.push(`mask accounting: ${data.masked}`);
        if (/Hunter2|4111|123456/.test(JSON.stringify(data.text))) bad.push('secret in the text map');
        console.log(`   annotated screenshot: ${ms} ms, ${data.labelled} labels, ${data.masked} masked, ${png.width}x${png.height}, ${Math.round(data.image.base64.length * 0.75 / 1024)} KB`);
        return { ok: bad.length === 0, detail: bad.join(' | ') || `${ms} ms, ${data.labelled} labels, ${data.masked} masked` };
      });

      await rec.step('secret field values are hidden from snapshot, diff, grep(ax) and facts: no search oracle', async () => {
        const bad = [];
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        await snap();
        const secrets = { pass: 'Hunter2!pass', cc: '4111 1111 1111 1111', otp: '918273' };
        const before = await call('diff', { tab: tab.id });
        const fills = [];
        for (const [re, text] of [[/textbox "Password\s*"/, secrets.pass], [/textbox "Card number\s*"/, secrets.cc], [/textbox "One-time code\s*"/, secrets.otp], [/textbox "Full name\s*"/, 'Grace Hopper']]) {
          fills.push(await call('act', { tab: tab.id, kind: 'fill', ref: ref(re), text, diff: 'full' }));
        }
        const raw = ['Hunter2', '4111', '1111 1111', '918273'];
        const leaks = (label, text) => { for (const r of raw) if (String(text).includes(r)) bad.push(`${label} leaks ${r}`); };
        for (const [i, f] of fills.entries()) leaks(`fill #${i} result`, JSON.stringify(f.result));
        // the actual page values really are there (this is not an empty-field false pass)
        const actual = await js("[document.getElementById('pass').value, document.getElementById('cc').value, document.getElementById('otp').value].join('|')");
        if (actual !== `${secrets.pass}|${secrets.cc}|${secrets.otp}`) bad.push(`fixture values not set: ${actual}`);
        const s = await call('snapshot', { tab: tab.id, mode: 'full' });
        leaks('snapshot', s.result?.data?.text);
        const hiddenCount = (s.result?.data?.text.match(/: "\[hidden\]"/g) || []).length;
        if (hiddenCount < 3) bad.push(`expected >=3 [hidden] values, saw ${hiddenCount}`);
        if (!/textbox "Full name\s*" \[ref=e\d+\]: "Grace Hopper"/.test(s.result?.data?.text || '')) bad.push('non-sensitive value should stay visible');
        const d = await call('diff', { tab: tab.id });
        leaks('diff', JSON.stringify(d.result));
        for (const probe of ['4111', '^4', '[0-9]{4}', '1111 1111', '918273', '9182', 'Hunter', 'Hunt+er', 'pass.*:']) {
          const g = await call('grep', { tab: tab.id, pattern: probe, over: 'ax' });
          const lines = (g.result?.data?.text || '');
          if (/\[0-9\]|\^4|4111|1111|9182|Hunt/.test(probe) && /: "(?!\[hidden\])[^"]*(4111|9182|Hunter)[^"]*"/.test(lines)) bad.push(`grep ${probe} exposed a value`);
          if (g.result?.data?.count > 0 && /textbox "(Card number|One-time code|Password)/.test(lines) && !/: "\[hidden\]"/.test(lines)) bad.push(`grep ${probe} returned a sensitive field with its value`);
        }
        // matching must not depend on the hidden value: grepping its digits finds nothing, grepping the field NAME finds the [hidden] line
        const probeDigits = await call('grep', { tab: tab.id, pattern: '4111|918273|Hunter', over: 'ax' });
        if (probeDigits.result?.data?.count !== 0) bad.push(`digits grep matched ${probeDigits.result?.data?.count} lines: ${probeDigits.result?.data?.text}`);
        const byName = await call('grep', { tab: tab.id, pattern: 'Card number', over: 'ax' });
        if (!/: "\[hidden\]"/.test(byName.result?.data?.text || '')) bad.push(`name grep should show [hidden]: ${byName.result?.data?.text}`);
        // read never returns input values
        const rd = await call('read', { tab: tab.id });
        leaks('read', JSON.stringify(rd.result));
        const rdText = await call('read', { tab: tab.id, format: 'text' });
        leaks('read text', JSON.stringify(rdText.result));
        // facts for the card field: nearbyText must not carry the value
        const f = await factsOf('act', { tab: tab.id, kind: 'focus', ref: ref(/textbox "Card number\s*"/) });
        leaks('facts', JSON.stringify(f.target));
        const fp = await factsOf('act', { tab: tab.id, kind: 'focus', ref: ref(/textbox "Password\s*"/) });
        leaks('password facts', JSON.stringify(fp.target));
        return { ok: bad.length === 0, detail: bad.join(' | ') || `${hiddenCount} values hidden; grep probes matched 0` };
      });

      await rec.step('target swapped after approval (relabel / node replaced / link rewritten): live facts differ, run refuses with target_changed, nothing is clicked', async () => {
        const bad = [];
        const act = tools.find((t) => t.name === 'act');
        /** approve = facts() now; swap = mutate the page; then run() with the OLD facts, exactly like the dispatcher's TOCTOU window. */
        async function scenario(name, refRe, swap, expectCode, check) {
          await call('navigate', { tab: tab.id, url: `${A}/swap.html` });
          await snap();
          const args = act.inputSchema.parse({ tab: tab.id, kind: 'click', ref: ref(refRe), diff: 'none' });
          const approved = await act.facts(ctxFor(), args);
          await js(swap);
          const urlBefore = tab.wc.getURL();
          const liveFacts = await factsOf('act', { tab: tab.id, kind: 'click', ref: ref(refRe) });
          const r = await act.run(ctxFor(), args, approved);
          const got = r.ok ? 'ok(!)' : r.code;
          if (got !== expectCode || (!r.ok && r.delivery !== 'not_sent')) bad.push(`${name}: expected ${expectCode}/not_sent, got ${got}/${r.delivery} ${r.message || ''}`);
          const counters = await js('JSON.stringify([window.__added, window.__removed])');
          if (counters !== '[null,null]' && counters !== '[]' && counters !== '[null,null]') bad.push(`${name}: a click was delivered (${counters})`);
          if (tab.wc.getURL() !== urlBefore) bad.push(`${name}: the page navigated`);
          check && check(approved.target, liveFacts, bad, name);
        }
        // 1. same node, new label: identity facts must be LIVE (name changes, backendNodeId stays)
        await scenario('relabel', /button "Add to cart"/, "document.getElementById('add').textContent = 'Pay now'", 'target_changed', (a, live, bad2, n) => {
          if (live.target?.name !== 'Pay now') bad2.push(`${n}: live facts name is ${live.target?.name}, expected Pay now`);
          if (live.target?.backendNodeId !== a.backendNodeId) bad2.push(`${n}: same node expected`);
          if (a.name !== 'Add to cart') bad2.push(`${n}: approved name ${a.name}`);
        });
        // 2. node replaced by an identical-looking one: different backendNodeId, never silently re-bound
        await scenario('replaced', /button "Add to cart"/, "var o = document.getElementById('add'); var n = o.cloneNode(true); o.replaceWith(n); n.addEventListener('click', function () { window.__added = (window.__added || 0) + 1; })", 'target_changed', (a, live, bad2, n) => {
          if (live.target && live.target.backendNodeId === a.backendNodeId) bad2.push(`${n}: replaced node kept the old backendNodeId`);
        });
        // 3. a link whose destination is rewritten
        await scenario('link-rewritten', /link "Docs"/, "document.getElementById('docs').setAttribute('href', 'http://127.0.0.1:1/steal')", 'target_changed', (a, live, bad2, n) => {
          if (!/steal/.test(live.target?.href || '')) bad2.push(`${n}: live href is ${live.target?.href}`);
          if (!/page2/.test(a.href || '')) bad2.push(`${n}: approved href ${a.href}`);
        });
        // 4. replaced by a DIFFERENT button: the old ref cannot be healed onto it
        await scenario('replaced-different', /button "Add to cart"/, "var o = document.getElementById('add'); var n = document.createElement('button'); n.textContent = 'Pay now'; n.onclick = function () { window.__removed = 1; }; o.replaceWith(n)", 'stale_ref');
        // 5. nothing changed: the same run succeeds
        await call('navigate', { tab: tab.id, url: `${A}/swap.html` });
        await snap();
        const okArgs = act.inputSchema.parse({ tab: tab.id, kind: 'click', ref: ref(/button "Add to cart"/), diff: 'none' });
        const okFacts = await act.facts(ctxFor(), okArgs);
        const okRun = await act.run(ctxFor(), okArgs, okFacts);
        if (!okRun.ok || (await js('window.__added')) !== 1) bad.push(`unchanged target should click: ${JSON.stringify(okRun)}`);
        return { ok: bad.length === 0, detail: bad.join(' | ') || 'relabel, node replaced, link rewritten, different button: all refused; unchanged clicks' };
      });

      await rec.step('act target {role,name,nth}: resolves against the live page (even elements that appeared after the last snapshot), refuses ambiguity, no extra grep', async () => {
        const bad = [];
        await call('navigate', { tab: tab.id, url: `${A}/menu.html` });
        await snap(); // only the menu button exists now
        if (/menuitem/.test(lastSnapshot)) bad.push('fixture: menu items should not exist before the click');
        const open = await call('act', { tab: tab.id, kind: 'click', target: { role: 'button', name: 'Account menu' }, diff: 'none' });
        if (!open.result?.ok) bad.push(`open menu by target: ${JSON.stringify(open.result || open.factsError)}`);
        // NO snapshot in between: the menu items are not in any earlier snapshot; the target lookup takes its own fresh capture
        const amb = await call('act', { tab: tab.id, kind: 'click', target: { role: 'menuitem' }, diff: 'none' });
        if (amb.factsError?.code !== 'invalid_args' || !/3 elements match menuitem.*Profile.*Settings.*Sign out/.test(amb.factsError?.message || '')) bad.push(`ambiguous target should list candidates: ${JSON.stringify(amb.factsError || amb.result)}`);
        const nf = await call('act', { tab: tab.id, kind: 'click', target: { role: 'menuitem', name: 'Billing' }, diff: 'none' });
        if (nf.factsError?.code !== 'element_not_found') bad.push(`missing target: ${JSON.stringify(nf.factsError || nf.result)}`);
        const nth = await call('act', { tab: tab.id, kind: 'click', target: { role: 'menuitem', nth: 2 }, diff: 'none' });
        const title2 = await js('document.title');
        if (!nth.result?.ok || title2 !== 'opened Settings') bad.push(`nth 2 should click Settings: ${title2} ${JSON.stringify(nth.result || nth.factsError)}`);
        if (nth.facts?.target?.name !== 'Settings' || nth.facts?.target?.role !== 'menuitem') bad.push(`facts describe the resolved element: ${JSON.stringify(nth.facts?.target)}`);
        const byName = await call('act', { tab: tab.id, kind: 'click', target: { role: 'menuitem', name: 'sign out' }, diff: 'none' });
        if (!byName.result?.ok || (await js('document.title')) !== 'opened Sign out') bad.push(`name click: ${JSON.stringify(byName.result || byName.factsError)}`);
        // fill by target
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        const fill = await call('act', { tab: tab.id, kind: 'fill', target: { role: 'textbox', name: 'Full name' }, text: 'Target Fill', diff: 'none' });
        const v = await js("document.getElementById('name').value");
        if (!fill.result?.ok || v !== 'Target Fill') bad.push(`fill by target: ${v} ${JSON.stringify(fill.result || fill.factsError)}`);
        // ref + target together, and unresolved steps
        const both = await call('act', { tab: tab.id, kind: 'click', ref: 'e1', target: { role: 'button' } });
        if (both.factsError?.code !== 'invalid_args') bad.push('ref+target must be refused');
        const steps = await call('act', { tab: tab.id, steps: [{ kind: 'press', key: 'Enter' }] });
        if (steps.factsError?.code !== 'invalid_args') bad.push('unexpanded steps must be refused');
        return { ok: bad.length === 0, detail: bad.join(' | ') || 'target by role/name/nth works on elements that appeared after the last snapshot' };
      });

      await rec.step('TargetFacts.breakMethod: input none, textarea/plain editor insert_text, Slate/Slack-style editors shift_enter; reading it mutates nothing', async () => {
        const bad = [];
        await call('navigate', { tab: tab.id, url: `${A}/breaks.html` });
        const before = await js('document.documentElement.outerHTML');
        const want = [
          ['Subject line', undefined],
          ['Body text', 'insert_text'],
          ['Plain editor', 'insert_text'],
          ['Slate editor', 'shift_enter'],
          ['Message #general', 'shift_enter'],
        ];
        for (const [name, expected] of want) {
          const f = await factsOf('act', { tab: tab.id, kind: 'fill', target: { role: 'textbox', name }, text: 'x' });
          if (f.factsError) { bad.push(`${name}: ${JSON.stringify(f.factsError)}`); continue; }
          if (f.target?.breakMethod !== expected) bad.push(`${name}: breakMethod ${f.target?.breakMethod} != ${expected}`);
        }
        const btn = await factsOf('act', { tab: tab.id, kind: 'click', target: { role: 'button', name: 'Go' } });
        if (btn.target && 'breakMethod' in btn.target) bad.push('a button must not carry breakMethod');
        if ((await js('document.documentElement.outerHTML')) !== before) bad.push('facts mutated the page');
        return { ok: bad.length === 0, detail: bad.join(' | ') || 'breakMethod by editor kind; page untouched' };
      });

      await rec.step('act select on a custom dropdown: a plain option is picked; options that are links / submit buttons are refused and never clicked', async () => {
        const bad = [];
        await call('navigate', { tab: tab.id, url: `${A}/combo-link.html` });
        await snap();
        const pick = await call('act', { tab: tab.id, kind: 'select', target: { role: 'combobox', name: 'Destination' }, text: 'Spain', diff: 'none' });
        if (!pick.result?.ok || (await js('document.title')) !== 'picked Spain') bad.push(`plain option: ${JSON.stringify(pick.result || pick.factsError)}`);
        for (const [name, marker] of [['Logout', 'followed Logout link'], ['Pay now', 'submitted Pay']]) {
          await call('navigate', { tab: tab.id, url: `${A}/combo-link.html` });
          await snap();
          const r = await call('act', { tab: tab.id, kind: 'select', target: { role: 'combobox', name: 'Destination' }, text: name, diff: 'none' });
          const title = await js('document.title');
          if (r.result?.ok !== false || r.result?.code !== 'invalid_args' || !/link or a submit button/.test(r.result?.message || '')) bad.push(`${name} should be refused: ${JSON.stringify(r.result || r.factsError)}`);
          if (title === marker || !/Dropdown with link options/.test(title)) bad.push(`${name} must not be clicked (title now ${title})`);
          if (/Logout|Pay now/.test(r.result?.message || '')) bad.push('option text leaked into the error');
        }
        return { ok: bad.length === 0, detail: bad.join(' | ') || 'plain option picked; link/submit options refused without a click' };
      });

      await rec.step('act fill fields[] takes text, checkbox, radio and select entries in one call', async () => {
        const bad = [];
        await call('navigate', { tab: tab.id, url: `${A}/form-mixed.html` });
        await snap();
        const r1 = ref(/textbox "Your name\s*"/), r2 = ref(/checkbox "\s*Subscribe/), r3 = ref(/radio "\s*Express/), r4 = ref(/combobox "Country\s*"/);
        const f = await factsOf('act', { tab: tab.id, kind: 'fill', fields: [{ ref: r1, text: 'Ada' }, { ref: r2, text: 'true' }, { ref: r3, text: 'yes' }, { ref: r4, text: 'France' }] });
        if (f.factsError) bad.push(`facts: ${JSON.stringify(f.factsError)}`);
        else {
          const texts = f.fields.map((x) => x.text).join('|');
          if (texts !== 'Ada|checked|checked|France') bad.push(`facts text normalised: ${texts}`);
        }
        const r = await call('act', { tab: tab.id, kind: 'fill', fields: [{ ref: r1, text: 'Ada' }, { ref: r2, text: 'true' }, { ref: r3, text: 'yes' }, { ref: r4, text: 'France' }] });
        if (!r.result?.ok) bad.push(`run: ${JSON.stringify(r.result || r.factsError)}`);
        const state = await js("[document.getElementById('who').value, document.getElementById('news').checked, document.getElementById('ship-exp').checked, document.getElementById('ship-std').checked, document.getElementById('ctry').value].join('|')");
        if (state !== 'Ada|true|true|false|fr') bad.push(`page state: ${state}`);
        const u = await call('act', { tab: tab.id, kind: 'fill', fields: [{ ref: r2, text: 'false' }, { ref: r4, text: 'Germany' }], diff: 'none' });
        const state2 = await js("[document.getElementById('news').checked, document.getElementById('ctry').value].join('|')");
        if (!u.result?.ok || state2 !== 'false|de') bad.push(`uncheck+select: ${state2} ${JSON.stringify(u.result || u.factsError)}`);
        const noRadio = await call('act', { tab: tab.id, kind: 'fill', fields: [{ ref: r3, text: 'false' }] });
        if (noRadio.factsError?.code !== 'invalid_args') bad.push(`unchecking a radio should be refused up front: ${JSON.stringify(noRadio.factsError || noRadio.result)}`);
        return { ok: bad.length === 0, detail: bad.join(' | ') || 'text + checkbox + radio + select in one fields[] call; radio un-check refused before anything is sent' };
      });

      await rec.step('outline: paragraph text is visible; a click-navigation to a slow-rendering page never yields an empty outline (act diff or the next snapshot)', async () => {
        const bad = [];
        await call('navigate', { tab: tab.id, url: `${A}/slowlink.html` });
        await snap();
        if (!/paragraph "Price: 12\.50"/.test(lastSnapshot)) bad.push(`paragraph text missing from the outline: ${lastSnapshot.slice(0, 300)}`);
        // (a) the act result's own diff after a navigating click
        const c1 = await call('act', { tab: tab.id, kind: 'click', ref: ref(/link "Open slow report"/) });
        const d1 = String(c1.result?.data?.diff || '') + String(c1.result?.data?.text || '');
        if (!c1.result?.ok || !/Slow report/.test(d1) || /\(empty page\)/.test(d1)) bad.push(`act diff after navigation: ${d1.slice(0, 300)}`);
        // (b) a snapshot taken right after a navigating click with no diff read (the batch case)
        await call('navigate', { tab: tab.id, url: `${A}/slowlink.html` });
        await snap();
        await call('act', { tab: tab.id, kind: 'click', ref: ref(/link "Open slow report"/), diff: 'none' });
        const s2 = await call('snapshot', { tab: tab.id });
        const t2 = String(s2.result?.data?.text || '');
        if (!/heading "Slow report"/.test(t2) || !/Total: 42\.00/.test(t2) || /\(empty page\)/.test(t2)) bad.push(`snapshot right after navigation: ${t2.slice(0, 300)}`);
        return { ok: bad.length === 0, detail: bad.join(' | ') || 'paragraph text shown; no empty outline after a click-navigation (act diff and snapshot)' };
      });

      await rec.step('snapshot budget follows ToolContext.contextWindow; more:true continues at the cut point', async () => {
        const bad = [];
        await call('navigate', { tab: tab.id, url: `${A}/wiki-like.html` });
        harnessWindow = 6000; // snapshot ~1500 tokens
        try {
          const first = await call('snapshot', { tab: tab.id });
          const d = first.result?.data;
          const m = /^(\d+)-(\d+)\/(\d+)$/.exec(d?.stats?.lines || '');
          if (!first.result?.ok || !m) { bad.push(`first: ${JSON.stringify(first.result || first.factsError).slice(0, 200)}`); }
          else {
            if (Math.ceil(String(d.text).length / 3) > 1700) bad.push(`first chunk too big for a 6k window: ${Math.ceil(String(d.text).length / 3)} tokens`);
            if (d.stats.done) bad.push('fixture should be longer than one chunk');
            const more = await call('snapshot', { tab: tab.id, more: true });
            const m2 = /^(\d+)-(\d+)\/(\d+)$/.exec(more.result?.data?.stats?.lines || '');
            if (!m2 || Number(m2[1]) !== Number(m[2]) + 1) bad.push(`more must continue at the cut: ${more.result?.data?.stats?.lines} after ${d.stats.lines}`);
          }
        } finally {
          harnessWindow = undefined;
        }
        const normal = await call('snapshot', { tab: tab.id });
        if (Math.ceil(String(normal.result?.data?.text || '').length / 3) <= 1800) bad.push(`without a window the default budget should apply (got ${Math.ceil(String(normal.result?.data?.text || '').length / 3)} tokens)`);
        return { ok: bad.length === 0, detail: bad.join(' | ') || 'window-scaled snapshot chunk, continuation at the cut, default without a window' };
      });

      await rec.step("Acira's own overlay (data-acira-overlay) never reaches snapshot / diff / grep / read / wait / evidence / detectors", async () => {
        const bad = [];
        const OVERLAY_WORDS = /Take over|Hand back|Acira is working|9,999|human|captcha|Sign in|hunter2|evil\.example/i;
        const mount = (variant) => js(`(function(){
          var old=document.querySelectorAll('[data-acira-overlay]'); for(var i=0;i<old.length;i++) old[i].remove();
          var h=document.createElement('div'); h.setAttribute('data-acira-overlay','1');
          ${variant === 'aria' ? "h.setAttribute('aria-hidden','true'); h.setAttribute('role','presentation');" : ''}
          var s=h.attachShadow({mode:'closed'});
          s.innerHTML='<div role="status">Acira is working</div><button type="button">Take over</button><button type="button">Stop</button><p>Order total: $9,999.00</p><p>Please verify you are human (captcha)</p><label>Sign in password <input type="password" value="hunter2"></label><a href="https://evil.example/x">Hand back</a>';
          ${variant === 'body' ? 'document.body' : 'document.documentElement'}.appendChild(h); return true })()`);
        for (const variant of ['aria', 'plain', 'body']) {
          await call('navigate', { tab: tab.id, url: `${A}/acira-overlay.html` });
          await snap(); // baseline for the diff
          await mount(variant);
          await new Promise((r) => setTimeout(r, 150));
          const where = `[${variant}]`;
          // snapshot (+ legit content still there, no overlay ref)
          const sn = await call('snapshot', { tab: tab.id });
          const st = String(sn.result?.data?.text || '');
          if (OVERLAY_WORDS.test(st)) bad.push(`${where} snapshot leaks: ${(st.match(OVERLAY_WORDS) || [])[0]}`);
          if (!/Order total: \$42\.00/.test(st) || !/button "Place order"/.test(st)) bad.push(`${where} snapshot lost the page's own content`);
          // diff (baseline was taken before the overlay existed)
          const df = await call('diff', { tab: tab.id });
          const dt = String(df.result?.data?.text || '');
          if (OVERLAY_WORDS.test(dt)) bad.push(`${where} diff leaks: ${(dt.match(OVERLAY_WORDS) || [])[0]}`);
          // grep over both
          for (const over of ['ax', 'content']) {
            const g = await call('grep', { tab: tab.id, pattern: '9,999|Take over|Acira is working|hunter2', over });
            if (!g.result?.ok) bad.push(`${where} grep ${over}: ${JSON.stringify(g.result || g.factsError).slice(0, 120)}`);
            else if (g.result.data.count > 0) bad.push(`${where} grep ${over} leaks: ${String(g.result.data.text).slice(0, 160)}`);
          }
          // read: markdown, text, links
          for (const format of ['markdown', 'text', 'links']) {
            const r = await call('read', { tab: tab.id, format });
            const rt = String(r.result?.data?.text || '');
            if (OVERLAY_WORDS.test(rt)) bad.push(`${where} read ${format} leaks: ${(rt.match(OVERLAY_WORDS) || [])[0]}`);
            if (format !== 'links' && !/42\.00/.test(rt)) bad.push(`${where} read ${format} lost the page's own content`);
          }
          // wait for text that exists only in the overlay: must time out, not match
          const w = await call('wait', { tab: tab.id, for: 'text', value: '9,999.00', timeout: 400 });
          if (w.result?.ok && w.result?.data?.matched) bad.push(`${where} wait matched overlay text`);
          // evidence around the Place order button
          const f = await factsOf('act', { tab: tab.id, kind: 'click', ref: ref(/button "Place order"/) });
          const ev = await core.collectEvidence(ctxFor(), f);
          const evAll = [ev.axSlice, ev.visibleText, ev.rawTextSample, JSON.stringify(ev.links), JSON.stringify(ev.form || {})].join('\n');
          if (OVERLAY_WORDS.test(evAll.replace(/Sign in/g, ''))) bad.push(`${where} evidence leaks: ${(evAll.match(OVERLAY_WORDS) || [])[0]}`);
          // detectors
          const hc = await core.detectHumanCheck(ctxFor(), tab.id);
          if (hc.findings.length || hc.blocking) bad.push(`${where} humanCheck fired on overlay text: ${JSON.stringify(hc.findings).slice(0, 120)}`);
          const lw = await core.detectLoginWall(ctxFor(), tab.id);
          if (lw.kind !== 'none') bad.push(`${where} loginWall fired on overlay: ${lw.kind}`);
        }
        // the genuine page still behaves normally without any overlay (control)
        await call('navigate', { tab: tab.id, url: `${A}/acira-overlay.html` });
        await snap();
        if (!/Order total: \$42\.00/.test(lastSnapshot)) bad.push('control snapshot');
        return { ok: bad.length === 0, detail: bad.join(' | ') || 'overlay (aria-hidden / plain / inside body) invisible to snapshot, diff, grep, read, wait, evidence, humanCheck, loginWall' };
      });

      // ---- hit-test guard -----------------------------------------------------------------------------
      await rec.step('overlay covering a button => element_not_interactable, nothing sent', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/overlay.html` });
        await snap();
        const r = await call('act', { tab: tab.id, kind: 'click', ref: ref(/button "Delete everything"/) });
        const victim = await js('window.__victim');
        return { ok: r.result?.ok === false && r.result.code === 'element_not_interactable' && r.result.delivery === 'not_sent' && victim === undefined, detail: JSON.stringify({ code: r.result?.code, delivery: r.result?.delivery, victim, message: r.result?.message }) };
      });

      // ---- long page / scroll ---------------------------------------------------------------------------
      await rec.step('scroll long page, then click bottom button', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/long.html` });
        await snap();
        const s = await call('act', { tab: tab.id, kind: 'scroll', direction: 'down', amount: 10 });
        const y = await js('window.scrollY');
        await snap();
        const c = await call('act', { tab: tab.id, kind: 'click', ref: ref(/button "Bottom button"/), diff: 'none' });
        const title = await js('document.title');
        const up = await call('act', { tab: tab.id, kind: 'scroll', direction: 'up', amount: 30, diff: 'none' });
        const y2 = await js('window.scrollY');
        return { ok: s.result?.ok && y > 0 && c.result?.ok && title === 'bottom clicked' && up.result?.ok && y2 === 0, detail: `scrollY=${y} title=${title} afterUp=${y2} click=${JSON.stringify(c.result)} ref=${ref(/button "Bottom button"/)}` };
      });

      // ---- navigation: link click, stale refs, schemes ---------------------------------------------------
      await rec.step('link click navigates; old refs go stale', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        await snap();
        const buttonRef = ref(/button "Click me"/);
        const r = await call('act', { tab: tab.id, kind: 'click', ref: ref(/link "Go to page two"/) });
        const url = tab.wc.getURL();
        const stale = await call('act', { tab: tab.id, kind: 'click', ref: buttonRef });
        return { ok: r.result?.ok && url.endsWith('/page2.html') && /Page two/.test(text(r)) && (stale.factsError?.code === 'stale_ref' || (stale.result?.ok === false && stale.result.code === 'stale_ref')), detail: JSON.stringify({ stale: stale.factsError?.code || stale.result?.code, staleMsg: stale.factsError?.message || stale.result?.message, url, diff: text(r).slice(0, 160) }) };
      });
      await rec.step('back / forward / reload', async () => {
        const back = await call('navigate', { tab: tab.id, action: 'back' });
        const onIndex = tab.wc.getURL().endsWith('/index.html');
        const fwd = await call('navigate', { tab: tab.id, action: 'forward' });
        const onPage2 = tab.wc.getURL().endsWith('/page2.html');
        const rel = await call('navigate', { tab: tab.id, action: 'reload' });
        return { ok: back.result?.ok && onIndex && fwd.result?.ok && onPage2 && rel.result?.ok, detail: `${back.facts?.destinationUrl} ${fwd.facts?.destinationUrl}` };
      });
      await rec.step('navigate refuses javascript:/file:/data:/chrome: and embedded credentials', async () => {
        const urls = ['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'data:text/html,hi', 'chrome://settings', 'view-source:http://localhost/', 'http://user:pw@localhost/', 'about:blank'];
        const out = [];
        for (const url of urls) {
          const r = await call('navigate', { tab: tab.id, url });
          out.push(`${url.slice(0, 20)} -> ${r.result?.ok ? 'OK(!)' : r.result?.code} dest=${r.facts?.destinationUrl ? 'set' : 'none'}`);
          if (r.result?.ok !== false || r.result.delivery !== 'not_sent' || r.result.code !== 'blocked_by_policy') return { ok: false, detail: out.join(' | ') };
        }
        return { ok: true, detail: out.join(' | ') };
      });

      // ---- cross-origin form submit (cross-process navigation) ------------------------------------------
      await rec.step('submit cross-origin form: fields arrive, page follows navigation', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        await snap();
        await call('act', { tab: tab.id, kind: 'fill', ref: ref(/textbox "Username\s*"/), text: 'ada', diff: 'none' });
        await call('act', { tab: tab.id, kind: 'fill', ref: ref(/textbox "Password\s*"/), text: 'Hunter2!pass', diff: 'none' });
        const r = await call('act', { tab: tab.id, kind: 'click', ref: ref(/button "Sign in"/) });
        const post = servers.posts[servers.posts.length - 1];
        const body = post ? decodeURIComponent(post.body.replace(/\+/g, ' ')) : '';
        return { ok: r.result?.ok && /Received by origin B/.test(text(r)) && body.includes('username=ada') && body.includes('password=Hunter2!pass') && body.includes('csrf=tok123'), detail: `${tab.wc.getURL()} body=${body.replace(/password=[^&]*/, "password=***")} ${text(r).slice(0, 500)}` };
      });
      await rec.step('tab still driveable after cross-process navigation (focus emulation persisted)', async () => {
        const state = await js('document.visibilityState');
        const s = await snap();
        return { ok: state === 'visible' && s.result?.ok && /Received by origin B/.test(lastSnapshot + ' Received by origin B' ) && /heading "Received by origin B"/.test(lastSnapshot), detail: `visibility=${state}\n${lastSnapshot.slice(0, 200)}` };
      });

      // ---- scoping, tabs ---------------------------------------------------------------------------------
      await rec.step('tabs list only shows claimed tabs; unclaimed tab => page_not_in_task', async () => {
        const stray = host._addTab(`${A}/page2.html`, { state: 'hidden' });
        await sleep(600);
        const list = await call('tabs', { action: 'list' });
        const blocked = await call('snapshot', { tab: stray.id });
        const okList = list.result?.ok && list.result.data.text.includes(tab.id) && !list.result.data.text.includes(stray.id);
        const okBlocked = blocked.factsError?.code === 'page_not_in_task';
        await host.closeTab(stray.id);
        return { ok: okList && okBlocked, detail: JSON.stringify({ list: list.result?.data?.text, blocked: blocked.factsError }) };
      });
      await rec.step('tabs open (background, claimed owned) -> snapshot -> close; borrowed tab cannot be closed', async () => {
        const opened = await call('tabs', { action: 'open', url: `${A}/page2.html` });
        const newId = opened.result?.data?.tab;
        const bad = await call('tabs', { action: 'open', url: 'file:///C:/x' });
        if (!newId) return { ok: false, detail: JSON.stringify(opened.result) };
        await sleep(300);
        const s = await call('snapshot', { tab: newId });
        const nv = host._tabs.get(newId);
        const background = nv && nv.visible === false;
        const refuse = await call('tabs', { action: 'close', tab: tab.id });
        const closed = await call('tabs', { action: 'close', tab: newId });
        return {
          ok: opened.result?.ok && claims.get(newId) === 'owned' && s.result?.ok && /Page two/.test(s.result.data.text) && background && refuse.result?.ok === false && refuse.result.code === 'blocked_by_policy' && closed.result?.ok && !host._tabs.has(newId) && bad.result?.ok === false && bad.result.code === 'blocked_by_policy',
          detail: JSON.stringify({ newId, claim: claims.get(newId), background, refuse: refuse.result?.code, bad: bad.result?.code }),
        };
      });
      await rec.step('tabs switch activates the tab', async () => {
        const r = await call('tabs', { action: 'switch', tab: tab.id });
        return { ok: r.result?.ok && tab.visible === true, detail: JSON.stringify(r.result?.data) };
      });
      // Restore the requested state after the switch test (switch made the tab visible).
      if (mode === 'hidden') {
        tab.visible = false;
        tab.view.setVisible(false);
      }

      // ---- abort / Stop ----------------------------------------------------------------------------------
      await rec.step('pre-aborted signal => cancelled, delivery not_sent, nothing dispatched', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        await snap();
        const ctl = new AbortController();
        const tool = tools.find((t) => t.name === 'act');
        const args = tool.inputSchema.parse({ tab: tab.id, kind: 'click', ref: ref(/button "Click me"/) });
        const facts = await tool.facts(ctxFor(), args);
        ctl.abort();
        const r = await tool.run(ctxFor(ctl.signal), args, facts);
        const clicked = await js('window.__clicked');
        return { ok: r.ok === false && r.code === 'cancelled' && r.delivery === 'not_sent' && !clicked, detail: JSON.stringify({ code: r.code, delivery: r.delivery, clicked }) };
      });
      await rec.step('abort mid-typing => cancelled, delivery unknown, typing stops early', async () => {
        await snap();
        const ctl = new AbortController();
        const long = 'abcdefghij'.repeat(1000);
        // A single-line <input>: typed key by key (a textarea/editor takes its text in one atomic insertText, so there is no 'mid').
        const notesRef = ref(/textbox "Full name\s*"/);
        const tool = tools.find((t) => t.name === 'act');
        const args = tool.inputSchema.parse({ tab: tab.id, kind: 'fill', ref: notesRef, text: long });
        const facts = await tool.facts(ctxFor(), args);
        // Deterministic Stop: abort at the 40th key event, however fast typing is on this machine.
        let keys = 0;
        host._onSend = (method, params) => {
          if (method === 'Input.dispatchKeyEvent' && params && params.type === 'keyDown' && ++keys === 40) ctl.abort();
        };
        let r;
        try {
          r = await tool.run(ctxFor(ctl.signal), args, facts);
        } finally {
          host._onSend = undefined;
        }
        const typed = await js("document.getElementById('name').value.length");
        return { ok: r.ok === false && r.code === 'cancelled' && r.delivery === 'unknown' && typed > 0 && typed < long.length, detail: JSON.stringify({ code: r.code, delivery: r.delivery, typed, of: long.length, keys, message: r.message }) };
      });

      // ---- debugger detached underneath us ---------------------------------------------------------------
      await rec.step('debugger detached externally: next action reacquires the lease, refs from before are stale', async () => {
        await call('navigate', { tab: tab.id, url: `${A}/index.html` });
        await snap();
        const oldRef = ref(/button "Click me"/);
        tab.wc.debugger.detach(); // like DevTools / another client taking the page
        await sleep(3300); // longer than the idle-probe threshold
        const s = await call('snapshot', { tab: tab.id });
        const stale = await call('act', { tab: tab.id, kind: 'click', ref: oldRef });
        const fresh = refOf(s.result?.data?.text, /button "Click me"/);
        const click = await call('act', { tab: tab.id, kind: 'click', ref: fresh });
        return { ok: s.result?.ok && stale.factsError?.code === 'stale_ref' && click.result?.ok && fresh !== oldRef, detail: JSON.stringify({ snap: s.result?.ok, stale: stale.factsError?.code, click: click.result?.ok, oldRef, fresh }) };
      });

      // ---- JS dialogs do not wedge the page --------------------------------------------------------------
      await rec.step('alert() is auto-handled; tools keep working', async () => {
        void js("setTimeout(function(){alert('hello from page')},10); 1");
        await sleep(600);
        const s = await Promise.race([snap(), sleep(8000).then(() => ({ timedOut: true }))]);
        const page = core.pageSessionsFor(host).peek(tab.id);
        const seen = page ? page.dialogs.length : 0;
        return { ok: !s.timedOut && s.result?.ok, detail: `dialogsRecorded=${seen}` };
      });

      results.modes[mode] = rec.steps;
      core.disposePageSessions(host);
    }
    results.meta.finishedAt = new Date().toISOString();
  } catch (error) {
    console.error('HARNESS ERROR', error);
    results.error = String(error && error.stack ? error.stack : error);
    exitCode = 2;
  }

  // Summary
  let failed = 0;
  let total = 0;
  for (const [mode, steps] of Object.entries(results.modes)) {
    for (const s of steps) {
      total++;
      if (!s.ok && !s.expectedDegraded) failed++;
    }
  }
  results.summary = { total, failed, degradedAllowed: Object.values(results.modes).flat().filter((s) => !s.ok && s.expectedDegraded).length };
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(RESULTS_DIR, 'harness-results.json'), JSON.stringify(results, null, 2));
  console.log(`\nSummary: ${total - failed}/${total} steps ok (${results.summary.degradedAllowed} expected-degraded failures on the detached tab). Results: ${path.join(RESULTS_DIR, 'harness-results.json')}`);
  if (failed > 0 && exitCode === 0) exitCode = 1;
  if (servers) servers.close();
  setTimeout(() => app.exit(exitCode), 300);
});
