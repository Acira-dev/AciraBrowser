'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Write-ahead journal for a quarantine trial (WP-B). The trial changes real local state (cookies, localStorage) and puts it back when the answer is "no". If the browser
// dies in between, the next start must be able to undo it: so what is needed to undo it is on disk BEFORE the click (fsync before arm) and again before release.
//
// Encrypted at rest. One AES-256-GCM key per journal; the key is wrapped with the profile's SecretBox (Electron safeStorage = Windows DPAPI) and stored in the file header,
// every record is sealed (iv|tag|ciphertext, AAD = trialId) and newline-framed; the file is opened append-only so an async append and the synchronous release note can never overwrite each other. Without OS encryption the wrapped key is a memory handle that stops
// resolving after a restart: such a journal is unreadable by design (nothing readable is ever written) and recover() deletes it and counts it as `unreadable`.
// The file is deleted when the trial finishes (released, or dropped and reverted).
const crypto = require('node:crypto');
const nodeFs = require('node:fs');
const path = require('node:path');

const FILE_RE = /^trial-([A-Za-z0-9_-]{1,64})\.wal$/;
const MAX_RECOVERY_ATTEMPTS = 3;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function seal(key, trialId, plainObject) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(trialId));
  const body = Buffer.concat([cipher.update(JSON.stringify(plainObject), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

function open(key, trialId, line) {
  const raw = Buffer.from(line, 'base64');
  if (raw.length < 28) throw new Error('short record');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(trialId));
  decipher.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
}

function createTrialJournal({ dir, secretBox, fs = nodeFs } = {}) {
  if (!dir || !secretBox) throw new Error('createTrialJournal needs dir and secretBox');
  const fsp = fs.promises;
  const fileOf = (trialId) => path.join(dir, `trial-${trialId}.wal`);
  const safeId = (trialId) => { if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(trialId))) throw new Error('bad trial id'); return String(trialId); };

  async function unlinkRetry(file) {
    for (let i = 0; i < 6; i += 1) {
      try { await fsp.unlink(file); return true; } catch (e) { if (e.code === 'ENOENT') return true; await sleep(40 * (i + 1)); }
    }
    return false;
  }

  /** Create the journal file with its header (wrapped key + public meta) and fsync it. Resolves to the append handle. */
  async function openJournal(meta) {
    const trialId = safeId(meta && meta.trialId);
    await fsp.mkdir(dir, { recursive: true });
    const key = crypto.randomBytes(32);
    const wrapped = secretBox.encrypt(key.toString('hex'));
    const file = fileOf(trialId);
    const fh = await fsp.open(file, 'ax');
    let closed = false;
    const header = { v: 1, trialId, wrapped, createdAt: Date.now() };
    await fh.write(`${JSON.stringify(header)}\n`);
    const handle = {
      trialId,
      /** kind: 'S' pre-trial snapshot, 'W' observed write (undo record), 'N' note/phase. Sealed, framed, NOT synced until fsync(). */
      async append(kind, payload) {
        if (closed) throw new Error('journal closed');
        await fh.write(`${seal(key, trialId, { kind, payload })}\n`);
      },
      /** Synchronous twin of append()+fsync() for the one moment that must not yield: the turn that releases held requests (phase 'released'). */
      appendSyncAndFsync(kind, payload) {
        if (closed) throw new Error('journal closed');
        fs.writeSync(fh.fd, `${seal(key, trialId, { kind, payload })}\n`);
        fs.fsyncSync(fh.fd);
      },
      /** fsync(fd): call before arming and before releasing. */
      async fsync() { if (closed) throw new Error('journal closed'); await fh.sync(); },
      /** remove=true deletes the file (trial finished). Idempotent. */
      async close({ remove = false } = {}) {
        if (closed) return;
        closed = true;
        try { await fh.close(); } catch { /* already closed */ }
        if (remove) await unlinkRetry(file);
      },
    };
    await handle.append('N', { phase: 'opened', meta: { runId: meta.runId, origins: meta.origins || [], profileId: meta.profileId || null } });
    await handle.fsync();
    return handle;
  }

  async function list() {
    let names = [];
    try { names = await fsp.readdir(dir); } catch { return []; }
    return names.map((n) => FILE_RE.exec(n)).filter(Boolean).map((m) => m[1]);
  }

  async function readOne(trialId) {
    const file = fileOf(trialId);
    const text = await fsp.readFile(file, 'utf8');
    const lines = text.split('\n').filter(Boolean);
    const header = JSON.parse(lines[0]);
    if (header.v !== 1 || header.trialId !== trialId) throw new Error('bad header');
    const key = Buffer.from(secretBox.decrypt(header.wrapped), 'hex');
    const records = [];
    for (const line of lines.slice(1)) {
      try { records.push(open(key, trialId, line)); } catch { break; } // a torn last record after a crash: everything before it is intact
    }
    return { header, records };
  }

  /**
   * Hand every journal found on disk to `handler({meta, records})`, which resolves 'done' | 'partial' (both delete the journal), 'failed' (kept, retried next start, dropped after 3
   * attempts) or 'skip' (untouched). Journals that cannot be decrypted are deleted: nothing can be restored from them.
   */
  async function recover(handler) {
    const out = { found: 0, handled: 0, unreadable: 0, deleted: 0, failed: 0, skipped: 0, attempts: {} };
    for (const trialId of await list()) {
      out.found += 1;
      let parsed;
      try { parsed = await readOne(trialId); } catch { out.unreadable += 1; if (await unlinkRetry(fileOf(trialId))) out.deleted += 1; continue; }
      const opened = parsed.records.find((r) => r.kind === 'N' && r.payload && r.payload.phase === 'opened');
      const prior = parsed.records.filter((r) => r.kind === 'N' && r.payload && r.payload.phase === 'recovery_attempt').length;
      let verdict = 'failed';
      try { verdict = await handler({ meta: { trialId, ...(opened ? opened.payload.meta : {}), createdAt: parsed.header.createdAt }, records: parsed.records }); } catch { verdict = 'failed'; }
      if (verdict === 'skip') { out.skipped += 1; continue; }
      if (verdict === 'done' || verdict === 'partial') { out.handled += 1; if (await unlinkRetry(fileOf(trialId))) out.deleted += 1; continue; }
      out.failed += 1; out.attempts[trialId] = prior + 1;
      if (prior + 1 >= MAX_RECOVERY_ATTEMPTS) { if (await unlinkRetry(fileOf(trialId))) out.deleted += 1; continue; }
      // remember the attempt: append a sealed note
      try {
        const header = JSON.parse((await fsp.readFile(fileOf(trialId), 'utf8')).split('\n')[0]);
        const key = Buffer.from(secretBox.decrypt(header.wrapped), 'hex');
        await fsp.appendFile(fileOf(trialId), `${seal(key, trialId, { kind: 'N', payload: { phase: 'recovery_attempt', t: Date.now() } })}\n`);
      } catch { /* the next start tries again anyway */ }
    }
    return out;
  }

  return { open: openJournal, recover, list, _readOne: readOne };
}

module.exports = { createTrialJournal };
