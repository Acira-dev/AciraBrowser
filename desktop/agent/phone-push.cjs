'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Phone push, PC side: when something is waiting on the person (an approval, a permission card, a sign-in hand-off, an account grant, a connected agent, a finished task) and the
// person's phone has registered for notifications, ask the founder's own Acira Cloud project (its `phone-push` Edge Function) to wake that phone with a Web Push. The phone page
// (hosted, installed to the home screen) registered its push subscription with the same function and gave this PC a random TOKEN over the signed relay (POST /api/push); the
// function only sends to whoever holds it.
//
//   Where the wake-ups come from: waits.cjs (U2) announces EVERY wait on the person with the same text the OS notification shows ("Approve purchase of $12.99 on example.com"); once
//   attachWaits(waits) is called this notifier mirrors those texts to the phone and the older, text-less approval / finished-run hooks of phone-server.cjs stand down (no double push).
//   Without waits (a build that has none) the old hooks still send the fixed-words push.
//   What leaves this computer: the relay channel id (derived from the pairing secret), the token, the kind, and that short text: an action type, a site host and a money amount,
//   built by waits.cjs from fixed templates. NEVER page text, a button name, a task title (a finished task is sent as "Your task is done.") or a secret. The text rides inside TLS to the
//   function, which encrypts it to the phone's browser (RFC 8291) and neither stores nor logs it. Off unless Acira Cloud is configured AND "From anywhere" is on AND the phone
//   enabled notifications (its token). Never throws into the approval path.
const {channelIdFor} = require('./phone-relay.cjs');

const MIN_APPROVAL_GAP_MS = 4000;     // a burst of approvals buzzes the phone once, the page shows them all
const MIN_ATTENTION_GAP_MS = 4000;
const MIN_DONE_GAP_MS = 30000;
const SHORT_RUN_MS = 20000;           // a task that finished within 20 s did not need "it finished" on the phone
const TIMEOUT_MS = 8000;
const FINISHED = new Set(['done', 'error']);
const MAX_TITLE = 60, MAX_BODY = 140;

/** The push kind and gap for a wait kind of waits.cjs. */
const WAIT_KINDS = {approval: ['approval', MIN_APPROVAL_GAP_MS], finished: ['done', MIN_DONE_GAP_MS], card: ['attention', MIN_ATTENTION_GAP_MS], takeover: ['attention', MIN_ATTENTION_GAP_MS], grant: ['attention', MIN_ATTENTION_GAP_MS], lease: ['attention', MIN_ATTENTION_GAP_MS]};

/** Plain short single-line text (control and direction-changing characters become spaces). */
function clean(value, max) {
  return typeof value === 'string'
    ? Array.from(value, ch => { const c = ch.charCodeAt(0); return c < 32 || c === 127 || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff ? ' ' : ch; }).join('').replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
}

/** A finished task's text names the person's chat title (`"Book flights" is done.`): that stays on this computer, the phone is told "Your task ...". */
const withoutTitle = body => body.replace(/^"[^"]*"/, 'Your task');

/**
 * @param {{
 *   getConfig: () => ({url?: string, anonKey?: string, functionsUrl?: string} | null),
 *   devices: () => Array<{deviceId: string, key: string|null, pushToken?: string|null, revokedAt?: number|null}>,   // key is base64url, as stored
 *   enabled?: () => boolean,       // is "From anywhere" on?
 *   fetchImpl?: typeof fetch, now?: () => number, log?: (...a: unknown[]) => void,
 * }} deps
 */
