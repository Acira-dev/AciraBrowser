'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Redaction for everything the agent shell writes to its own log and for the diagnostics export. The callers already pass fixed text and error messages only;
// this is the second line of defence: whatever slips through (a key in an error message, a URL with a token, a path with the person's name) is removed before
// it reaches the disk or a zip.
//   scrubText(text, {home})  -> text   keys, tokens, JWTs, long secrets, e-mail addresses, URL paths/queries/credentials, the person's home folder
//   scrubLine(line)          -> one log line, at most MAX_LINE characters
//   isSecretKey(name)        -> true for a setting / field name that holds a secret (never exported)
const os = require('node:os');

const MAX_LINE = 800;
const HOME = (() => { try { return os.homedir(); } catch { return ''; } })();

const RULES = [
  // an address keeps its scheme and host; the path, query, fragment and any user:password@ can name pages, searches and tokens
  [/\b(https?|wss?|ftp):\/\/([^\s/?#"'<>)]+)[^\s"'<>)]*/gi, (_all, scheme, authority) => scheme + '://' + String(authority).replace(/^.*@/, '') + '/…'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, '<key>'],                       // OpenAI-style and similar keys
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '<key>'],                                // Google API keys
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g, '<key>'],  // GitHub tokens
  [/\btid=[0-9A-Za-z_-]+;[^\s"',]*/g, '<token>'],                          // GitHub Copilot session tokens (I1)
  [/\b1\/\/0[0-9A-Za-z_-]{20,}/g, '<token>'],                              // Google OAuth refresh tokens (I1)
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '<key>'],                         // Slack tokens
  [/\bsbp_[A-Za-z0-9]{20,}/g, '<key>'],                                  // Supabase personal tokens
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '<jwt>'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 <token>'],
  [/\b((?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|auth(?:orization)?|secret|password|passwd|pwd|token|cookie|session)["']?\s*[:=]\s*["']?)[^\s"',;&)}\]]{3,}/gi, '$1<redacted>'],
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi, '$1<credentials>@'], // user:password@ in a URL of another scheme
  [/\b([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g, '<email>'],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9+/_-])/g, '<long-token>'],    // anything that looks like a key or a hash blob
];

function scrubText(text, options = {}) {
  let value = typeof text === 'string' ? text : String(text == null ? '' : text);
  const home = options.home === undefined ? HOME : options.home;
  if (home && home.length > 3) {
    const parts = home.split(/[\\/]+/).filter(Boolean).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (parts.length) value = value.replace(new RegExp(parts.join('[\\\\/]+'), 'gi'), '~');
  }
  value = value.replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"']+/gi, '$1<user>').replace(/(\/(?:Users|home)\/)[^/\s"']+/g, '$1<user>');
  for (const [pattern, replacement] of RULES) value = value.replace(pattern, replacement);
  return value;
}

function scrubLine(line, options = {}) {
  const clean = scrubText(String(line).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' '), options);
  return clean.length > MAX_LINE ? clean.slice(0, MAX_LINE) + '…' : clean;
}

const SECRET_KEY = /key|token|secret|cipher|passw|pwd|credential|cookie|session|auth|bearer|private|signature|salt|seed|mnemonic|otp/i;
const isSecretKey = name => SECRET_KEY.test(String(name));

module.exports = { scrubText, scrubLine, isSecretKey, MAX_LINE };
