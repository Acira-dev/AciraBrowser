'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The PUBLIC configuration of a release of the Acira Agentic app: the one small JSON file (desktop/agent/cloud-config.json) the founder fills in and the packager copies INTO the app (app.asar, so an
// installed copy reads it from desktop/agent/cloud-config.json next to this file, and nothing in the environment can point a person's session at another server). It holds public values ONLY:
//   url, anonKey, functionsUrl, phonePageUrl, authProviders   Acira Cloud: accounts, billing, included AI, the phone page (agent/cloud-auth.cjs, phone-relay.cjs)
//   feedUrl                                                  where installed copies look for updates (scripts/package-agent.mjs uses it when packaging/agent-feed.json is empty)
//   legalTermsUrl, legalPrivacyUrl, legalRefundUrl           the pages the sign-in form, the Upgrade button, Settings > About and the installer link to
//   supportEmail, supportUrl                                  where a person asks for help
//   captchaProvider, captchaSiteKey, captchaPageUrl           the optional sign-in CAPTCHA: turnstile | hcaptcha, its PUBLIC site key, and the https page that renders it (site/captcha.html); all three or none
//   sourceCodeUrl                                             the public source of this release (AGPL-3.0 section 6; Settings > About)
// This module is the ONE place the schema lives. The packager (scripts/package-agent.mjs), the ship gate (scripts/golive-ship.mjs) and the running app (cloud-auth.cjs, About) all use it, so what is
// checked at build time is what is read at run time. A key that is not listed here, a value that looks like a secret (a service-role key, a Stripe or OpenRouter key, a webhook secret, a database
// password or connection string, any token) or an address that is not https makes validate() fail; the running app ignores such a file altogether (offline Free, no cloud) instead of trusting it.
const fs = require('node:fs');

/** Supabase project of Acira Browser's own usage metrics: no Acira Agentic config may ever name it. */
const FORBIDDEN_PROJECT_REF = 'kqioquxkyprnaupqocnx';
const KNOWN_PROVIDERS = ['google', 'github', 'microsoft'];
const URL_KEYS = ['url', 'functionsUrl', 'phonePageUrl', 'feedUrl', 'legalTermsUrl', 'legalPrivacyUrl', 'legalRefundUrl', 'supportUrl', 'sourceCodeUrl', 'captchaPageUrl'];
const CAPTCHA_PROVIDERS = ['turnstile', 'hcaptcha'];
const KEYS = ['url', 'anonKey', 'functionsUrl', 'phonePageUrl', 'authProviders', 'feedUrl', 'legalTermsUrl', 'legalPrivacyUrl', 'legalRefundUrl', 'supportEmail', 'supportUrl', 'sourceCodeUrl', 'captchaProvider', 'captchaSiteKey', 'captchaPageUrl'];
/** What a launch needs besides Acira Cloud itself (the ship gate fails without them; a development build does not need them). */
const LAUNCH_KEYS = ['legalTermsUrl', 'legalPrivacyUrl', 'legalRefundUrl', 'sourceCodeUrl'];
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Text that is never a public value. Each entry: [pattern, what it is]. */
const SECRET_PATTERNS = [
  [/sb_secret_[A-Za-z0-9_-]+/, 'a Supabase secret key'],
  [/\b[sr]k_(live|test)_[A-Za-z0-9]+/, 'a Stripe secret or restricted key'],
  [/\bwhsec_[A-Za-z0-9]+/, 'a Stripe webhook signing secret'],
  [/\bsk-or-[A-Za-z0-9_-]+/, 'an OpenRouter key'],
  [/\bsk-ant-[A-Za-z0-9_-]+/, 'an Anthropic key'],
  [/\bsk-(proj-)?[A-Za-z0-9_-]{24,}/, 'an OpenAI-style secret key'],
  [/\bAIza[0-9A-Za-z_-]{30,}/, 'a Google API key'],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/, 'a GitHub token'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"']*/i, 'a database connection string'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\bsbp_[A-Fa-f0-9]{20,}/, 'a Supabase access token'],
];
/** Key names that can only hold secrets, whatever the value looks like. */
const SECRET_KEY_NAME = /pass(word|wd)?|secret|private|service[_-]?role|api[_-]?key|token|credential|dsn|connection/i;

const text = (v) => (typeof v === 'string' ? v.trim() : '');

