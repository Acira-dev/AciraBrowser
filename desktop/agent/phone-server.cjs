'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Phone approve / Stop (stream V, F29). Opt-in LAN HTTP listener so a paired phone can Allow once / Deny a pending approval, or Stop a task
// or everything. It can never create rules, never "Always", never read page content, and it carries no screenshots.
//
// Why HMAC and not WebCrypto: a page served over http://<lan-ip> is not a secure context, so crypto.subtle (and the ECDSA design of
// 21-security-differentiators) is unavailable on the phone. The QR carries a fresh 32-byte secret k in the URL fragment (never sent to the
// server by the browser); every request is authenticated with HMAC-SHA256(k, METHOD|path|ts|nonce|sha256(body)) computed in the page by
// @noble/hashes (apps/agent-panel/phone). The LAN is cleartext, so the design assumes an eavesdropper can read traffic but cannot forge it:
//   - the key never crosses the network after the QR; pairing must happen within 5 minutes of showing the QR and works once;
//   - timestamp +-60 s and a nonce cache stop replays; a body hash binds the approval id, digest and choice;
//   - only 'allow_once' | 'deny' | 'stop_run' | 'stop_all' are accepted; the first answer wins (R's approvals are one-shot and digest-bound);
//   - content is template-friendly data with masked values: no screenshots, no model text ("Agent says" is not sent);
//   - requests with a foreign Origin or Host (DNS rebinding) are refused; devices can be revoked at once (open streams are closed).
//   - R101 S1 (audit 113 L2/R5): the LAN page is cleartext HTTP, so someone on the same network can rewrite its script and read the key. A device paired
//     there (or any request on the LAN path) may therefore only Stop, Deny and Allow once the low-risk questions; money, credentials, deletes, account and
//     rule changes, data leaving and anything the engine marks high-impact stay pending on the PC ("Approve this one on your computer"). Only a device
//     paired through the https relay page, calling over the relay, keeps full approval. The refusal is made here, never by the page.
//
// Wiring (desktop/agent/browser-host.cjs or agent-main.cjs, stream F):
//   const phone = createPhoneServer({approvals:{answer(a), pending?()}, stop:{run(runId), all()}, devices:{list, put, revoke}, pageDir, onAudit});
//   events.on(ev => phone.onRunEvent(ev));   IPC phone.status -> phone.status(); phone.pair -> phone.enable({ip}) then phone.startPairing(); phone.revoke -> phone.revoke(id)
const http = require('node:http');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const {sealPicture, pictureState, MAX_BYTES: PICTURE_MAX_BYTES} = require('./phone-picture.cjs');

