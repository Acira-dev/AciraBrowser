'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The one place the import hub asks Windows to unprotect something: Acira's OWN signed helper (acira-verify.exe, packaging/installer/AciraVerify.cs) reached through
// desktop/windows-helper.cjs (`authorizeImport()` and `dpapiUnprotect(blobs, {grant})`; the contract is published in .scratch/builders/F.md).
// Acira never starts a script host on Windows (tests/no-script-host.test.cjs); a hidden interpreter that unprotects a browser's key is the pattern antivirus products remove
// browsers for, so there is no interpreter fallback of any kind. Without the helper (an older build, or blocked), saved passwords and cookies are reported as "cannot be read
// in this build" with the honest export-a-CSV guidance, while bookmarks, history, tabs and the rest keep working.
//
// The helper works in CurrentUser scope only (it can open only what THIS Windows account's own browser sealed), only while a grant is live, and a grant exists only for the
// one import the person started with a click (20 minutes at most, revoked when the import ends). Nothing here logs, and no plaintext is put in an error message.

const fs = require('node:fs');

// The helper takes up to 60000 blobs and 48 MiB per call: a big cookie jar goes in batches well inside both.
const BATCH_BLOBS = 4000, BATCH_BYTES = 8 * 1024 * 1024;

class HelperUnavailable extends Error {
  constructor(reason) { super('The Windows helper cannot unprotect data in this build.'); this.name = 'HelperUnavailable'; this.reason = reason; }
}

const loadHelper = () => { try { return require('../windows-helper.cjs'); } catch { return null; } };

/** True when Acira's signed helper is present and offers the import jobs, so a Windows unprotect can be attempted at all. */
function available({ helper = loadHelper() } = {}) {
  try {
    if (!helper || typeof helper.dpapiUnprotect !== 'function' || typeof helper.authorizeImport !== 'function') return false;
    const file = typeof helper.helperPath === 'function' ? helper.helperPath() : null;
    return Boolean(file) && fs.existsSync(file);
  } catch { return false; }
}

/** The grant for ONE import (call it when the person has clicked Import, before anything is read), or null when the helper cannot give one. Revoke it when the import ends. */
function authorize({ helper = loadHelper() } = {}) {
  try {
    const grant = helper && typeof helper.authorizeImport === 'function' ? helper.authorizeImport() : null;
    return grant && typeof grant === 'object' ? grant : null;
  } catch { return null; }
}

function revoke(grant) { try { if (grant && typeof grant.revoke === 'function') grant.revoke(); } catch { /* already gone */ } }

function batches(blobs) {
  const out = [];
  let current = [], bytes = 0;
  for (const blob of blobs) {
    if (current.length && (current.length >= BATCH_BLOBS || bytes + blob.length > BATCH_BYTES)) { out.push(current); current = []; bytes = 0; }
    current.push(blob);
    bytes += blob.length;
  }
  if (current.length) out.push(current);
  return out;
}

/** Buffer[] -> (Buffer|null)[] (null where Windows refused that blob), same order and length. Throws HelperUnavailable when the helper is missing, not granted, slow or crashed. */
async function unprotectMany(blobs, { helper = loadHelper(), grant } = {}) {
  if (!blobs.length) return [];
  if (!helper || typeof helper.dpapiUnprotect !== 'function') throw new HelperUnavailable('no-helper');
  const out = [];
  for (const group of batches(blobs)) {
    let answer;
    try { answer = await helper.dpapiUnprotect(group, { grant }); } catch (error) { throw new HelperUnavailable(String((error && error.code) || 'failed')); }
    if (!Array.isArray(answer) || answer.length !== group.length) throw new HelperUnavailable('protocol');
    // The plaintext stays in the helper's own buffers (no copy), so the caller can zero exactly what it was given.
    for (const item of answer) out.push(item && item.length ? (Buffer.isBuffer(item) ? item : Buffer.from(item.buffer, item.byteOffset, item.byteLength)) : null);
  }
  return out;
}

module.exports = { unprotectMany, available, authorize, revoke, HelperUnavailable, BATCH_BLOBS, BATCH_BYTES };
