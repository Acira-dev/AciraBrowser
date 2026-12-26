'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Internet relay for the phone page (stream V): approve or Stop from anywhere, not only on the same Wi-Fi. A second transport next to the LAN
// listener in phone-server.cjs, over a Supabase Realtime BROADCAST channel of Acira Cloud (services/acira-cloud, a local Supabase stack in
// development; never the browser's own usage-metrics project). The relay is a dumb pipe: the desktop and the phone exchange the SAME
// HMAC-SHA256-signed messages the LAN API uses, keyed by the pairing secret from the QR code, which never leaves the two devices.
//
//   channel   acira-phone-<hex(HMAC(k, "acira-phone-relay-channel/v1"))[0..40]>   (derived on both ends; the relay never sees k)
//   PHONE1: END-TO-END ENCRYPTED (message version 2). Every relay message, both directions, is one AES-256-GCM box under a key HKDF-SHA-256
//   derives from k (salt empty, info "acira-phone-relay/v2/enc"); the MAC key of the LAN transport is untouched (raw k, as before). The relay sees
//   only: the channel id, the sender side (phone or host), the device id, the message kind (req|res|evt), ciphertext sizes and timing. Nonce: fresh
//   random 96 bits per message (never a counter). Associated data = "acira-phone-relay/v2|<channel>|<from>|<device>|<kind>", so a box cannot be
//   replayed into another channel, direction, device or kind.
//   envelope  {v:2, from:'phone'|'host', device, kind:'req'|'res'|'evt', n:b64url(nonce), c:b64url(ciphertext|tag)}
//   inside    req {id, method, path, ts, nonce, mac, body}          mac = HMAC(k, METHOD|path|ts|nonce|sha256(body)) (as on LAN)
//             res {id, status, body, seq, ts, mac} / evt {event, data, seq, ts, mac}
//             mac = HMAC(k, H|device|kind|id-or-event|status|seq|ts|sha256(payload)) (kept inside the box: defence in depth, and the phone's checks are unchanged).
//   The PC applies exactly the LAN checks (timestamp +-60 s, nonce cache, device/pairing key, one-shot first answer, no Always, no rules) because
//   both transports call the same core (phone-server.cjs callApi). The relay sees no masked values, no screenshots, no page text, no secrets.
//   PADDING (PHONE1 review M1): the box never reveals the length of the message. Plaintext = 4-byte big-endian length + JSON + zero padding up to a fixed bucket
//   (BUCKETS per kind below; one 1 KiB bucket holds every decision, Stop, "resolved", ping and request; a longer message goes to the next bucket, never unpadded).
//   The padding is inside the authenticated box and must be zero; a length that does not fit, or a total that is not a bucket of that kind, is refused.
//   NO DOWNGRADE: a v1 (plaintext) message is never executed. If it carries a valid v1 signature the PC answers it ONCE per minute with a signed
//   426 {error:'update_page'} so an old copy of the page can say "update this page"; otherwise it says nothing.
//   Off unless Acira Cloud is configured (ACIRA_CLOUD_URL + ACIRA_CLOUD_ANON_KEY) AND the person turns "From anywhere" on.
const crypto = require('node:crypto');

const LIVE_BROWSER_PROJECT_REF = 'kqioquxkyprnaupqocnx'; // the browser's usage-metrics project: never a relay (founder rule)
const CHANNEL_DOMAIN = 'acira-phone-relay-channel/v1';
const BROADCAST_EVENT = 'm';
const HEARTBEAT_MS = 25000;
const PING_MS = 30000; // the ping timer ticks this often; each paired phone is pinged on its own schedule (below)
// PL-21: ping back-off. Every ping is a Realtime message that counts against the project's quota, and a paired phone is closed most of the time.
// The longer a phone has been silent (nothing authenticated from it), the less often it is pinged. An OPEN phone page never goes quiet for long:
// it asks for the snapshot again after 90 s without a ping (phone/link.ts), which counts as hearing from it and puts it back on the 30 s beat.
// A page opening later starts with that same request, so nobody waits for a slow ping. [silent for less than, ping every]
const PING_LADDER = [[3 * 60000, 30000], [30 * 60000, 2 * 60000], [6 * 3600000, 10 * 60000], [Infinity, 30 * 60000]];
/** How often a phone that has been silent for `silentMs` is pinged. */
function pingEvery(silentMs) {
  for (const [below, every] of PING_LADDER) if (silentMs < below) return every;
  return PING_LADDER[PING_LADDER.length - 1][1];
}
const JOIN_RETRY_MS = 3000;
const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30000;
const MAX_BODY = 8 * 1024;
const MAX_MESSAGES_PER_MIN = 240;
const ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const DEVICE_RE = /^[A-Za-z0-9_-]{8,40}$/;