function decodeJwt(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}

/** The address as a URL object when it is a plain https address (http only to this computer when `allowLoopback`), else null. */
function publicUrl(value, { allowLoopback = false } = {}) {
  let u;
  try { u = new URL(text(value)); } catch { return null; }
  if (u.username || u.password) return null;
  if (u.protocol === 'https:') return u;
  if (allowLoopback && u.protocol === 'http:' && LOOPBACK.has(u.hostname)) return u;
  return null;
}
const emailOk = (v) => /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/.test(text(v)) && text(v).length <= 254;
const providerList = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((p) => String(p).trim().toLowerCase()).filter(Boolean);

/**
 * Checks a parsed config. problems: what makes it unfit to ship (the packager refuses, the ship gate fails); warnings: worth fixing; missing: launch values not filled in yet.
 * `shipping` (default true) also refuses a local-stack address (http://127.0.0.1): that is a development setup, a customer's copy could never reach it.
 */
function validate(config, { shipping = true } = {}) {
  const problems = [], warnings = [], missing = [];
  const add = (field, message) => problems.push({ field, message });
  if (!config || typeof config !== 'object' || Array.isArray(config)) return { problems: [{ field: '(file)', message: 'cloud-config.json must be one JSON object.' }], warnings, missing, empty: true };
  const raw = JSON.stringify(config);
  for (const [name, value] of Object.entries(config)) {
    if (name.startsWith('_')) continue; // "_note" and friends: comments
    if (!KEYS.includes(name)) add(name, `"${name}" is not a public setting (allowed: ${KEYS.join(', ')}). Nothing else is ever shipped.`);
    else if (SECRET_KEY_NAME.test(name) && name !== 'anonKey') add(name, `"${name}" is named like a secret.`);
    void value;
  }
  const seen = new Set();
  for (const [pattern, what] of SECRET_PATTERNS) {
    const m = pattern.exec(raw);
    if (m && !seen.has(what)) { seen.add(what); add('(value)', `The file contains ${what}. Only public values belong in it; remove it and rotate that secret if it ever left your machine.`); }
  }
  for (const token of raw.match(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g) || []) {
    const payload = decodeJwt(token);
    if (!payload) continue;
    if (payload.role === 'service_role' || payload.role === 'supabase_admin' || payload.role === 'postgres') add('(value)', `The file contains a ${payload.role} key (it would give every customer full database access). Use the anon / publishable key.`);
  }
  for (const key of URL_KEYS) { // an address with credentials in it is a secret in disguise
    const v = text(config[key]);
    if (v && /^[a-z]+:\/\/[^/\s]*:[^/\s]*@/i.test(v)) add(key, `"${key}" has a user name and password inside the address.`);
  }

  const url = text(config.url), anon = text(config.anonKey);
  if (url || anon) {
    const u = publicUrl(url, { allowLoopback: !shipping });
    if (!url) add('url', 'url is missing (https://<project>.supabase.co).');
    else if (!u) add('url', `url must be an https address${shipping ? '' : ' (or http on this computer)'}: ${url}`);
    else if (u.hostname.includes(FORBIDDEN_PROJECT_REF)) add('url', 'url is the project of Acira Browser\'s own usage metrics. Acira Cloud needs its OWN project.');
    if (!anon) add('anonKey', 'anonKey is missing (the publishable / anon key).');
    else if (anon.startsWith('sb_publishable_')) { /* the new public key format */ }
    else {
      const payload = decodeJwt(anon);
      if (!payload) add('anonKey', 'anonKey is not a key Supabase issues (sb_publishable_... or a JWT with role "anon").');
      else if (payload.role !== 'anon') add('anonKey', `anonKey has role "${payload.role}": only the anon key may ship.`);
      else if (payload.ref && u && !u.hostname.startsWith(payload.ref + '.') && !LOOPBACK.has(u.hostname)) warnings.push({ field: 'anonKey', message: `anonKey belongs to project ${payload.ref}, url names ${u.hostname}.` });
    }
  }
  for (const key of URL_KEYS) {
    if (key === 'url') continue;
    const v = text(config[key]);
    if (v && !publicUrl(v, { allowLoopback: !shipping })) add(key, `${key} must be an https address: ${v.slice(0, 80)}`);
  }
  for (const key of URL_KEYS) {
    const v = text(config[key]);
    if (v && new RegExp(FORBIDDEN_PROJECT_REF).test(v)) add(key, `${key} names the project of Acira Browser's own usage metrics.`);
  }
  if (text(config.feedUrl) && /(^|\.)acirabrowser\.com($|\/)|AciraBrowserUpdates/i.test(text(config.feedUrl))) add('feedUrl', 'feedUrl is Acira Browser\'s own update host: the Acira Agentic app never asks it.');
  if (text(config.supportEmail) && !emailOk(config.supportEmail)) add('supportEmail', 'supportEmail is not an e-mail address.');
  if (config.authProviders !== undefined) {
    const bad = providerList(config.authProviders).filter((p) => !KNOWN_PROVIDERS.includes(p));
    if (bad.length) add('authProviders', `authProviders may list ${KNOWN_PROVIDERS.join(', ')}; not: ${bad.join(', ')}.`);
  }
  // The optional sign-in CAPTCHA: all three or none (a half configuration would send a token nobody can produce, or never ask for one that Supabase requires).
  const captchaGiven = ['captchaProvider', 'captchaSiteKey', 'captchaPageUrl'].filter((k) => text(config[k]));
  if (captchaGiven.length) {
    if (!CAPTCHA_PROVIDERS.includes(text(config.captchaProvider).toLowerCase())) add('captchaProvider', `captchaProvider must be ${CAPTCHA_PROVIDERS.join(' or ')}.`);
    if (!/^[0-9A-Za-z_-]{6,80}$/.test(text(config.captchaSiteKey))) add('captchaSiteKey', 'captchaSiteKey is the PUBLIC site key of your Turnstile / hCaptcha site (never the secret key).');
    if (!text(config.captchaPageUrl)) add('captchaPageUrl', 'captchaPageUrl is the https address of captcha.html on your site (the page that shows the check).');
  }
  for (const key of LAUNCH_KEYS) if (!text(config[key])) missing.push(key);
  if (!text(config.supportEmail) && !text(config.supportUrl)) missing.push('supportEmail or supportUrl');
  if (!text(config.feedUrl)) missing.push('feedUrl (or packaging/agent-feed.json)');
  if (!url) missing.push('url', 'anonKey');
  return { problems, warnings, missing, empty: !url && !anon };
}