const DEFAULT_PORT = 47822;
const PAIR_TTL_MS = 5 * 60 * 1000;
const TS_WINDOW_MS = 60 * 1000;
const NONCE_TTL_MS = 2 * TS_WINDOW_MS + 5000;
const MAX_BODY = 8 * 1024;
const MAX_STREAMS_PER_DEVICE = 2;
const MAX_STREAMS = 8;
const HEARTBEAT_MS = 15000;
const FAIL_LIMIT = 30;
const FAIL_WINDOW_MS = 60 * 1000;
const MAX_NONCES = 5000;
const ANSWER_CHOICES = new Set(['allow_once', 'deny', 'stop_run', 'stop_all']);
const PHONE_CHOICES = ['allow_once', 'deny']; // what a phone may ever pick on an approval card
// R101 S1: the only kinds of question a phone without the encrypted relay may Allow. Anything else (money, credentials, delete, account change, OAuth consent, data
// leaving, a class this list does not know) is answered on the computer. An allow-list, so a class added later is locked until someone decides it is low-risk.
const LAN_LOW_RISK_CLASSES = new Set(['read', 'navigate', 'nav_new_origin', 'tab_open', 'input_text', 'select', 'click', 'submit_form', 'file_download', 'connector_read']);
const ON_COMPUTER_EN = 'Approve this one on your computer, or re-pair this phone through Acira Cloud to approve everything from it.'; // R101 SEC-L2b: says plainly how to approve everything from this phone (re-pair it over the encrypted relay)
const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const DEVICE_RE = /^[A-Za-z0-9_-]{8,40}$/;
const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2'}; // the page's own Inter (DI-2: the browser's type)

const b64url = buffer => Buffer.from(buffer).toString('base64url');
const sha256hex = data => crypto.createHash('sha256').update(data).digest('hex');
const hmacHex = (key, message) => crypto.createHmac('sha256', key).update(message).digest('hex');

/** The exact string both sides sign. Exported so the phone page tests can share the vector. */
function signingString(method, pathname, ts, nonce, body) {
  return `${String(method).toUpperCase()}|${pathname}|${ts}|${nonce}|${sha256hex(body)}`;
}
function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !/^[0-9a-f]{64}$/.test(a) || !/^[0-9a-f]{64}$/.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

/** RFC 1918 private IPv4 (10/8, 172.16/12, 192.168/16). */
function isPrivateLan(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip));
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (m.slice(1).some(n => Number(n) > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// masking for the cleartext LAN: nothing typed by the model or read from a page leaves unmasked
// ---------------------------------------------------------------------------------------------------------------------------------
const SENSITIVE_KEY = /pass|pwd|secret|token|otp|cvv|cvc|card|number|iban|ssn/i;
function maskString(value) {
  const text = String(value);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) { const [local, domain] = text.split('@'); return `${local.slice(0, local.length <= 3 ? 1 : 3)}...@${domain}`; }
  // A URL keeps its site and path; query strings and fragments can carry tokens and never leave the PC.
  if (/^https?:\/\//i.test(text)) { try { const url = new URL(text); return `${url.origin}${url.pathname.length > 40 ? `${url.pathname.slice(0, 37)}...` : url.pathname}${url.search || url.hash ? '?...' : ''}`; } catch { /* fall through */ } }
  if (/\d{9,}/.test(text)) return text.replace(/\d{9,}/g, run => `${'•'.repeat(run.length - 2)}${run.slice(-2)}`);
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}
/**
 * Q-SEC2 (board #3): the facts "Allow once" actually approves: money, where it goes / who gets it, what is typed or sent, files, the connector call,
 * which account (and a mismatch), and a trial's held effects. They come FIRST in this order. They, and every other value that is not plumbing (below), are never
 * dropped or shortened to 40 characters; the plumbing follows up to the cap. Masking for the cleartext path still applies.
 */
const MATERIAL_KEYS = ['hiddenWarning', 'amount', 'merchant', 'orderTotal', 'recipient', 'hiddenRecipient', 'recipientCount', 'destination', 'formDestination', 'text', 'keys', 'message', 'messageEnd', 'messageHidden', 'messageSecret', 'messageUnread', 'form', 'files', 'fileCount',
  'object', 'objectState', 'objectCount', 'items', 'itemCount', 'itemMore', 'connector', 'toolChanged', 'args', 'agentTask', 'extras',
  'account', 'signedInAs', 'askedFor', 'held_count', 'held_0', 'held_1', 'held_2', 'held_3', 'held_4', 'held_5', 'card', 'count'];
const MATERIAL = new Set(MATERIAL_KEYS);
/**
 * THE rule of both surfaces (the same list in apps/agent-panel/phone/templates.ts and agent-core mcp/integrations/channels/messages.ts): a value is a fact of the step unless it is named here as plumbing. A phone
 * copy that drops, cuts or masks any fact offers no Allow, so a value the runtime adds later counts as a fact until someone decides otherwise.
 */
const PLUMBING_KEYS = ['tool', 'kind', 'role', 'schemaHash', 'argShape', 'digest', 'argValues', 'argList', 'argMore', 'itemsAll', 'connectorCatalogId', 'connectorFamily', 'toolRead', 'shortened', 'messageLength', 'fieldCount', 'step', 'total', 'worker'];
const PLUMBING = new Set(PLUMBING_KEYS);
function isPlumbing(key, values) {
  if (PLUMBING.has(key)) return true;
  if (key !== 'url') return false;
  // the copy of the destination, or the address of the page the step is on (what it sends to is `destination`)
  const {url, page, destination} = values;
  return url === destination || (typeof url === 'string' && typeof page === 'string' && page !== '' && (url === page || url.startsWith(`${page}/`)));
}
const MAX_OTHER_VALUES = 12;
const MAX_MATERIAL_TEXT = 400;
const MAX_GROUP_ITEMS = 50;
const MAX_GROUP_LABEL = 160;
function maskUrl(text) {
  try { const url = new URL(text); return `${url.origin}${url.pathname.length > 80 ? `${url.pathname.slice(0, 77)}...` : url.pathname}${url.search || url.hash ? '?...' : ''}`; } catch { return null; }
}
/** A material value: emails keep 3 letters and their domain, URLs lose their query, long digit runs are masked; the text itself is not shortened. */
function maskMaterial(value) {
  const text = String(value).slice(0, MAX_MATERIAL_TEXT);
  if (/^https?:\/\/\S+$/i.test(text)) { const u = maskUrl(text); if (u) return u; }
  return text
    .replace(/https?:\/\/[^\s,;]+/gi, m => maskUrl(m) || m)
    .replace(/([^\s@,;<>()"']+)@([^\s@,;<>()"']+\.[^\s@,;<>()"']+)/g, (_m, local, domain) => `${local.slice(0, local.length <= 3 ? 1 : 3)}...@${domain}`)
    .replace(/\d{9,}/g, run => `${'•'.repeat(run.length - 2)}${run.slice(-2)}`);
}
/** A fill of several fields ([field, value] pairs from the runtime) as lines. Each value is quoted and escaped, so a value can never pass for another field's line. */
function fieldLines(raw) {
  try { return JSON.parse(raw).map(([field, value]) => `${String(field)}: ${JSON.stringify(String(value))}`).join('\n'); } catch { return String(raw); }
}
/** The card's values under the names the phone page knows: every connected-app argument as `args`, every field of a fill as `text`, the whole message as `message` and every form field as `form`. */
function phoneNames(values) {
  const src = values && typeof values === 'object' ? {...values} : {};
  if (typeof src.argAll === 'string') { src.args = src.argAll; delete src.argAll; }
  if (typeof src.fieldList === 'string') { src.text = fieldLines(src.fieldList); delete src.fieldList; }
  if (typeof src.messageAll === 'string') { src.message = src.messageAll; delete src.messageAll; delete src.messageEnd; delete src.messageHidden; }
  if (typeof src.formAll === 'string') { src.form = src.formAll; delete src.formAll; }
  delete src.shortened; // read from the request itself (cutOnPhone); it is no fact of the step
  delete src.itemsAll; // the computer card's long form of `items`: what it holds is in the arguments
  return src;
}
/** B8: true when masking takes something out of a material value (or it is longer than the card carries), so the phone's copy is not the value: a query, a fragment, credentials, a long path, an address, a long digit run. */
function maskedAway(value) {
  const text = String(value);
  if (text.length > MAX_MATERIAL_TEXT) return true;
  let dropped = false;
  const note = match => {
    try { const url = new URL(match); if (url.search || url.hash || url.username || url.password || url.pathname.length > 80) dropped = true; } catch { /* not a URL: it stays as it is */ }
    return maskUrl(match) || match;
  };
  if (/^https?:\/\/\S+$/i.test(text) && maskUrl(text)) { note(text); return dropped; }
  const after = text.replace(/https?:\/\/[^\s,;]+/gi, note);
  return dropped || /[^\s@,;<>()"']+@[^\s@,;<>()"']+\.[^\s@,;<>()"']+/.test(after) || /\d{9,}/.test(after);
}
/** True when the phone cannot show something "Allow once" approves in full (cut, hidden, masked, or said by the runtime to be short): then only the computer may Allow it. */
function cutOnPhone(values) {
  const noted = values && typeof values.shortened === 'string' ? values.shortened.split(',') : [];
  if (noted.some(key => key !== '' && !PLUMBING.has(key === 'fieldList' ? 'text' : key))) return true;
  const src = phoneNames(values);
  if (Number(src.messageHidden) > 0 || src.messageSecret === true || src.messageUnread === true) return true;
  if (Number(src.itemMore) > 0 || src.objectState === 'unreadable') return true;
  if (typeof src.object === 'string' && Number(src.objectCount) > src.object.split('\n').filter(Boolean).length) return true;
  if (Number(src.held_count) > Object.keys(src).filter(key => /^held_\d+$/.test(key)).length) return true;
  return Object.keys(src).some(key => {
    if (isPlumbing(key, src)) return false;
    const value = src[key];
    if (value === undefined || value === null || typeof value === 'number' || typeof value === 'boolean') return false;
    if (typeof value !== 'string') return true; // not a thing the card can show
    if (value === '') return false;
    return SENSITIVE_KEY.test(key) || value.includes('••') || maskedAway(value);
  });
}
/** The same for a grouped yes: every item it covers must be on the card, as it is. */
function groupCut(request) {
  const items = request && request.group && Array.isArray(request.group.items) ? request.group.items : [];
  return items.length > MAX_GROUP_ITEMS || items.some(item => { const label = String(item && item.label || ''); return label.length > MAX_GROUP_LABEL || maskedAway(label); });
}
/** Approval `values` as the phone sees them: material facts first and whole; sensitive keys fully hidden, emails and long digit runs masked, other text capped. */
function maskValues(values) {
  const src = phoneNames(values);
  const keys = Object.keys(src);
  const ordered = [...MATERIAL_KEYS.filter(k => Object.prototype.hasOwnProperty.call(src, k)), ...keys.filter(k => !MATERIAL.has(k))];
  const out = {};
  let others = 0;
  for (const key of ordered) {
    const value = src[key];
    const material = !isPlumbing(key, src); // every fact is sent, and long enough to be read
    if (!material && ++others > MAX_OTHER_VALUES) continue;
    if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string') out[key] = SENSITIVE_KEY.test(key) ? '••••' : material ? maskMaterial(value) : maskString(value);
  }
  return out;
}
/** A grouped approval (several items answered with one yes): every item's label, masked, so the phone shows what the one yes covers. */
function groupItems(request) {
  const items = request && request.group && Array.isArray(request.group.items) ? request.group.items : [];
  return items.slice(0, MAX_GROUP_ITEMS).map(item => maskMaterial(String(item && item.label || '')).slice(0, MAX_GROUP_LABEL)).filter(Boolean);
}
/**
 * R101 S1: an approval that only the computer (or a phone paired over the encrypted relay) may Allow. True for every class outside LAN_LOW_RISK_CLASSES, for a question
 * the engine marked high-impact or a floor, a quarantine trial that releases held requests, a grouped yes, a repeat of an earlier effect and a request that is not in
 * the person's request. Pure function of the request, so the same answer is given to every device.
 */
function needsComputer(request) {
  const r = request && typeof request === 'object' ? request : {};
  if (!LAN_LOW_RISK_CLASSES.has(String(r.actionClass || 'unknown'))) return true;
  if (Array.isArray(r.ruleIds) && r.ruleIds.some(id => /^(floor|highimpact)\./.test(String(id)))) return true;
  return Boolean(r.trial || r.group || r.repeatOf || r.notInRequest);
}
/** What a phone gets for one approval. No box, no frame sequence, no rule ids, no "Agent says", no case id. `picture` says only whether the card may fetch its screenshot (POST /api/approval-image). */
function summarize(request) {
  const profile = request.profile || {};
  const cut = cutOnPhone(request.values) || groupCut(request);
  return {
    id: String(request.id),
    runId: String(request.runId),
    digest: String(request.digest || ''),
    actionClass: String(request.actionClass || 'unknown'),
    tpl: String(request.tpl || ''),
    whyTpl: String(request.whyTpl || ''),
    values: maskValues(request.values),
    ...(groupItems(request).length ? {groupItems: groupItems(request)} : {}),
    origin: String(request.origin || ''),
    profile: {label: String(profile.label || profile.name || ''), name: String(profile.name || ''), color: profile.color ? String(profile.color) : undefined, emailMasked: profile.emailMasked ? String(profile.emailMasked) : undefined},
    notInRequest: Boolean(request.notInRequest),
    picture: pictureState(request),
    ...(cut || needsComputer(request) ? {needsComputer: true} : {}),
    ...(cut ? {onComputerOnly: true} : {}), // the page says so on every phone, the relay-paired one included
    // a step the phone cannot show whole is not offered an Allow on ANY phone (the relay-paired one included): the person reads all of it on the computer
    choices: PHONE_CHOICES.filter(choice => (!Array.isArray(request.choices) || request.choices.includes(choice)) && !(cut && choice === 'allow_once')),
    expiresAt: Number.isFinite(request.expiresAt) ? request.expiresAt : undefined,
  };
}

function memoryDevices() {
  const map = new Map();
  return {list: () => [...map.values()], put: device => { map.set(device.deviceId, {...device}); }, revoke: (id, at) => { const d = map.get(id); if (d) d.revokedAt = at; }};
}

/** Paired devices in the agent store (table paired_devices); the 32-byte key is only ever stored through the SecretBox (DPAPI) and dropped on revoke. */
function storeDevices(store, secretBox) {
  const repo = store.repo('paired_devices');
  const toDevice = row => {
    if (!row || typeof row.deviceId !== 'string') return null;
    const base = {deviceId: row.deviceId, name: row.name || 'Phone', pairedAt: row.pairedAt, lastSeenAt: row.lastSeenAt, revokedAt: row.revokedAt || null, pairedVia: row.pairedVia === 'relay' ? 'relay' : 'lan'}; // R101 S1: a device saved before this field existed paired on the LAN
    if (row.revokedAt) return {...base, key: null};
    // pushToken (builder P2): the capability that lets this PC wake the phone through Acira Cloud's phone-push function; sealed like the key, gone on revoke
    let pushToken = null;
    if (row.pushCipher) { try { pushToken = secretBox.decrypt(row.pushCipher); } catch { pushToken = null; } }
    try { return {...base, pushToken, key: secretBox.decrypt(row.keyCipher), _cipher: row.keyCipher}; } catch { return null; } // a session-only key that did not survive a restart: the phone pairs again
  };
  return {
    list: () => repo.list().map(toDevice).filter(Boolean),
    put: device => {
      const cipher = device._cipher || secretBox.encrypt(device.key);
      repo.put({id: device.deviceId, deviceId: device.deviceId, name: device.name, keyCipher: cipher, pushCipher: device.pushToken ? secretBox.encrypt(device.pushToken) : '', pairedAt: device.pairedAt, lastSeenAt: device.lastSeenAt, revokedAt: device.revokedAt || null, pairedVia: device.pairedVia === 'relay' ? 'relay' : 'lan'});
      device._cipher = cipher;
    },
    revoke: (id, at) => { const row = repo.get(id); if (row) repo.put({...row, keyCipher: '', pushCipher: '', revokedAt: at}); },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
/**
 * Options: approvals {answer(a)->bool|Promise<bool>, pending?()}, stop {run(runId), all()} (both can be set later with setControls), devices {list,put,revoke}
 * or {store, secretBox} (agent-main.cjs passes its context: store, secretBox, paths), pageDir (built phone page; default <paths.agentDir>/phone).
 */
function createPhoneServer(options = {}) {
  const {now = Date.now, randomBytes = crypto.randomBytes, listInterfaces = os.networkInterfaces, allowIp = isPrivateLan, onAudit = () => {}, onChange = () => {}, timers = {setInterval, clearInterval}, port = DEFAULT_PORT} = options;
  const controls = {approvals: options.approvals || {}, stop: options.stop || {}, approvalImage: typeof options.approvalImage === 'function' ? options.approvalImage : null}; // approvalImage(request, {maxWidth?, quality?}) -> {bytes, mime} | undefined: approval-image.cjs, the same recorded frame + red box the desktop card and the remote channels show
  const live = holder => new Proxy({}, {get: (_t, key) => { const value = controls[holder][key]; return typeof value === 'function' ? value.bind(controls[holder]) : value; }});
  const approvals = live('approvals'), stop = live('stop');
  const devices = options.devices || (options.store && options.secretBox ? storeDevices(options.store, options.secretBox) : memoryDevices());
  let pageDir = options.pageDir || null;
  if (!pageDir && options.paths && options.paths.agentDir && fs.existsSync(path.join(options.paths.agentDir, 'phone', 'index.html'))) pageDir = path.join(options.paths.agentDir, 'phone');
  let server = null, bound = null; // bound: {ip, port}
  let pairing = null;               // {deviceId, key(Buffer), expiresAt}
  const pending = new Map();        // approval id -> {request, summary, claiming}
  const runs = new Map();           // runId -> state (active runs, from run.state events)
  const nonces = new Map();         // `${deviceId}:${nonce}` -> expiry
  const failures = new Map();       // ip -> [timestamps]
  const streams = new Map();        // deviceId -> Set(res)
  const listeners = new Set();      // transport adapters besides the LAN listener (the internet relay): fn(event, data, deviceId?)
  let heartbeat = null;
  let relay = null;                 // phone-relay.cjs (null when this build or config has none)
  let pusher = null;                // phone-push.cjs (null when this build has none): Web Push wake-ups for phones that registered
  const audit = event => { try { onAudit({...event, at: now()}); } catch { /* an audit failure must not break approvals */ } };
  const notify = (event, data, deviceId) => { for (const fn of [...listeners]) { try { fn(event, data, deviceId); } catch { /* one adapter must not stop the others */ } } };

  const device = id => devices.list().find(d => d.deviceId === id && !d.revokedAt) || null;
  const publicDevice = d => ({deviceId: d.deviceId, name: d.name, pairedAt: d.pairedAt, lastSeenAt: d.lastSeenAt || null, revokedAt: d.revokedAt || null, pairedVia: d.pairedVia === 'relay' ? 'relay' : 'lan'});
  /** R101 S1: may this device, on this transport, Allow a question that needsComputer? Only one paired through the https relay page AND calling over the relay. */
  const canApproveLocked = (dev, transport) => transport === 'relay' && Boolean(dev) && dev.pairedVia === 'relay';
  /** The sentence the phone shows, in the person's language when the shell has a catalog (agent.phone.onComputer), else English. */
  const sayOnComputer = () => {
    try { const said = typeof options.say === 'function' ? options.say('agent.phone.onComputer') : require('../tm.cjs').tm('agent.phone.onComputer'); if (typeof said === 'string' && said && said !== 'agent.phone.onComputer') return said; } catch { /* no catalog here: English */ }
    return ON_COMPUTER_EN;
  };

  // --- candidates / status -----------------------------------------------------------------------------------------------------
  function listCandidates() {
    const found = [];
    for (const [name, list] of Object.entries(listInterfaces() || {})) for (const item of list || []) if (item && item.family === 'IPv4' && !item.internal && isPrivateLan(item.address)) found.push({ip: item.address, name});
    return found;
  }
  const baseUrl = () => bound ? `http://${bound.ip}:${bound.port}` : null;
  const OFF_RELAY = {available: false, reason: 'not_configured', enabled: false, state: 'off', connected: false, error: null, pageUrl: null, channels: 0};
  /**
   * The QR code: one pairing secret, one URL. A page served by this PC (LAN) gets `l=1` (its own origin is the LAN address); a page hosted
   * in the cloud (relay only) has no LAN. Both carry the relay hint `r` (public cloud URL + anon key) when the relay is on, so a phone that
   * paired on the Wi-Fi keeps working after it leaves.
   */
  function pairingOut() {
    if (!pairing) return null;
    const hint = relay ? relay.hint() : null;
    const base = `k=${b64url(pairing.key)}&d=${pairing.deviceId}${hint ? `&r=${hint}` : ''}`;
    const lanUrl = server && bound ? `${baseUrl()}/p/#${base}&l=1` : null;
    const hosted = relay ? relay.pageUrl() : null;
    const relayUrl = hosted ? `${hosted}#${base}` : null;
    // What the QR code of this secret has shown. Once it has shown the same-Wi-Fi address the secret may have been read in the clear, so it stays 'lan' for good.
    const shown = relayUrl || lanUrl;
    if (shown && pairing.shown !== 'lan') pairing.shown = shown === relayUrl ? 'relay' : 'lan';
    // R101 S1: the https relay page first: a phone paired there keeps full approval; the cleartext LAN page only Stops, Denies and Allows low-risk questions.
    return {deviceId: pairing.deviceId, expiresAt: pairing.expiresAt, url: relayUrl || lanUrl, lanUrl, relayUrl};
  }
  function status() {
    if (pairing && pairing.expiresAt <= now()) pairing = null;
    return {
      enabled: Boolean(server && bound), ip: bound ? bound.ip : null, port: bound ? bound.port : port, candidates: listCandidates(),
      devices: devices.list().filter(d => !d.revokedAt).map(publicDevice),
      pairing: pairingOut(),
      relay: relay ? relay.status() : OFF_RELAY,
    };
  }

  // --- helpers -------------------------------------------------------------------------------------------------------------------
  function json(res, code, body) {
    const text = JSON.stringify(body);
    res.writeHead(code, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(text)});
    res.end(text);
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', chunk => { size += chunk.length; if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), {status: 413})); req.destroy(); return; } chunks.push(chunk); });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }
  function noteFailure(ip) {
    const t = now();
    const list = (failures.get(ip) || []).filter(x => t - x < FAIL_WINDOW_MS);
    list.push(t);
    failures.set(ip, list);
    if (failures.size > 500) for (const [key, value] of failures) if (!value.some(x => t - x < FAIL_WINDOW_MS)) failures.delete(key);
  }
  const blocked = ip => (failures.get(ip) || []).filter(x => now() - x < FAIL_WINDOW_MS).length >= FAIL_LIMIT;
  function pruneNonces() {
    const t = now();
    for (const [key, expiry] of nonces) if (expiry <= t) nonces.delete(key);
    if (nonces.size > MAX_NONCES) for (const key of [...nonces.keys()].slice(0, nonces.size - MAX_NONCES)) nonces.delete(key);
  }

  /** The request's HMAC against the device key (or the pending pairing key). Returns {device?, pair?} or {code, status}. */
  function authenticate(req, pathname, body, {allowPairing = false} = {}) {
    const id = String(req.headers['x-acira-device'] || ''), ts = String(req.headers['x-acira-ts'] || ''), nonce = String(req.headers['x-acira-nonce'] || ''), mac = String(req.headers['x-acira-mac'] || '');
    if (!DEVICE_RE.test(id) || !/^\d{10,16}$/.test(ts) || !NONCE_RE.test(nonce) || !/^[0-9a-f]{64}$/.test(mac)) return {status: 401, code: 'unauthorized'};
    let key = null, isPairing = false;
    const known = device(id);
    if (known) key = Buffer.from(known.key, 'base64url');
    else if (allowPairing && pairing && pairing.deviceId === id && pairing.expiresAt > now()) { key = pairing.key; isPairing = true; }
    if (!key) return {status: 401, code: 'unauthorized'};
    if (!safeEqualHex(mac, hmacHex(key, signingString(req.method, pathname, ts, nonce, body)))) return {status: 401, code: 'unauthorized'};
    // Authenticated from here on: telling the holder of the key what is wrong is safe.
    if (Math.abs(now() - Number(ts)) > TS_WINDOW_MS) return {status: 401, code: 'clock', serverTime: now()};
    pruneNonces();
    const nonceKey = `${id}:${nonce}`;
    if (nonces.has(nonceKey)) return {status: 401, code: 'replay'};
    nonces.set(nonceKey, now() + NONCE_TTL_MS);
    return isPairing ? {pair: true, deviceId: id} : {device: known};
  }

  // --- SSE -------------------------------------------------------------------------------------------------------------------------
  function send(res, event, data) { try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* the stream is closing */ } }
  function broadcast(event, data) { for (const set of streams.values()) for (const res of set) send(res, event, data); notify(event, data); }
  const runList = () => [...runs.entries()].map(([runId, state]) => ({runId, state}));
  /** `full` / `onComputer` (R101 S1): whether THIS device on THIS transport may Allow the locked kinds of question, and the sentence to show when not. Broadcasts carry neither. */
  function snapshot(dev, transport) { return {serverTime: now(), pending: [...pending.values()].filter(e => !e.summary.expiresAt || e.summary.expiresAt > now()).map(e => e.summary), runs: runList(), ...(dev ? {full: canApproveLocked(dev, transport), onComputer: sayOnComputer()} : {})}; }
  function openStream(req, res, dev, transport = 'lan') {
    const mine = streams.get(dev.deviceId) || new Set();
    let total = 0;
    for (const set of streams.values()) total += set.size;
    if (total >= MAX_STREAMS) return json(res, 429, {error: 'busy'});
    if (mine.size >= MAX_STREAMS_PER_DEVICE) { const oldest = mine.values().next().value; try { oldest.end(); } catch { /* ignore */ } mine.delete(oldest); }
    res.writeHead(200, {'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff'});
    mine.add(res); streams.set(dev.deviceId, mine);
    send(res, 'hello', snapshot(dev, transport));
    const cleanup = () => { mine.delete(res); if (!mine.size) streams.delete(dev.deviceId); };
    req.on('close', cleanup); res.on('close', cleanup);
  }
  /** Ends a device's LAN streams. `revoked` tells the page it was removed (revoke); turning the LAN listener off just ends them, and the page moves to the relay. */
  function closeStreams(deviceId, revoked = true) {
    const set = streams.get(deviceId);
    if (!set) return;
    for (const res of set) { if (revoked) send(res, 'revoked', {}); try { res.end(); } catch { /* ignore */ } }
    streams.delete(deviceId);
  }

  // --- run events from the agent's event bus -----------------------------------------------------------------------------
  /** Feed every RunEvent here (browser-host / agent-main). Only approvals and run state matter to the phone. */
  function onRunEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'approval.requested' && event.approval && ID_RE.test(String(event.approval.id))) {
      const request = event.approval;
      const entry = {request, summary: summarize(request), claiming: false};
      pending.set(String(request.id), entry);
      broadcast('approval', entry.summary);
      if (pusher) pusher.onApproval();
    } else if (event.type === 'approval.resolved') {
      if (pending.delete(String(event.id))) broadcast('resolved', {id: String(event.id), choice: String(event.choice), via: String(event.via)});
    } else if (event.type === 'run.state') {
      const finished = ['idle', 'stopping', 'stopped', 'done', 'error', 'interrupted'].includes(String(event.state));
      if (finished) { runs.delete(String(event.runId)); for (const [id, e] of pending) if (e.request.runId === event.runId) { pending.delete(id); broadcast('resolved', {id, choice: 'expired', via: 'stop'}); } }
      else runs.set(String(event.runId), String(event.state));
      if (pusher) pusher.onRunState(event.runId, event.state);
      broadcast('runs', {runs: runList()});
    }
  }
  function syncPending() {
    if (typeof approvals.pending !== 'function') return;
    try { for (const request of approvals.pending() || []) if (request && !pending.has(String(request.id))) pending.set(String(request.id), {request, summary: summarize(request), claiming: false}); } catch { /* optional port */ }
  }

  // --- routes ----------------------------------------------------------------------------------------------------------------------
  function serveStatic(pathname, res) {
    const rel = pathname === '/p/' ? 'index.html' : pathname.slice('/p/'.length);
    if (!pageDir || !/^[A-Za-z0-9_.-][A-Za-z0-9_./-]*$/.test(rel) || rel.includes('..')) { res.writeHead(404, {'content-type': 'text/plain'}); res.end('Not found'); return; }
    const root = path.resolve(pageDir), file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep)) { res.writeHead(404); res.end(); return; }
    const type = MIME[path.extname(file).toLowerCase()];
    let data;
    try { data = fs.readFileSync(file); } catch { res.writeHead(rel === 'index.html' ? 503 : 404, {'content-type': 'text/plain'}); res.end(rel === 'index.html' ? 'The phone page is not built yet.' : 'Not found'); return; }
    if (!type) { res.writeHead(404); res.end(); return; }
    const sockets = relay ? relay.cspSources() : []; // the relay's websocket origin, only while "From anywhere" is on
    res.writeHead(200, {'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
      'content-security-policy': `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'${sockets.length ? ` ${sockets.join(' ')}` : ''}; img-src 'self' data:; font-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`});
    res.end(data);
  }

  async function handle(req, res) {
    const ip = req.socket.remoteAddress || '';
    try {
      const url = new URL(req.url, 'http://placeholder');
      const pathname = url.pathname;
      // Only the bound address is a valid Host (DNS rebinding) and only the page's own origin may call the API (foreign Origin refused).
      const host = String(req.headers.host || '');
      if (!bound || host !== `${bound.ip}:${bound.port}`) return json(res, 421, {error: 'bad_host'});
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== baseUrl()) return json(res, 403, {error: 'bad_origin'});
      if (blocked(ip)) return json(res, 429, {error: 'slow_down'});

      // /p -> /p/ so the build's relative asset URLs resolve under /p/ (browsers keep the #fragment across the redirect).
      if (req.method === 'GET' && pathname === '/p') { res.writeHead(308, {location: '/p/', 'cache-control': 'no-store'}); return res.end(); }
      if (req.method === 'GET' && pathname.startsWith('/p/')) return serveStatic(pathname, res);
      if (req.method === 'GET' && pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
      if (!pathname.startsWith('/api/')) return json(res, 404, {error: 'not_found'});

      const body = req.method === 'POST' ? await readBody(req) : '';
      const out = await callApi({method: req.method, pathname, headers: req.headers, body, client: ip, transport: 'lan'});
      if (out.stream) return openStream(req, res, out.device, 'lan');
      return json(res, out.status, out.body);
    } catch (error) {
      if (error && error.status === 413) return json(res, 413, {error: 'too_large'});
      try { json(res, 500, {error: 'server_error'}); } catch { /* the socket is gone */ }
    }
  }

  /**
   * The whole signed API, independent of the transport (LAN http above, internet relay in phone-relay.cjs):
   * authenticate (HMAC, timestamp, nonce), then route. Returns {status, body} or, for GET /api/events, {status:200, body:snapshot, stream:true, device}.
   * `client` keys the failure rate limit (the remote IP on LAN, 'relay' on the relay).
   */
  async function callApi({method, pathname, headers, body, client, transport = 'lan'}) { // R101 S1: a caller that does not say which pipe it is gets the cleartext rules
    if (blocked(client)) return reply(429, {error: 'slow_down'});
    const auth = authenticate({method, headers}, pathname, body, {allowPairing: pathname === '/api/pair'});
    if (!auth.device && !auth.pair) { noteFailure(client); return reply(auth.status, {error: auth.code, ...(auth.serverTime ? {serverTime: auth.serverTime} : {})}); }
    let data = {};
    if (body) { try { data = JSON.parse(body); } catch { return reply(400, {error: 'bad_json'}); } }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return reply(400, {error: 'bad_json'});
    if (auth.pair) {
      if (method !== 'POST' || pathname !== '/api/pair') return reply(401, {error: 'unauthorized'});
      return pairDevice(auth.deviceId, data, transport);
    }
    const dev = auth.device;
    if (!dev.lastSeenAt || now() - dev.lastSeenAt > 60000) { dev.lastSeenAt = now(); try { devices.put(dev); } catch { /* last-seen is best effort */ } }
    if (method === 'POST' && pathname === '/api/pair') return reply(200, {ok: true, deviceId: dev.deviceId, serverTime: now(), alreadyPaired: true});
    if (method === 'GET' && pathname === '/api/events') { syncPending(); return {status: 200, body: snapshot(dev, transport), stream: true, device: dev}; }
    if (method === 'POST' && pathname === '/api/answer') return answer(dev, data, transport);
    if (method === 'POST' && pathname === '/api/stop') return stopRun(dev, data);
    if (method === 'POST' && pathname === '/api/approval-image') return approvalPicture(dev, data);
    if (method === 'POST' && pathname === '/api/push') return setPushToken(dev, data);
    return reply(404, {error: 'not_found'});
  }
  const reply = (status, body) => ({status, body});

  function pairDevice(deviceId, data, transport = 'lan') {
    const rawName = typeof data.name === 'string' ? data.name : '';
    const name = rawName.replace(/[^\p{L}\p{N} ._'-]/gu, '').trim().slice(0, 40) || 'Phone';
    // Full ('relay') trust needs both: the QR code showed the https page, and the pairing came over the relay. The pipe alone proves nothing: a page opened on the same Wi-Fi can use the relay too.
    const record = {deviceId, name, key: b64url(pairing.key), pairedAt: now(), lastSeenAt: now(), pairedVia: transport === 'relay' && pairing.shown === 'relay' ? 'relay' : 'lan'};
    devices.put(record);
    pairing = null;
    audit({type: 'phone.paired', deviceId, via: record.pairedVia});
    try { onChange(status()); } catch { /* ignore */ }
    if (relay) relay.sync();
    return reply(200, {ok: true, deviceId, serverTime: now()});
  }

  async function answer(dev, data, transport = 'lan') {
    const id = typeof data.id === 'string' ? data.id : '', choice = typeof data.choice === 'string' ? data.choice : '';
    if (!ID_RE.test(id) || !ANSWER_CHOICES.has(choice)) return reply(400, {error: 'bad_answer'}); // 'always_site', 'edit', rule changes ... never
    syncPending();
    const entry = pending.get(id);
    if (!entry || entry.claiming) return reply(409, {error: 'already_resolved'});
    if (typeof data.digest === 'string' && entry.summary.digest && data.digest !== entry.summary.digest) return reply(409, {error: 'stale'});
    if (entry.summary.expiresAt && entry.summary.expiresAt <= now()) { pending.delete(id); return reply(409, {error: 'expired'}); }
    if (choice === 'stop_all') { audit({type: 'phone.stop_all', deviceId: dev.deviceId}); try { await stop.all?.(); } catch { return reply(500, {error: 'server_error'}); } return reply(200, {ok: true}); }
    if (choice === 'stop_run') { audit({type: 'phone.stop_run', deviceId: dev.deviceId, runId: entry.summary.runId}); try { await stop.run?.(entry.summary.runId); } catch { return reply(500, {error: 'server_error'}); } return reply(200, {ok: true}); }
    // an Allow the question itself offers (whether or not the phone's copy of it can: summary.choices drops it when that copy is not whole)
    const asksAllow = choice === 'allow_once' && (!Array.isArray(entry.request.choices) || entry.request.choices.includes(choice));
    // R101 S1: the locked kinds of question are Allowed on the computer (or by a phone paired over the encrypted relay), never over the cleartext LAN. A Deny is always fine.
    // Decided before the card's choices: a locked step whose copy is also not whole keeps this refusal (the PC's sentence, 403) and its audit line.
    if (asksAllow && needsComputer(entry.request) && !canApproveLocked(dev, transport)) {
      audit({type: 'phone.refused_locked', deviceId: dev.deviceId, approvalId: id, actionClass: entry.summary.actionClass, transport});
      return reply(403, {error: 'approve_on_computer', text: sayOnComputer()});
    }
    if (!entry.summary.choices.includes(choice)) {
      // no phone may Allow what it does not hold whole: the page shows no button for it, so an Allow that arrives anyway is written down
      if (asksAllow && entry.summary.onComputerOnly) audit({type: 'phone.refused_not_whole', deviceId: dev.deviceId, approvalId: id, actionClass: entry.summary.actionClass, transport});
      return reply(400, {error: 'not_allowed'});
    }
    if (typeof approvals.answer !== 'function') return reply(503, {error: 'not_ready'});
    entry.claiming = true; // first answer wins: a second phone (or the panel) gets 409
    let accepted = false;
    // R's answerApproval returns {ok, status?} and throws APPROVAL_STALE when someone else answered first; a plain boolean also works.
    try { const out = await approvals.answer({id, choice, via: 'phone', deviceId: dev.deviceId}); accepted = out === true || Boolean(out && out.ok === true); } catch { accepted = false; }
    if (!accepted) { pending.delete(id); return reply(409, {error: 'already_resolved'}); }
    pending.delete(id);
    audit({type: 'phone.answer', deviceId: dev.deviceId, approvalId: id, choice});
    broadcast('resolved', {id, choice, via: 'phone'});
    return reply(200, {ok: true});
  }

  /** The approval's highlighted screenshot at the size a phone (and the relay) can carry; null = none. Bounded in time; never throws. */
  async function renderPicture(request) {
    const render = controls.approvalImage;
    if (typeof render !== 'function') return null;
    const timed = promise => Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(undefined), 4000).unref?.())]);
    try {
      let out = await timed(Promise.resolve(render(request)).catch(() => undefined));
      if (out && out.bytes && out.bytes.length > PICTURE_MAX_BYTES) out = await timed(Promise.resolve(render(request, {maxWidth: 480, quality: 45})).catch(() => undefined));
      return out && out.bytes && out.bytes.length && out.bytes.length <= PICTURE_MAX_BYTES ? Buffer.from(out.bytes) : null;
    } catch { return null; }
  }

  /**
   * W-GAPS-C2 (7.3): POST /api/approval-image {id, digest} -> {id, digest, mime, v, nonce, ct, mac}. The picture is derived ONLY from the pending approval of that id (never a client-chosen frame), only
   * while that approval is pending and the digest is the card's own, rendered by approval-image.cjs from the recorded frame (a frame the browser sealed as protected, or withheld, never opens there), and
   * sealed with this device's pairing secret (phone-picture.cjs) so neither the relay nor the network can read it and it opens on no other card. 404 = no picture; the card works without it.
   */
  async function approvalPicture(dev, data) {
    const id = typeof data.id === 'string' ? data.id : '';
    if (!ID_RE.test(id) || typeof data.digest !== 'string') return reply(400, {error: 'bad_picture'});
    syncPending();
    const entry = pending.get(id);
    if (!entry) return reply(409, {error: 'already_resolved'});
    if (data.digest !== entry.summary.digest) return reply(409, {error: 'stale'});
    if (entry.summary.expiresAt && entry.summary.expiresAt <= now()) return reply(409, {error: 'expired'});
    if (entry.summary.picture !== 'available' || typeof controls.approvalImage !== 'function') return reply(404, {error: 'no_picture'});
    if (!entry.image) entry.image = renderPicture(entry.request);
    const jpeg = await entry.image;
    if (!jpeg) return reply(404, {error: 'no_picture'});
    if (pending.get(id) !== entry) return reply(409, {error: 'already_resolved'}); // answered, expired or stopped while the picture was being drawn
    let sealed;
    try { sealed = sealPicture({key: Buffer.from(dev.key, 'base64url'), id, digest: entry.summary.digest, jpeg}); } catch { return reply(500, {error: 'server_error'}); }
    audit({type: 'phone.picture', deviceId: dev.deviceId, approvalId: id});
    return reply(200, {id, digest: entry.summary.digest, mime: 'image/jpeg', ...sealed});
  }

  /** The phone page registered (or removed) its notification token over the signed API. The token only lets Acira Cloud's phone-push function wake THIS phone; it carries no content. */
  function setPushToken(dev, data) {
    const token = data.token === null ? null : typeof data.token === 'string' && /^[A-Za-z0-9_-]{22,64}$/.test(data.token) ? data.token : undefined;
    if (token === undefined) return reply(400, {error: 'bad_token'});
    dev.pushToken = token;
    try { devices.put(dev); } catch { return reply(500, {error: 'server_error'}); }
    audit({type: token ? 'phone.push_on' : 'phone.push_off', deviceId: dev.deviceId});
    return reply(200, {ok: true, push: Boolean(token)});
  }

  async function stopRun(dev, data) {
    const scope = data.scope;
    // ENTERPRISE control 3a (ENT2): "Pause the agent": the same trust as Stop all (a paired, signed device; LAN or relay), and it can only STOP: the core refuses a resume that does not come from this computer (enterprise.resume is panel only)
    if (scope === 'pause') { audit({type: 'phone.pause', deviceId: dev.deviceId}); try { if (typeof stop.pause !== 'function') return reply(501, {error: 'not_supported'}); await stop.pause(); } catch { return reply(500, {error: 'server_error'}); } return reply(200, {ok: true}); }
    if (scope === 'all') { audit({type: 'phone.stop_all', deviceId: dev.deviceId}); try { await stop.all?.(); } catch { return reply(500, {error: 'server_error'}); } return reply(200, {ok: true}); }
    if (scope === 'run' && typeof data.runId === 'string' && ID_RE.test(data.runId) && (runs.has(data.runId) || [...pending.values()].some(e => e.request.runId === data.runId))) {
      audit({type: 'phone.stop_run', deviceId: dev.deviceId, runId: data.runId});
      try { await stop.run?.(data.runId); } catch { return reply(500, {error: 'server_error'}); }
      return reply(200, {ok: true});
    }
    return reply(400, {error: 'bad_stop'});
  }

  // --- lifecycle -------------------------------------------------------------------------------------------------------------------
  /** Starts listening on one private LAN address the person chose (default port 47822). */
  async function enable({ip} = {}) {
    if (server) await disable();
    if (typeof ip !== 'string' || !allowIp(ip)) throw new Error('Choose a private network address (for example 192.168.x.x).');
    if (!listCandidates().some(c => c.ip === ip) && allowIp === isPrivateLan) throw new Error('That address is not on this PC.');
    syncPending();
    // SEC-REAL-2: a port that is taken (a second Acira on this computer, a beta beside the stable one, another program) is not the end of phone approvals: the next free port of ten is used. The pairing
    // address carries the port that was bound, and the Host check compares against it.
    const attempts = port === 0 ? [0] : Array.from({length: 10}, (_, i) => port + i);
    let failure = null;
    for (const candidate of attempts) {
      const attempt = http.createServer((req, res) => { handle(req, res); });
      // requestTimeout only bounds receiving a request (slow-loris); the event stream's response can stay open as long as it likes.
      attempt.headersTimeout = 10000; attempt.requestTimeout = 15000; attempt.keepAliveTimeout = 5000; attempt.maxHeadersCount = 40; attempt.maxConnections = 64;
      try {
        await new Promise((resolve, reject) => { attempt.once('error', reject); attempt.listen({host: ip, port: candidate, exclusive: true}, () => { attempt.off('error', reject); resolve(); }); });
        server = attempt; failure = null;
        break;
      } catch (error) {
        failure = error;
        try { attempt.close(); } catch { /* never listened */ }
        if (!error || error.code !== 'EADDRINUSE') break;
      }
    }
    if (!server) {
      const inUse = failure && failure.code === 'EADDRINUSE';
      throw new Error(inUse ? 'Phone approvals could not start: every port from ' + port + ' to ' + (port + attempts.length - 1) + ' is already in use on this computer.' : 'Phone approvals could not start' + (failure && failure.code ? ' (' + failure.code + ').' : '.'));
    }
    bound = {ip, port: server.address().port};
    heartbeat = timers.setInterval(() => broadcast('ping', {t: now()}), HEARTBEAT_MS);
    heartbeat.unref && heartbeat.unref();
    audit({type: 'phone.enabled'});
    return status();
  }
  async function disable() {
    pairing = null;
    if (relay) relay.sync();
    if (heartbeat) { timers.clearInterval(heartbeat); heartbeat = null; }
    for (const id of [...streams.keys()]) closeStreams(id, false);
    const closing = server;
    server = null; bound = null;
    if (closing) await new Promise(resolve => { closing.close(() => resolve()); closing.closeAllConnections?.(); });
    audit({type: 'phone.disabled'});
    return status();
  }
  /** Turns the internet relay ("From anywhere") on or off. Refused with a plain reason when Acira Cloud is not configured. */
  async function enableRelay() {
    if (!relay) { const error = new Error('Acira Cloud is not set up on this PC.'); error.code = 'not_configured'; throw error; }
    syncPending();
    await relay.enable();
    audit({type: 'phone.relay_enabled'});
    return status();
  }
  async function disableRelay() {
    if (relay) await relay.disable();
    if (pairing && !(server && bound)) pairing = null;
    audit({type: 'phone.relay_disabled'});
    return status();
  }
  const relayOn = () => Boolean(relay && relay.status().enabled);
  /** A fresh 32-byte secret for a QR code; valid for 5 minutes and for one pairing. */
  function startPairing() {
    if (!(server && bound) && !relayOn()) throw new Error('Turn on phone approvals first.');
    pairing = {deviceId: b64url(randomBytes(12)), key: Buffer.from(randomBytes(32)), expiresAt: now() + PAIR_TTL_MS};
    if (relay) relay.sync();
    return status().pairing;
  }
  function cancelPairing() { pairing = null; if (relay) relay.sync(); }
  function revoke(deviceId) {
    if (!DEVICE_RE.test(String(deviceId))) return false;
    const known = devices.list().find(d => d.deviceId === deviceId);
    if (!known) return false;
    devices.revoke(deviceId, now());
    closeStreams(deviceId);
    if (relay) relay.sync(); // tells the phone on its relay channel ("revoked", signed) and leaves that channel
    for (const key of [...nonces.keys()]) if (key.startsWith(`${deviceId}:`)) nonces.delete(key);
    audit({type: 'phone.revoked', deviceId});
    try { onChange(status()); } catch { /* ignore */ }
    return true;
  }

  /** The composition hands over R's approvals service and the run controls once they exist. */
  function setControls(next = {}) {
    if (next.approvals) controls.approvals = next.approvals;
    if (next.stop) controls.stop = next.stop;
    if (typeof next.approvalImage === 'function') controls.approvalImage = next.approvalImage;
  }

  /**
   * Panel IPC (contracts IPC_INVOKE phone.status / phone.pair / phone.revoke), payloads defined here:
   *   phone.status {}                              -> status()
   *   phone.pair {action:'enable', ip} | {action:'disable'}            same Wi-Fi listener on / off
   *   phone.pair {action:'relay_enable'} | {action:'relay_disable'}    internet relay on / off (needs Acira Cloud)
   *   phone.pair {action:'qr'} (default)                               show a QR code (needs one of the two on)  -> status()
   *   phone.revoke {deviceId}                      -> {ok, status}
   */
  // SEC-REAL-2 (round 2): "Let a paired phone answer approvals" is the person's choice and survives a restart. The choice is remembered (this table only ever holds on/off and the address); the listener
  // is brought back by restore() when the agent starts, and only while at least one phone is paired. Agent OFF or quitting closes the listener without forgetting the choice.
  const settingsRepo = options.store && typeof options.store.repo === 'function' ? options.store.repo('settings') : null;
  function remember(on, ip) {
    try { if (settingsRepo) settingsRepo.put({id: 'phone.listener', enabled: on, ip: ip || null}); } catch { /* the choice holds for this run */ }
  }
  const VIRTUAL_ADAPTER = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|loopback|vpn|tap-|tailscale|zerotier|^(?:bridge|utun|awdl|llw|vmnet|vmenet|vnic|gif|stf|anpi|ap)\d*$|^(?:veth|virbr|br-|tun|tap)/i; // the last two groups: macOS and Linux adapter names (en0 is the Mac's Wi-Fi / Ethernet)
  const VIRTUAL_ADDRESS = /^(192.168.(56|99).|169.254.|172.(1[6-9]|2d|3[01]).d+.1$)/;
  const rankCandidate = c => (VIRTUAL_ADAPTER.test(c.name || '') || VIRTUAL_ADDRESS.test(c.ip) ? 2 : /wi-?fi|wlan|wireless|^en0$/i.test(c.name || '') ? 0 : 1);
  /** Bring the listener back after a restart: the address it had if this computer still has it, else the best private address (home Wi-Fi / Ethernet, never a virtual adapter). */
  async function restore() {
    if (server) return status();
    const row = settingsRepo ? settingsRepo.get('phone.listener') : null;
    if (!row || row.enabled !== true) return status();
    if (!devices.list().some(d => !d.revokedAt)) return status(); // nobody is paired: a listener would have no one to talk to
    const candidates = listCandidates();
    const pick = candidates.find(c => c.ip === row.ip) || [...candidates].sort((a, b) => rankCandidate(a) - rankCandidate(b))[0];
    if (!pick) return status(); // no private network right now: stays off, the choice is kept for the next start
    try { return await enable({ip: pick.ip}); } catch { audit({type: 'phone.restore_failed'}); return status(); }
  }
  async function invoke(name, payload = {}) {
    const request = payload && typeof payload === 'object' ? payload : {};
    if (name === 'phone.status') return status();
    if (name === 'phone.pair') {
      if (request.action === 'enable') { const out = await enable({ip: request.ip}); remember(true, out && out.ip); return out; }
      if (request.action === 'disable') { const out = await disable(); remember(false, null); return out; }
      if (request.action === 'relay_enable') return enableRelay();
      if (request.action === 'relay_disable') return disableRelay();
      startPairing();
      return status();
    }
    if (name === 'phone.revoke') return {ok: revoke(request.deviceId), status: status()};
    throw new Error('Unknown phone request.');
  }

  // --- phone push (phone-push.cjs): wakes a phone that registered for notifications, through the founder's own Acira Cloud project --------------
  if (options.push && typeof options.push === 'object') pusher = options.push; // a notifier of the caller's own (tests)
  else if (options.push !== false) {
    try {
      const cloud = options.cloud;
      pusher = require('./phone-push.cjs').createPushNotifier({
        getConfig: typeof cloud === 'function' ? cloud : () => cloud || null,
        devices: () => devices.list(),
        enabled: () => Boolean(relay && relay.status().enabled), // push is part of "From anywhere"
        now,
      });
    } catch { pusher = null; }
  }

  // --- the internet relay (phone-relay.cjs): same API, same core, another pipe -------------------------------------------------
  if (options.relay !== false) {
    try {
      const {createPhoneRelay, configFromEnv} = require('./phone-relay.cjs');
      const cloud = options.cloud;
      relay = createPhoneRelay({
        core: {
          callApi,
          subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
          deviceKeys: () => devices.list().filter(d => !d.revokedAt && d.key).map(d => ({deviceId: d.deviceId, key: Buffer.from(d.key, 'base64url')})),
          pairingKey: () => (pairing && pairing.expiresAt > now() ? {deviceId: pairing.deviceId, key: pairing.key} : null),
        },
        getConfig: typeof cloud === 'function' ? cloud : cloud ? () => cloud : () => configFromEnv(options.env || process.env),
        WebSocketImpl: options.WebSocketImpl === undefined ? globalThis.WebSocket : options.WebSocketImpl, // null/false: no relay (a build without WebSocket)
        now,
        timers: {setTimeout: options.timers && options.timers.setTimeout || setTimeout, clearTimeout: options.timers && options.timers.clearTimeout || clearTimeout, setInterval: timers.setInterval, clearInterval: timers.clearInterval},
        onChange: () => { try { onChange(status()); } catch { /* ignore */ } },
      });
    } catch { relay = null; }
  }

  async function dispose() { await disable(); if (relay) await relay.disable(); }

  /** waits.cjs (U2): every wait on the person is mirrored to opted-in phones with the text of the OS notification (phone-push.cjs). Returns the unsubscribe function. */
  function attachWaits(waits) { return pusher && typeof pusher.attachWaits === 'function' ? pusher.attachWaits(waits) : () => {}; }

  return {attachWaits, enable, disable, restore, enableRelay, disableRelay, startPairing, cancelPairing, revoke, status, listCandidates, onRunEvent, setControls, invoke, handle, callApi, dispose, get relay() { return relay; }, get port() { return bound ? bound.port : port; }, _pending: pending};
}

module.exports = {createPhoneServer, storeDevices, signingString, summarize, needsComputer, LAN_LOW_RISK_CLASSES, MATERIAL_KEYS, PLUMBING_KEYS, maskValues, isPrivateLan, DEFAULT_PORT, PAIR_TTL_MS, TS_WINDOW_MS};