const sha256hex = data => crypto.createHash('sha256').update(data).digest('hex');
const hmacHex = (key, message) => crypto.createHmac('sha256', key).update(message).digest('hex');
const b64url = buffer => Buffer.from(buffer).toString('base64url');

// PHONE1: the encryption key is derived, never k itself. Mirrored in apps/agent-panel/phone/seal.ts (encKeyBytes).
const ENC_INFO = 'acira-phone-relay/v2/enc';
const PROTOCOL = 2;
const encKeyFor = key => Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), ENC_INFO, 32));
const aadFor = (key, from, device, kind) => Buffer.from(`acira-phone-relay/v2|${channelNameFor(key)}|${from}|${device}|${kind}`, 'utf8');
// Bucket sizes (bytes of padded plaintext) per kind. Mirrored in apps/agent-panel/phone/seal.ts. Past the last bucket: the next multiple of the last one.
const BUCKETS = {req: [1024, 4096, 16384], res: [1024, 4096, 16384, 65536], evt: [1024, 4096, 16384, 65536]};
function bucketFor(kind, need) {
  const list = BUCKETS[kind];
  if (!list) return 0;
  for (const size of list) if (need <= size) return size;
  const last = list[list.length - 1];
  return Math.ceil(need / last) * last;
}
function validBucket(kind, total) {
  const list = BUCKETS[kind];
  if (!list) return false;
  const last = list[list.length - 1];
  return list.includes(total) || (total > last && total % last === 0);
}
function pad(kind, json) {
  const body = Buffer.from(json, 'utf8');
  const out = Buffer.alloc(bucketFor(kind, body.length + 4));
  out.writeUInt32BE(body.length, 0);
  body.copy(out, 4);
  return out;
}
function unpad(kind, plain) {
  if (!validBucket(kind, plain.length)) return null;
  const n = plain.readUInt32BE(0);
  if (n > plain.length - 4) return null;
  for (let i = 4 + n; i < plain.length; i++) if (plain[i] !== 0) return null;
  return plain.subarray(4, 4 + n).toString('utf8');
}
/** Seals one message: a fresh random 96-bit nonce every time. */
function seal(key, from, device, kind, inner) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKeyFor(key), nonce);
  cipher.setAAD(aadFor(key, from, device, kind));
  const c = Buffer.concat([cipher.update(pad(kind, JSON.stringify(inner))), cipher.final(), cipher.getAuthTag()]);
  return {v: PROTOCOL, from, device, kind, n: b64url(nonce), c: b64url(c)};
}
/** Opens one message, or null (wrong key, tampered box / associated data, wrong shape). */
function open(key, envelope, expectFrom, device) {
  try {
    if (!envelope || envelope.v !== PROTOCOL || envelope.from !== expectFrom || envelope.device !== device) return null;
    if (!['req', 'res', 'evt'].includes(envelope.kind) || typeof envelope.n !== 'string' || typeof envelope.c !== 'string' || envelope.c.length > 140000) return null;
    const nonce = Buffer.from(envelope.n, 'base64url'), c = Buffer.from(envelope.c, 'base64url');
    if (nonce.length !== 12 || c.length < 17) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', encKeyFor(key), nonce);
    decipher.setAAD(aadFor(key, envelope.from, envelope.device, envelope.kind));
    decipher.setAuthTag(c.subarray(c.length - 16));
    const text = unpad(envelope.kind, Buffer.concat([decipher.update(c.subarray(0, c.length - 16)), decipher.final()]));
    if (text === null) return null;
    const inner = JSON.parse(text);
    return inner && typeof inner === 'object' ? inner : null;
  } catch { return null; }
}