/** One line per problem, for the packager and the ship gate. */
const describe = (result) => result.problems.map((p) => `${p.field}: ${p.message}`);

/**
 * What the running app may use: the known keys only, each value checked (https, e-mail shape), and NOTHING when the file fails validate() (it is then not trusted at all). Returns null for no
 * file / an unreadable one / an untrusted one, so the app shows the honest "accounts are not set up" state. `reason` says which, for the log.
 */
function load(file, { fsApi = fs, shipping = false } = {}) {
  let parsed;
  try { parsed = JSON.parse(fsApi.readFileSync(file, 'utf8')); } catch { return { config: null, reason: 'absent' }; }
  const result = validate(parsed, { shipping });
  if (result.problems.length) return { config: null, reason: 'untrusted', problems: describe(result) };
  const out = {};
  for (const key of KEYS) {
    const v = parsed[key];
    if (key === 'authProviders') { const list = providerList(v).filter((p) => KNOWN_PROVIDERS.includes(p)); if (list.length) out.authProviders = list; continue; }
    if (text(v)) out[key] = text(v);
  }
  return { config: out, reason: 'ok' };
}

/** What Settings > About shows: the legal, support and source addresses (only those that are valid https / e-mail), nothing about the cloud. */
function aboutLinks(config) {
  const c = config || {};
  const link = (key) => { const u = publicUrl(c[key]); return u ? u.toString() : null; };
  return {
    terms: link('legalTermsUrl'), privacy: link('legalPrivacyUrl'), refund: link('legalRefundUrl'),
    support: link('supportUrl'), supportEmail: emailOk(c.supportEmail) ? text(c.supportEmail) : null, source: link('sourceCodeUrl'),
  };
}

module.exports = { KEYS, LAUNCH_KEYS, URL_KEYS, KNOWN_PROVIDERS, CAPTCHA_PROVIDERS, FORBIDDEN_PROJECT_REF, SECRET_PATTERNS, validate, describe, load, aboutLinks, publicUrl, decodeJwt };