function createPushNotifier(deps) {
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  const fetchImpl = deps.fetchImpl || ((...a) => fetch(...a));
  const last = new Map();      // `${deviceId}|${pushKind}` -> ms
  const started = new Map();   // runId -> ms
  const durations = new Map(); // runId -> ms it ran (kept briefly: waits.cjs announces "finished" a moment after the run ended)
  let waitSources = 0;         // > 0 once waits.cjs feeds this notifier: it then owns approvals and finished tasks

  /** `<functions>/phone-push/notify`, or null when Acira Cloud is not configured (or is not https / this computer). */
  function endpoint() {
    let c;
    try { c = deps.getConfig(); } catch { return null; }
    if (!c || typeof c.url !== 'string' || typeof c.anonKey !== 'string' || !c.anonKey) return null;
    const base = (typeof c.functionsUrl === 'string' && c.functionsUrl ? c.functionsUrl : `${c.url.replace(/\/+$/, '')}/functions/v1`).replace(/\/+$/, '');
    try {
      const u = new URL(base);
      const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
    } catch { return null; }
    return {url: `${base}/phone-push/notify`, anonKey: c.anonKey};
  }

  async function wake(device, kind, text) {
    const target = endpoint();
    if (!target || !device.key || !device.pushToken) return false;
    let channel;
    try { channel = channelIdFor(Buffer.from(device.key, 'base64url')); } catch { return false; }
    const payload = {channel, token: device.pushToken, kind};
    if (text && text.title && text.body) { payload.title = text.title; payload.body = text.body; }
    try {
      const res = await fetchImpl(target.url, {
        method: 'POST', headers: {'content-type': 'application/json', apikey: target.anonKey},
        body: JSON.stringify(payload), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.ok;
    } catch (error) { log('phone push not sent:', error && error.message); return false; }
  }

  /** Only phones that opted in (a token), only while "From anywhere" is on, never a revoked device. */
  function targets() {
    if (deps.enabled && !deps.enabled()) return [];
    let list = [];
    try { list = deps.devices(); } catch { return []; }
    return list.filter(d => d && !d.revokedAt && d.key && d.pushToken);
  }

  function send(kind, gapMs, text) {
    const t = now();
    for (const device of targets()) {
      const key = `${device.deviceId}|${kind}`;
      if (t - (last.get(key) || 0) < gapMs) continue;
      last.set(key, t);
      void wake(device, kind, text);
    }
  }

  function trackRun(runId, state) {
    const id = String(runId);
    if (FINISHED.has(String(state)) || ['stopped', 'interrupted', 'idle'].includes(String(state))) {
      const began = started.get(id);
      started.delete(id);
      if (began) { durations.set(id, now() - began); if (durations.size > 200) durations.delete(durations.keys().next().value); }
      return began ? now() - began : undefined;
    }
    if (!started.has(id)) {
      started.set(id, now());
      if (started.size > 200) started.delete(started.keys().next().value);
    }
    return undefined;
  }

  return {
    /** An approval is waiting (phone-server.cjs hook). Stands down when waits.cjs is the source: it sends the same push WITH the text. */
    onApproval() { if (!waitSources) send('approval', MIN_APPROVAL_GAP_MS); },
    /** run.state changes (phone-server.cjs hook): keeps the run clock; without waits.cjs a task that ran a while and ended (done / error) tells the phone it finished. */
    onRunState(runId, state) {
      const ran = trackRun(runId, state);
      if (!waitSources && FINISHED.has(String(state)) && ran !== undefined && ran >= SHORT_RUN_MS) send('done', MIN_DONE_GAP_MS);
    },
    /**
     * One wait announced by waits.cjs: {kind, title, body, runId, ...}. The text is the OS notification's text, cleaned and capped again here. A finished task is skipped when it
     * ran under 20 s, and its quoted chat title is replaced by "Your task".
     */
    onWait(info) {
      try {
        if (!info || typeof info !== 'object') return;
        const mapped = WAIT_KINDS[info.kind];
        if (!mapped) return;
        const [kind, gap] = mapped;
        if (kind === 'done') {
          const ran = durations.get(String(info.runId));
          if (ran !== undefined && ran < SHORT_RUN_MS) return;
        }
        const title = clean(info.title, MAX_TITLE);
        const body = clean(kind === 'done' ? withoutTitle(String(info.body || '')) : info.body, MAX_BODY);
        send(kind, gap, title && body ? {title, body} : undefined);
      } catch (error) { log('phone push wait failed:', error && error.message); }
    },
    /** Mirror waits.cjs (U2): every wait on the person reaches an opted-in phone with the text of the OS notification. Returns the unsubscribe function. */
    attachWaits(waits) {
      if (!waits || typeof waits.onWait !== 'function') return () => {};
      const off = waits.onWait(info => this.onWait(info));
      waitSources++;
      return () => { try { off(); } finally { waitSources = Math.max(0, waitSources - 1); } };
    },
    get waitsAttached() { return waitSources > 0; },
    /** Test seam. */
    _wake: wake,
  };
}

module.exports = {createPushNotifier, MIN_APPROVAL_GAP_MS, MIN_ATTENTION_GAP_MS, MIN_DONE_GAP_MS, SHORT_RUN_MS};
