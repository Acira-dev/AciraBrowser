'use strict';
// Launch plan, sync: the browser's side of the sync table. Every call is one small PostgREST request with the person's OWN token (no function of ours sits in between: the row rules and the guard
// of the migration supabase-insider/supabase/migrations/20261127000000_sync.sql decide), on the profile's own session (so a proxy the person chose is used), with no cookies, no Referer, no cache and
// no redirects, and only because sync is on and the person is signed in. Nothing is logged: an answer's body is read for its error words and dropped. The package text in a body is already sealed
// (sync-crypto.cjs); nothing else about its content is known here.
//
//   state()                                     GET   ?select=section,part,version,key_check,size,writer,updated_at         every package's header (never the sealed text)
//   get(section, part)                          GET   ?section=eq.X&part=eq.Y&select=*                                       one package, sealed text included
//   create(row)                                 POST  one row with version 1, Prefer: return=minimal                         a duplicate key = somebody else created it first: `conflict`
//   update(section, part, version, row)         PATCH ?section=eq.X&part=eq.Y&version=eq.N, version N+1, return=representation   an empty answer = somebody else wrote first: `conflict`
//   remove(section, part, version)              DELETE ?...&version=eq.N, return=representation                              an empty answer = `conflict`
//
// Every call resolves {ok:true, ...} or {ok:false, error}; `error` is one of: offline (nothing answered), conflict (a lost race: fetch, merge, try again), auth (the token was refused even after asking for a fresh one),
// rate_limited, closed (the founders' write switch is off: sync_closed), quota (sync_quota), too_large (sync_size or a size/length check), immutable, version (the guard's words: a bug if it ever shows),
// refused (the row rules said no: an anonymous session, or another person's row) and failed (anything else).
// The guard's refusals are read from the answer's WORDS (sync_closed, sync_immutable, sync_version, sync_size, sync_quota); the HTTP status is only a second reading, because the real statuses are unproven.
const SECTION = /^[a-z-]{1,24}$/, KEY_CHECK = /^[A-Za-z0-9_-]{22}$/;
const TIMEOUT_MS = 60000, JSON_MAX = 6 * 1024 * 1024;
const text = (value, max = 400) => (typeof value === 'string' ? value.slice(0, max) : '');
const success = (status) => status >= 200 && status < 300;

/** The error a failed answer stands for (the words first, then the status). `answer.status` 0 or missing is "nothing answered". */
function failureOf(answer) {
  if (!answer || !answer.status) return 'offline';
  const json = answer.json && typeof answer.json === 'object' ? answer.json : {};
  const words = `${text(json.message)} ${text(json.details)} ${text(json.hint)} ${text(json.msg)} ${text(json.error_description)}`.toLowerCase();
  const code = text(json.code, 40);
  if (/sync_closed/.test(words)) return 'closed';
  if (/sync_quota/.test(words)) return 'quota';
  if (/sync_size|sync_packages_(size|sealed)_check/.test(words)) return 'too_large';
  if (/sync_immutable/.test(words)) return 'immutable';
  if (/sync_version/.test(words)) return 'version';
  if (code === '23505' || /duplicate key/.test(words) || answer.status === 409) return 'conflict';
  if (answer.status === 429) return 'rate_limited';
  if (answer.status === 413) return 'too_large';
  if (answer.status === 401 || code === 'PGRST303' || /jwt expired|invalid jwt|bad_jwt/.test(words)) return 'auth';
  if (answer.status === 403 || code === '42501') return 'refused';
  return 'failed';
}

const headerRow = (row) => {
  if (!row || typeof row !== 'object' || typeof row.section !== 'string' || !SECTION.test(row.section) || typeof row.part !== 'string' || !Number.isSafeInteger(row.version) || row.version < 1) return null;
  if (typeof row.key_check !== 'string' || !KEY_CHECK.test(row.key_check) || !Number.isSafeInteger(row.size) || row.size < 1) return null;
  return { section: row.section, part: row.part, version: row.version, keyCheck: row.key_check, size: row.size, writer: text(row.writer, 64), updatedAt: text(row.updated_at, 40) };
};

/**
 * @param {{config: {url: string, key: string}, accessToken: () => Promise<string>, send: Function, session?: object, writer?: string}} options
 *   `send({url, method, headers, body, timeoutMs}, session)` -> {status, json}; `accessToken()` gives the token and refreshes it when it is old (the account side); `writer` is this computer's short label.
 */