/** Channel id both ends derive from the pairing secret (160 bits, hex). */
const channelIdFor = key => hmacHex(key, CHANNEL_DOMAIN).slice(0, 40);
const channelNameFor = key => `acira-phone-${channelIdFor(key)}`;
const topicFor = key => `realtime:${channelNameFor(key)}`;

/** What the PC signs for every message it sends to a phone. Mirrored in apps/agent-panel/phone/sign.ts (hostSigningString). */
function hostSigningString({device, kind, ref, status, seq, ts, payload}) {
  return `H|${device}|${kind}|${ref}|${status ?? ''}|${seq}|${ts}|${sha256hex(payload)}`;
}
const signHost = (key, parts) => hmacHex(key, hostSigningString(parts));

/** Only these cloud configs may carry the relay: an http(s) URL, an anon key, and never the browser's live project. */
function validateConfig(config) {
  if (!config || typeof config !== 'object') return {ok: false, reason: 'not_configured'};
  const url = typeof config.url === 'string' ? config.url.trim().replace(/\/+$/, '') : '';
  const anonKey = typeof config.anonKey === 'string' ? config.anonKey.trim() : '';
  if (!url || !anonKey) return {ok: false, reason: 'not_configured'};
  let parsed;
  try { parsed = new URL(url); } catch { return {ok: false, reason: 'bad_url'}; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return {ok: false, reason: 'bad_url'};
  if (parsed.username || parsed.password) return {ok: false, reason: 'bad_url'};
  if (url.includes(LIVE_BROWSER_PROJECT_REF) || anonKey.length > 4096) return {ok: false, reason: 'not_allowed'};
  let pageUrl = null;
  if (typeof config.pageUrl === 'string' && config.pageUrl.trim()) {
    try { const p = new URL(config.pageUrl.trim()); if ((p.protocol === 'https:' || p.protocol === 'http:') && !p.username && !p.password) { p.hash = ''; pageUrl = p.toString(); } } catch { /* ignored: no hosted page */ }
  }
  return {ok: true, url, anonKey, pageUrl};
}

/** ACIRA_CLOUD_URL / ACIRA_CLOUD_ANON_KEY / ACIRA_PHONE_PAGE_URL from the environment (the same names Acira Cloud documents in .env.example). */
function configFromEnv(env = process.env) {
  return {url: env.ACIRA_CLOUD_URL || '', anonKey: env.ACIRA_CLOUD_ANON_KEY || '', pageUrl: env.ACIRA_PHONE_PAGE_URL || ''};
}

function realtimeUrl(config) {
  const u = new URL(config.url);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/realtime/v1/websocket`;
  u.search = `apikey=${encodeURIComponent(config.anonKey)}&vsn=1.0.0`;
  return u.toString();
}

/** The part of the QR fragment that lets a phone reach the relay: public values only (project URL + anon key). */
const relayHint = config => b64url(JSON.stringify({u: config.url, a: config.anonKey}));

// ---------------------------------------------------------------------------------------------------------------------------------
// Minimal Supabase Realtime (Phoenix v1.0.0 JSON) client: join broadcast channels, send and receive broadcasts, heartbeat.
// ---------------------------------------------------------------------------------------------------------------------------------
class RealtimeClient {
  constructor({url, anonKey, WebSocketImpl, timers, now, onBroadcast, onState}) {
    Object.assign(this, {url, anonKey, WebSocketImpl, timers, now, onBroadcast, onState});
    this.socket = null; this.ref = 0; this.desired = new Set(); this.joined = new Set(); this.joinRefs = new Map(); this.heartbeat = null; this.awaiting = null; this.retry = new Map(); this.closed = false;
  }
  nextRef() { return String(++this.ref); }
  connect() {
    this.closed = false;
    let socket;
    try { socket = new this.WebSocketImpl(this.url); } catch { this.timers.setTimeout(() => this.onState('closed'), 0); return; }
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.onState('open');
      for (const topic of this.desired) this.sendJoin(topic);
      this.heartbeat = this.timers.setInterval(() => this.beat(), HEARTBEAT_MS);
      this.heartbeat.unref && this.heartbeat.unref();
    };
    socket.onmessage = event => { if (this.socket === socket) this.receive(event.data); };
    socket.onerror = () => { /* onclose follows */ };
    socket.onclose = () => { if (this.socket !== socket) return; this.teardown(); this.onState('closed'); };
  }
  teardown() {
    if (this.heartbeat) { this.timers.clearInterval(this.heartbeat); this.heartbeat = null; }
    for (const t of this.retry.values()) this.timers.clearTimeout(t);
    this.retry.clear(); this.joined.clear(); this.joinRefs.clear(); this.awaiting = null; this.socket = null;
  }
  close() {
    this.closed = true;
    const socket = this.socket;
    this.teardown();
    if (socket) { try { socket.onclose = null; socket.close(); } catch { /* already closed */ } }
  }
  get open() { return Boolean(this.socket) && this.socket.readyState === 1; }
  raw(message) { if (!this.open) return false; try { this.socket.send(JSON.stringify(message)); return true; } catch { return false; } }
  beat() {
    if (this.awaiting) { try { this.socket && this.socket.close(); } catch { /* ignore */ } return; } // no answer to the last heartbeat: reconnect
    this.awaiting = this.nextRef();
    this.raw({topic: 'phoenix', event: 'heartbeat', payload: {}, ref: this.awaiting});
  }
  sendJoin(topic) {
    const ref = this.nextRef();
    this.joinRefs.set(ref, topic);
    this.raw({topic, event: 'phx_join', payload: {config: {broadcast: {ack: false, self: false}, presence: {key: ''}, postgres_changes: [], private: false}, access_token: this.anonKey}, ref, join_ref: ref});
  }
  join(topic) { this.desired.add(topic); if (this.open && !this.joined.has(topic)) this.sendJoin(topic); }
  leave(topic) {
    this.desired.delete(topic);
    const wasJoined = this.joined.delete(topic);
    const t = this.retry.get(topic); if (t) { this.timers.clearTimeout(t); this.retry.delete(topic); }
    if (wasJoined) this.raw({topic, event: 'phx_leave', payload: {}, ref: this.nextRef()});
  }
  isJoined(topic) { return this.joined.has(topic); }
  broadcast(topic, payload) {
    if (!this.joined.has(topic)) return false;
    return this.raw({topic, event: 'broadcast', payload: {type: 'broadcast', event: BROADCAST_EVENT, payload}, ref: this.nextRef()});
  }
  receive(raw) {
    let message;
    try { message = JSON.parse(typeof raw === 'string' ? raw : String(raw)); } catch { return; }
    if (!message || typeof message !== 'object') return;
    const {topic, event, payload, ref} = message;
    if (event === 'phx_reply') {
      if (topic === 'phoenix') { if (ref === this.awaiting) this.awaiting = null; return; }
      const joinTopic = this.joinRefs.get(ref);
      if (joinTopic !== undefined) {
        this.joinRefs.delete(ref);
        if (payload && payload.status === 'ok') { this.joined.add(joinTopic); this.onState('joined', joinTopic); }
        else this.scheduleRejoin(joinTopic);
      }
      return;
    }
    if (event === 'phx_close' || event === 'phx_error') { if (this.joined.delete(topic)) this.scheduleRejoin(topic); return; }
    if (event === 'broadcast' && payload && payload.type === 'broadcast' && payload.event === BROADCAST_EVENT) this.onBroadcast(topic, payload.payload);
  }
  scheduleRejoin(topic) {
    if (!this.desired.has(topic) || this.retry.has(topic) || this.closed) return;
    const t = this.timers.setTimeout(() => { this.retry.delete(topic); if (this.desired.has(topic) && this.open) this.sendJoin(topic); }, JOIN_RETRY_MS);
    t.unref && t.unref();
    this.retry.set(topic, t);
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
/**
 * core: {callApi({method,pathname,headers,body,client}) -> {status, body, stream?}, subscribe(fn(event,data,deviceId)) -> off,
 *        deviceKeys() -> [{deviceId, key:Buffer}], pairingKey() -> {deviceId, key:Buffer}|null}
 * options: getConfig() -> {url, anonKey, pageUrl?}|null, WebSocketImpl (default globalThis.WebSocket), onChange(), log(), timers, now
 */
function createPhoneRelay({core, getConfig = () => null, WebSocketImpl = globalThis.WebSocket, now = Date.now, timers = {setTimeout, clearTimeout, setInterval, clearInterval}, onChange = () => {}, log = () => {}}) {
  let enabled = false, state = 'off', lastError = null, client = null, reconnect = null, backoff = BACKOFF_START_MS, pinger = null, offCore = null;
  let seq = now();
  const channels = new Map(); // topic -> {deviceId, key, isPairing, lastSeenAt, nextPingAt}
  const rates = new Map(); // topic -> {start, count}: one noisy channel cannot use up another phone's budget (review L3)

  const config = () => validateConfig(getConfig());
  const hasSocket = typeof WebSocketImpl === 'function';
  const changed = () => { try { onChange(); } catch { /* ignore */ } };

  function available() { return config().ok && hasSocket; }
  function reason() {
    const c = config();
    if (!c.ok) return c.reason;
    return hasSocket ? null : 'no_websocket';
  }
  function status() {
    const c = config();
    return {available: available(), reason: reason(), enabled, state, connected: state === 'connected', error: lastError, pageUrl: c.ok ? c.pageUrl : null, channels: channels.size};
  }
  /** Public QR hint (cloud URL + anon key) or null when the relay is off or unavailable. */
  function hint() { const c = config(); return enabled && c.ok ? relayHint(c) : null; }
  function pageUrl() { const c = config(); return enabled && c.ok ? c.pageUrl : null; }
  /** Origins the phone page may open a socket to while the relay is on (added to the page's connect-src; the page served by the PC would otherwise block them). */
  function cspSources() {
    const c = config();
    if (!enabled || !c.ok) return [];
    const u = new URL(c.url);
    return [`${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}`];
  }

  function setState(next, error = null) { if (state !== next || lastError !== error) { state = next; lastError = error; changed(); } }

  // --- channel set = paired devices + the pairing in progress --------------------------------------------------------------------
  function sync() {
    if (!enabled) return;
    const wanted = new Map();
    // A channel that is already known keeps when its phone was last heard (re-syncing after a pairing must not reset the back-off); a new one starts as "just heard".
    const fresh = (topic, entry) => { const prev = channels.get(topic); return {...entry, lastSeenAt: prev ? prev.lastSeenAt : now(), nextPingAt: prev ? prev.nextPingAt : 0}; };
    for (const d of core.deviceKeys()) if (d.key && DEVICE_RE.test(d.deviceId)) { const topic = topicFor(d.key); wanted.set(topic, fresh(topic, {deviceId: d.deviceId, key: d.key, isPairing: false})); }
    const p = core.pairingKey();
    if (p && p.key && DEVICE_RE.test(p.deviceId)) { const topic = topicFor(p.key); if (!wanted.has(topic)) wanted.set(topic, fresh(topic, {deviceId: p.deviceId, key: p.key, isPairing: true})); }
    for (const [topic, entry] of [...channels]) if (!wanted.has(topic)) { if (client) { sendEvent(entry, 'revoked', {}); client.leave(topic); } channels.delete(topic); }
    for (const [topic, entry] of wanted) { channels.set(topic, entry); if (client) client.join(topic); }
  }

  // --- outgoing ---------------------------------------------------------------------------------------------------------------------
  function sendHost(entry, parts, payload) {
    if (!client) return false;
    const topic = topicFor(entry.key);
    const ts = String(now());
    const inner = {...(parts.kind === 'res' ? {id: parts.ref, status: parts.status, body: payload} : {event: parts.ref, data: payload}), seq: String(++seq), ts};
    inner.mac = signHost(entry.key, {device: entry.deviceId, kind: parts.kind, ref: parts.ref, status: parts.status, seq: inner.seq, ts, payload});
    return client.broadcast(topic, seal(entry.key, 'host', entry.deviceId, parts.kind, inner));
  }
  function sendEvent(entry, event, data) { return sendHost(entry, {kind: 'evt', ref: event}, JSON.stringify(data)); }

  function onCoreEvent(event, data, deviceId) {
    if (!client || !enabled || String(event).startsWith('internal:')) return;
    for (const entry of channels.values()) {
      if (entry.isPairing) continue;
      if (deviceId && entry.deviceId !== deviceId) continue;
      sendEvent(entry, event, data);
    }
  }

  // --- incoming ---------------------------------------------------------------------------------------------------------------------
  function allowed(topic) {
    const t = now();
    let rate = rates.get(topic);
    if (!rate) { rate = {start: t, count: 0}; rates.set(topic, rate); }
    if (t - rate.start > 60000) { rate.start = t; rate.count = 0; }
    return ++rate.count <= MAX_MESSAGES_PER_MIN;
  }
  const lastUpdateAnswer = new Map(); // topic -> when the "update this page" answer last went out
  /** A v1 (plaintext) request is never executed. With a valid v1 signature it earns one signed "update this page" answer a minute. */
  function answerV1(entry, topic, m) {
    if (typeof m.id !== 'string' || !ID_RE.test(m.id) || typeof m.method !== 'string' || typeof m.path !== 'string' || typeof m.ts !== 'string' || typeof m.nonce !== 'string' || typeof m.mac !== 'string' || typeof m.body !== 'string' || m.body.length > MAX_BODY) return;
    const expected = hmacHex(entry.key, `${m.method.toUpperCase()}|${m.path}|${m.ts}|${m.nonce}|${sha256hex(m.body)}`);
    if (m.mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(m.mac), Buffer.from(expected))) return;
    if (Math.abs(now() - Number(m.ts)) > 60000) return;
    const last = lastUpdateAnswer.get(topic);
    if (last !== undefined && now() - last < 60000) return;
    lastUpdateAnswer.set(topic, now());
    const ts = String(now()), body = JSON.stringify({error: 'update_page'});
    const reply = {v: 1, from: 'host', device: entry.deviceId, kind: 'res', id: m.id, status: 426, body, seq: String(++seq), ts};
    reply.mac = signHost(entry.key, {device: entry.deviceId, kind: 'res', ref: m.id, status: 426, seq: reply.seq, ts, payload: body});
    if (client) client.broadcast(topic, reply);
  }
  async function onBroadcast(topic, payload) {
    const entry = channels.get(topic);
    if (!entry || !payload || typeof payload !== 'object' || payload.from !== 'phone' || payload.device !== entry.deviceId) return;
    if (payload.v === 1) { if (allowed(topic)) answerV1(entry, topic, payload); return; }
    if (payload.v !== PROTOCOL || payload.kind !== 'req') return;
    if (!allowed(topic)) return;
    const m = open(entry.key, payload, 'phone', entry.deviceId);
    if (!m) return;
    if (typeof m.id !== 'string' || !ID_RE.test(m.id) || (m.method !== 'GET' && m.method !== 'POST') || typeof m.path !== 'string' || !m.path.startsWith('/api/') || m.path.length > 64) return;
    if (typeof m.body !== 'string' || m.body.length > MAX_BODY || typeof m.ts !== 'string' || typeof m.nonce !== 'string' || !NONCE_RE.test(m.nonce) || typeof m.mac !== 'string') return;
    let out;
    try { out = await core.callApi({method: m.method, pathname: m.path, headers: {'x-acira-device': entry.deviceId, 'x-acira-ts': m.ts, 'x-acira-nonce': m.nonce, 'x-acira-mac': m.mac}, body: m.body, client: 'relay', transport: 'relay'}); }
    catch { out = {status: 500, body: {error: 'server_error'}}; }
    if (out.status === 401 && out.body && out.body.error === 'unauthorized') return; // not from the key holder: say nothing (no amplification)
    // Heard from the real phone (authenticated): it is present, so pings go back to the fast beat from the next tick.
    const heard = channels.get(topic) || entry;
    heard.lastSeenAt = now(); heard.nextPingAt = 0;
    // The channel may have been re-keyed meanwhile (pairing finished): answer on the entry's own key.
    sendHost(channels.get(topic) || entry, {kind: 'res', ref: m.id, status: out.status}, JSON.stringify(out.body));
    if (out.status === 200 && m.path === '/api/pair') sync();
  }

  // --- connection ---------------------------------------------------------------------------------------------------------------------
  function connect() {
    const c = config();
    if (!c.ok || !hasSocket) { setState('error', c.ok ? 'no_websocket' : c.reason); return; }
    setState('connecting');
    client = new RealtimeClient({url: realtimeUrl(c), anonKey: c.anonKey, WebSocketImpl, timers, now,
      onBroadcast: (topic, payload) => { void onBroadcast(topic, payload); },
      onState: (event) => {
        if (event === 'open') { backoff = BACKOFF_START_MS; }
        if (event === 'joined') setState('connected');
        if (event === 'closed') { client = null; if (enabled) { setState('connecting', 'disconnected'); scheduleReconnect(); } }
      }});
    sync();
    client.connect();
  }
  function scheduleReconnect() {
    if (reconnect || !enabled) return;
    reconnect = timers.setTimeout(() => { reconnect = null; if (enabled && !client) connect(); }, backoff);
    reconnect.unref && reconnect.unref();
    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
  }

  async function enable() {
    if (!available()) { const err = new Error(reason() === 'not_configured' ? 'Acira Cloud is not set up on this PC.' : reason() === 'no_websocket' ? 'This build cannot open a relay connection.' : 'This cloud address cannot be used for the relay.'); err.code = reason(); throw err; }
    if (enabled) return status();
    enabled = true; backoff = BACKOFF_START_MS; lastError = null;
    offCore = core.subscribe(onCoreEvent);
    pinger = timers.setInterval(() => {
      const t = now();
      for (const entry of channels.values()) {
        if (entry.isPairing || t < entry.nextPingAt) continue;
        // one second of slack so that timer drift never skips a whole tick
        entry.nextPingAt = t + pingEvery(t - entry.lastSeenAt) - 1000;
        sendEvent(entry, 'ping', {t});
      }
    }, PING_MS);
    pinger.unref && pinger.unref();
    connect();
    changed();
    return status();
  }
  async function disable() {
    if (!enabled && !client) return status();
    enabled = false;
    if (offCore) { offCore(); offCore = null; }
    if (pinger) { timers.clearInterval(pinger); pinger = null; }
    if (reconnect) { timers.clearTimeout(reconnect); reconnect = null; }
    if (client) { for (const entry of channels.values()) if (!entry.isPairing) { try { sendEvent(entry, 'relay-off', {}); } catch { /* best effort */ } } client.close(); client = null; }
    channels.clear();
    setState('off');
    changed();
    return status();
  }

  return {available, reason, enable, disable, status, sync, hint, pageUrl, cspSources, dispose: disable, _onBroadcast: onBroadcast, _channels: channels};
}

module.exports = {createPhoneRelay, pingEvery, PING_LADDER, RealtimeClient, validateConfig, configFromEnv, realtimeUrl, relayHint, channelIdFor, channelNameFor, topicFor, hostSigningString, signHost, seal, open, encKeyFor, BUCKETS, bucketFor, aadFor, ENC_INFO, PROTOCOL, LIVE_BROWSER_PROJECT_REF, CHANNEL_DOMAIN, BROADCAST_EVENT};
