'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The PUBLIC integration settings of a release (builder I3): desktop/agent/integrations-config.json, template integrations-config.example.json.
//   googleClientId / googleClientSecret   OAuth client "Desktop app" in the founder's Google Cloud project (Google documents that an installed-app secret is not confidential)
//   microsoftClientId / microsoftTenant   Entra app registration, "Mobile and desktop applications", redirect http://localhost/oauth/callback (a public client has no secret)
// Only these four keys are read; anything else in the file is ignored, and a value that looks like a real secret of another kind (a service-role key, a Stripe / OpenRouter / Anthropic
// key, a GitHub / Slack token, a private key, a database connection string) makes the whole file ignored, so a mistake can never ship one inside the app. The vendor credentials of the managed
// platforms (Pipedream, Klavis) are NOT here: they live only in Acira Cloud (services/acira-cloud/.env.example, "I3. CONNECTOR PLATFORMS").
const fs = require('node:fs');
const path = require('node:path');

const KEYS = ['googleClientId', 'googleClientSecret', 'microsoftClientId', 'microsoftTenant'];
const FILE = 'integrations-config.json';
const NOT_PUBLIC = [
  [/sb_secret_[A-Za-z0-9_-]+/, 'a Supabase secret key'],
  [/\b[sr]k_(live|test)_[A-Za-z0-9]+/, 'a Stripe key'],
  [/\bsk-or-[A-Za-z0-9_-]+|\bsk-ant-[A-Za-z0-9_-]+|\bsk-(proj-)?[A-Za-z0-9_-]{24,}/, 'an AI provider key'],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/, 'a GitHub token'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}|\bxapp-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s"']*/i, 'a database connection string'],
];

/** The allow-listed settings of a parsed file, plus what was wrong with it (kinds only, never values). */
function validate(raw) {
  const problems = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { config: null, problems: ['The file is not a JSON object.'] };
  const config = {};
  for (const key of KEYS) {
    const v = raw[key];
    if (v === undefined || v === '') continue;
    if (typeof v !== 'string' || v.length > 300) { problems.push(`${key} must be a short text.`); continue; }
    const hit = NOT_PUBLIC.find(([re]) => re.test(v));
    if (hit) { problems.push(`${key} looks like ${hit[1]}; this file holds public values only.`); continue; }
    config[key] = v.trim();
  }
  if (problems.length) return { config: null, problems };
  return { config: Object.keys(config).length ? config : null, problems };
}

/** Reads `<dir>/integrations-config.json`. Missing = null (those sign-ins say "not set up in this build"); unreadable or not public = null with a log line. */
function readIntegrationsConfig(dir, log) {
  const file = path.join(dir, FILE);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    if (log) log('integrations-config.json is not valid JSON; ignoring it');
    return null;
  }
  const { config, problems } = validate(raw);
  if (problems.length && log) log('integrations-config.json ignored:', problems.join(' '));
  return config;
}

module.exports = { KEYS, FILE, validate, readIntegrationsConfig };