function createSyncClient({ config, accessToken, send, session, writer = '' }) {
  const available = () => Boolean(config && config.url && config.key && typeof accessToken === 'function');
  const base = () => `${config.url}/rest/v1/sync_packages`;
  const filter = (section, part, version) => `section=eq.${encodeURIComponent(section)}&part=eq.${encodeURIComponent(part)}${version === undefined ? '' : `&version=eq.${version}`}`;

  /** One call; resolves the transport's {status, json}. A refused token is asked for again ONCE (the account side refreshes it on demand). */
  async function call(method, query, { body, prefer } = {}) {
    if (!available()) return { status: 0 };
    for (let attempt = 0; attempt < 2; attempt++) {
      let token;
      try { token = await accessToken(); } catch { return { status: 0 }; }
      if (typeof token !== 'string' || !token) return { status: 401, json: { code: 'PGRST301', message: 'no token' } };
      let answer;
      try {
        answer = await send({ url: query ? `${base()}?${query}` : base(), method, headers: { apikey: config.key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', ...(prefer ? { Prefer: prefer } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), timeoutMs: TIMEOUT_MS }, session);
      } catch { answer = { status: 0 }; }
      answer = answer && answer.status ? answer : { status: 0 };
      if (attempt === 0 && failureOf(answer) === 'auth') continue;
      return answer;
    }
    return { status: 0 };
  }
  const row = (parts) => ({ key_check: parts.keyCheck, sealed: parts.sealed, size: parts.size, writer });

  return {
    available,
    async state() {
      const answer = await call('GET', 'select=section,part,version,key_check,size,writer,updated_at');
      if (!success(answer.status)) return { ok: false, error: failureOf(answer) };
      if (!Array.isArray(answer.json)) return { ok: false, error: 'failed' };
      return { ok: true, rows: answer.json.map(headerRow).filter(Boolean) };
    },
    async get(section, part = '') {
      const answer = await call('GET', `${filter(section, part)}&select=*`);
      if (!success(answer.status)) return { ok: false, error: failureOf(answer) };
      if (!Array.isArray(answer.json)) return { ok: false, error: 'failed' };
      const found = answer.json.find((item) => item && item.section === section && item.part === part);
      const header = headerRow(found);
      if (!found) return { ok: true, row: null };
      if (!header || typeof found.sealed !== 'string') return { ok: false, error: 'failed' };
      return { ok: true, row: { ...header, sealed: found.sealed } };
    },
    /** The first write of a package (version 1). `parts`: {keyCheck, sealed, size}. A duplicate key is `conflict`: somebody else created it, so fetch and merge, never overwrite. */
    async create(section, part, parts) {
      const answer = await call('POST', '', { body: { section, part, version: 1, ...row(parts) }, prefer: 'return=minimal' });
      return success(answer.status) ? { ok: true, version: 1 } : { ok: false, error: failureOf(answer) };
    },
    /** Replaces version `version` with version + 1. An empty answer (no row had that version) is `conflict`. */
    async update(section, part, version, parts) {
      const answer = await call('PATCH', `${filter(section, part, version)}&select=version`, { body: { version: version + 1, ...row(parts) }, prefer: 'return=representation' });
      if (!success(answer.status)) return { ok: false, error: failureOf(answer) };
      if (!Array.isArray(answer.json)) return { ok: false, error: 'failed' };
      return answer.json.length === 1 && answer.json[0]?.version === version + 1 ? { ok: true, version: version + 1 } : answer.json.length === 0 ? { ok: false, error: 'conflict' } : { ok: false, error: 'failed' };
    },
    /** Removes version `version` of a package. An empty answer is `conflict`. */
    async remove(section, part, version) {
      const answer = await call('DELETE', `${filter(section, part, version)}&select=version`, { prefer: 'return=representation' });
      if (!success(answer.status)) return { ok: false, error: failureOf(answer) };
      if (!Array.isArray(answer.json)) return { ok: false, error: 'failed' };
      return answer.json.length ? { ok: true } : { ok: false, error: 'conflict' };
    },
  };
}

/** A transport that needs no Electron (the end-to-end script): `send({url, method, headers, body, timeoutMs})` -> {status, json}. No cookies, no redirects. Answers up to 6 MB are read as JSON. */
function nodeSyncSend(userAgent = 'Acira/sync') {
  return async ({ url, method, headers, body, timeoutMs = TIMEOUT_MS }) => {
    const response = await fetch(url, { method, body, redirect: 'error', headers: { 'User-Agent': userAgent, ...headers }, signal: AbortSignal.timeout(timeoutMs) });
    let json;
    try { const raw = await response.text(); if (raw.length <= JSON_MAX) json = JSON.parse(raw); } catch { json = undefined; }
    return { status: response.status, json };
  };
}
/** The browser's transport: the profile's own Electron session (its proxy, no cookies, no referrer, no cache, no redirects). */
function electronSyncSend(userAgent) {
  return async ({ url, method, headers, body, timeoutMs = TIMEOUT_MS, signal = null }, session) => {
    const response = await session.fetch(url, { method, body, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', headers: { 'User-Agent': userAgent, ...headers }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
    let json;
    try { const raw = await response.text(); if (raw.length <= JSON_MAX) json = JSON.parse(raw); } catch { json = undefined; }
    return { status: response.status, json };
  };
}

module.exports = { createSyncClient, failureOf, nodeSyncSend, electronSyncSend, TIMEOUT_MS };
