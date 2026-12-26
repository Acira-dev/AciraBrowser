'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// "Send feedback / Report a problem" and OPT-IN anonymous crash / error reports, both sent to the founder's OWN Acira Cloud project (its `report` Edge Function, which stores them in
// that project's feedback_reports table). Never to the Acira Browser project, never to a third party: the address is derived from the app's Acira Cloud config (cloud.reportEndpoint()), so
// a build without Acira Cloud configured has nowhere to send anything and says so.
//
//   feedback  a message the person typed and sent on purpose, optional contact e-mail, optional redacted diagnostics zip (the same file Settings > Safety can save: versions, settings without
//             secrets, run receipts, scrubbed log lines; never task text, page content, passwords, keys). Linked to the account when signed in so support can answer.
//   error / crash   OFF BY DEFAULT. Only when the person turns on "Send anonymous crash reports": error name, a scrubbed stack, versions, a random per-install id. Never linked to an account, never any task
//             text, page content, address, secret. At most MAX_PER_RUN per launch, identical errors once.
// Everything text-like goes through scrub.cjs first (keys, tokens, e-mail addresses, URL paths, the person's home folder).
const fs = require('node:fs');
const nodeOs = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { scrubText } = require('./scrub.cjs');

const MAX_PER_RUN = 5;
const MAX_MESSAGE = 8000;
const MAX_DIAGNOSTICS_RAW = 1_700_000; // bytes of zip: base64 stays under the function's 2.5 MB limit
const EMAIL = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,255}\.[^\s@<>"']{2,}$/;

function ipcError(code, message) { return Object.assign(new Error(message), { code }); }

function readJson(file, fsApi) { try { return JSON.parse(fsApi.readFileSync(file, 'utf8')); } catch { return null; } }
function writeJson(file, value, fsApi) {
  try {
    fsApi.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fsApi.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    fsApi.renameSync(temp, file);
    return true;
  } catch { return false; }
}

const clip = (value, max) => String(value == null ? '' : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);

/**
 * @param {{
 *   cloud: any,                      // the agent-core Cloud (reportEndpoint(), session) or null when Acira Cloud is not configured
 *   userDataDir: string,
 *   appInfo?: { version?: string },
 *   diagnostics?: { build(options?: object): { zip: Buffer } },
 *   fsApi?: typeof fs, fetchImpl?: typeof fetch, now?: () => number,
 *   proc?: NodeJS.Process, os?: typeof nodeOs,
 *   randomBytes?: (n: number) => Buffer,
 *   log?: (...a: unknown[]) => void,
 * }} deps
 */
function createReporter(deps) {
  const fsApi = deps.fsApi || fs;
  const proc = deps.proc || process;
  const os = deps.os || nodeOs;
  const log = deps.log || (() => {});
  const fetchImpl = deps.fetchImpl || ((...a) => fetch(...a));
  const randomBytes = deps.randomBytes || crypto.randomBytes;
  const file = path.join(deps.userDataDir, 'acira-agent', 'reporting.json');

  let state = (() => {
    const raw = readJson(file, fsApi);
    return raw && raw.v === 1 ? { installId: typeof raw.installId === 'string' && /^[a-f0-9]{32}$/.test(raw.installId) ? raw.installId : null, crashReports: raw.crashReports === true } : { installId: null, crashReports: false };
  })();
  const persist = () => writeJson(file, { v: 1, installId: state.installId, crashReports: state.crashReports }, fsApi);
  /** A random id per installation: not derived from the account, the machine or the person; it lets the founder see "the same computer crashed twice" and rate limits per install. */
  const installId = () => {
    if (!state.installId) { state.installId = randomBytes(16).toString('hex'); persist(); }
    return state.installId;
  };

  const endpoint = () => { try { return deps.cloud && typeof deps.cloud.reportEndpoint === 'function' ? deps.cloud.reportEndpoint() : null; } catch { return null; } };

  function common() {
    return {
      installId: installId(),
      appVersion: clip(deps.appInfo && deps.appInfo.version, 40) || undefined,
      platform: clip(`${proc.platform}-${proc.arch}`, 40),
    };
  }

  async function post(body, { auth = false } = {}) {
    const target = endpoint();
    if (!target) throw ipcError('offline_mode', 'Acira Cloud is not set up in this build, so there is nowhere to send this. Use the support address in Settings instead.');
    const headers = { 'content-type': 'application/json', apikey: target.anonKey };
    if (auth && deps.cloud.session) {
      try { headers.authorization = `Bearer ${await deps.cloud.session.getAccessToken()}`; } catch { /* not signed in: the report goes in anonymously */ }
    }
    let res;
    try {
      res = await fetchImpl(target.url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    } catch {
      throw ipcError('network', 'Could not reach Acira. Check your connection and try again.');
    }
    // TELEM5: the function is not on the server yet (the platform answers 404 for a name it does not know): say so, not "try again in a moment" (a retry would never work)
    if (res.status === 404) throw ipcError('offline_mode', 'Sending feedback from the app is not available yet. Use the support address in Settings instead.');
    if (res.status === 429) throw ipcError('rate_limited', 'You have sent several reports recently. Please try again later.');
    if (res.status === 413) throw ipcError('too_large', 'That is too large to send. Try again without the diagnostics file.');
    if (!res.ok) throw ipcError('report_failed', res.status === 400 ? 'The report was not accepted. Check what you wrote and try again.' : 'Could not send this right now. Try again in a moment.');
    return true;
  }

  /** Feedback from the person's own button press. Returns {ok:true, diagnostics:boolean}. */
  async function sendFeedback(input) {
    const p = input && typeof input === 'object' ? input : {};
    const message = clip(p.message, MAX_MESSAGE).trim();
    if (!message) throw ipcError('invalid_args', 'Write a few words about what happened or what you would like.');
    const contact = clip(p.contact, 320).trim();
    if (contact && !EMAIL.test(contact)) throw ipcError('invalid_args', 'That does not look like an email address. Leave it empty or fix it.');
    const body = { kind: 'feedback', message, ...(contact ? { contact } : {}), ...common() };
    let attached = false;
    if (p.includeDiagnostics === true && deps.diagnostics) {
      let built;
      try { built = deps.diagnostics.build({ maxLogBytes: 96 * 1024, maxMainLog: 48 * 1024, maxTotal: 1_500_000 }); } catch (e) { log('feedback diagnostics failed:', e && e.message); built = null; }
      if (built && built.zip && built.zip.length <= MAX_DIAGNOSTICS_RAW) { body.diagnostics = { fileName: built.fileName, base64: built.zip.toString('base64') }; attached = true; }
    }
    await post(body, { auth: true });
    return { ok: true, diagnostics: attached };
  }

  // ---- opt-in crash / error reports ----
  let sent = 0;
  const seen = new Set();
  function details(extra) {
    const v = proc.versions || {};
    return {
      electron: clip(v.electron, 40), chrome: clip(v.chrome, 40), node: clip(v.node, 40), os: clip((() => { try { return os.release(); } catch { return ''; } })(), 40),
      arch: clip(proc.arch, 20), uptimeSeconds: Math.round(typeof proc.uptime === 'function' ? proc.uptime() : 0), ...extra,
    };
  }
  function enqueue(kind, message, extra) {
    if (state.crashReports !== true || sent >= MAX_PER_RUN || !endpoint()) return false;
    const key = `${kind}|${extra && extra.name}|${String(extra && extra.stack || message).split('\n').slice(0, 2).join('|')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    sent++;
    post({ kind, message: clip(scrubText(message), 500), details: details(extra), ...common() }).catch(e => log('crash report not sent:', e && e.message));
    return true;
  }
  /** An uncaught error of this program (name + scrubbed stack, no paths with a user name, no secrets). */
  function reportError(error, source) {
    const err = error && typeof error === 'object' ? error : { message: String(error) };
    return enqueue('error', err.message || 'error', {
      name: clip(err.name, 80) || 'Error', code: clip(err.code, 80) || undefined, source: clip(source, 80) || undefined,
      stack: clip(scrubText(String(err.stack || '')), 4000) || undefined,
    });
  }
  /** A process that went away: details come from Electron's render-process-gone / child-process-gone. */
  function reportCrash(info) {
    const d = info && typeof info === 'object' ? info : {};
    return enqueue('crash', `${clip(d.processType || 'process', 40)} gone: ${clip(d.reason, 60)}`, { reason: clip(d.reason, 60), exitCode: Number.isFinite(d.exitCode) ? d.exitCode : undefined, processType: clip(d.processType, 40) || undefined, name: clip(d.name, 80) || undefined, source: 'electron' });
  }

  /** Listens for failures. Nothing is ever sent unless the person turned reporting on (checked at the moment of the failure). Does not change how the app crashes or recovers. */
  function install({ app, process: p = proc } = {}) {
    const offs = [];
    try {
      const onException = (err, origin) => { reportError(err, origin); };
      p.on('uncaughtExceptionMonitor', onException); // a MONITOR: the normal crash behaviour is untouched
      offs.push(() => p.removeListener('uncaughtExceptionMonitor', onException));
    } catch { /* no process events here */ }
    if (app && typeof app.on === 'function') {
      const onRender = (_event, _contents, d) => { reportCrash({ processType: 'renderer', reason: d && d.reason, exitCode: d && d.exitCode }); };
      const onChild = (_event, d) => { if (d && d.reason !== 'clean-exit') reportCrash({ processType: d.type, reason: d.reason, exitCode: d.exitCode, name: d.name }); };
      app.on('render-process-gone', onRender);
      app.on('child-process-gone', onChild);
      offs.push(() => { try { app.removeListener('render-process-gone', onRender); app.removeListener('child-process-gone', onChild); } catch { /* app gone */ } });
    }
    return () => { for (const off of offs) { try { off(); } catch { /* ignore */ } } };
  }

  return {
    /** {crashReports: boolean (off until the person turns it on), canReport: boolean (Acira Cloud is configured)} */
    settings() { return { crashReports: state.crashReports === true, canReport: Boolean(endpoint()) }; },
    setCrashReports(on) {
      state.crashReports = on === true;
      if (state.crashReports) installId();
      persist();
      return this.settings();
    },
    sendFeedback, reportError, reportCrash, install,
  };
}

module.exports = { createReporter, MAX_PER_RUN, MAX_MESSAGE, MAX_DIAGNOSTICS_RAW };
