'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Reads the Authenticode signature of built Windows programs (read-only: PowerShell Get-AuthenticodeSignature) and says whether they are signed the way a release must be. Used by
// scripts/package-agent.mjs (right after the build) and scripts/golive-ship.mjs (on the finished installer). Nothing is changed and nothing leaves the computer.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$files = $env:ACIRA_SIG_FILES | ConvertFrom-Json',
  '$out = foreach ($f in $files) {',
  '  $s = Get-AuthenticodeSignature -LiteralPath $f',
  "  [pscustomobject]@{ file = [string]$f; status = [string]$s.Status; subject = $(if ($s.SignerCertificate) { [string]$s.SignerCertificate.Subject } else { '' }); thumbprint = $(if ($s.SignerCertificate) { [string]$s.SignerCertificate.Thumbprint } else { '' }); timestamped = [bool]$s.TimeStamperCertificate }",
  '}',
  'ConvertTo-Json -InputObject @($out) -Compress',
].join('\n');

/** [{file, status, subject, thumbprint, timestamped}] for the programs that exist; throws when PowerShell is not available (non-Windows). */
function readSignatures(files) {
  const existing = files.filter((f) => fs.existsSync(f));
  if (!existing.length) return [];
  // -EncodedCommand (the script as base64 UTF-16): a script read from stdin runs line by line and does not run a multi-line block the way a file does
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    encoding: 'utf8', env: { ...process.env, ACIRA_SIG_FILES: JSON.stringify(existing) }, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
  });
  if (result.error || result.status !== 0) throw new Error(`Get-AuthenticodeSignature could not run: ${(result.error && result.error.message) || (result.stderr || '').trim().slice(0, 200)}`);
  const parsed = JSON.parse(result.stdout.trim() || '[]');
  return Array.isArray(parsed) ? parsed : [parsed];
}

const commonName = (subject) => { const m = /(?:^|,\s*)CN=("([^"]+)"|[^,]+)/i.exec(subject || ''); return m ? (m[2] || m[1]).trim() : ''; };

/**
 * Judges the signatures of `files` (the ones that exist). `publisher`: when given, the certificate's common name must be it. `rehearsal`: a self-signed TEST certificate (status UnknownError / NotTrusted with a certificate present)
 * is accepted, for trying the signing path without a real certificate. Returns {entries, lines, problems, signed}; `signed` is true when every program has a trusted signature.
 */
function inspectSignatures(files, { publisher = '', rehearsal = false, read = readSignatures } = {}) {
  const entries = read(files), lines = [], problems = [];
  let signed = entries.length > 0;
  // never "nothing found, nothing wrong": if programs exist and no signature state came back, the check itself did not work
  if (!entries.length && files.some((f) => fs.existsSync(f))) problems.push('No signature state could be read for the built programs (Get-AuthenticodeSignature returned nothing).');
  for (const e of entries) {
    const name = path.basename(e.file), who = commonName(e.subject);
    if (e.status === 'Valid') {
      if (publisher && who.toLowerCase() !== publisher.toLowerCase()) { signed = false; problems.push(`${name} is signed by "${who}", not by the configured publisher "${publisher}".`); continue; }
      lines.push(`signature OK: ${name} signed by ${who}${e.timestamped ? ' (timestamped)' : ' (NOT timestamped: it stops being valid when the certificate expires)'}`);
      if (!e.timestamped) problems.push(`${name} has no timestamp.`);
    } else if (rehearsal && e.thumbprint && /UnknownError|NotTrusted/.test(e.status)) {
      lines.push(`signature present (TEST certificate, Windows does not trust it): ${name} signed by ${who}`);
      signed = false;
    } else {
      signed = false;
      problems.push(e.status === 'NotSigned' ? `${name} is not signed.` : `${name}: signature ${e.status}${who ? ` (${who})` : ''}.`);
    }
  }
  return { entries, lines, problems, signed };
}

module.exports = { readSignatures, inspectSignatures, commonName };
