'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Vault fill for the Acira agent (stream V). The only place where a saved login or card leaves the vault for a page on behalf of the
// agent, and the model never sees it:
//   model tool fill_saved_login/fill_saved_card -> dispatcher (Ask) -> BrowserHost.vault.fill -> THIS FILE
//   -> passwords.withUnlockedItem (Windows Hello, every use) -> CDP DOM.focus + Input.insertText in the field's own frame session.
// Never returned, logged, thrown or stored: the secret exists only inside `consume`. Errors carry fixed text, never a value.
//
// Wiring (desktop/agent/browser-host.cjs, stream F):
//   const vf = createVaultFill({passwords, getWindow, host:{acquireCdp, getTab, peekTab?}, hooks:{registerSecret, markWithheld, siteScope}, importer});
//   host.vault = {list: vf.list, fill: vf.fill};  host.imports = vf.imports;  IPC vault.meta -> vf.meta(profileId, {unlock});  import.csv -> vf.importCsv(profileId, req)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {parseExport} = require('../passwords/native-exports.cjs');
const qrLib = require('../passwords/totp-qr.cjs');
const {classify, normalizeOrigin, displayHost} = require('../passwords/origin-match.cjs');
const {registrableDomain} = require('./site-identity.cjs');
const {parseCsv, parseLogins, LIMITS: CSV_LIMITS} = require('../passwords/csv-agent.cjs');
const {VaultError} = require('../passwords/vault.cjs');
const totpLib = require('../passwords/totp.cjs');
const {createBridgeManager, createDefaultBridges} = require('./vault-bridges/manager.cjs');
const {BridgeError} = require('./vault-bridges/cli-base.cjs');
const {generate: generatePassword} = require('../passwords/generator.cjs');

const OWNER = 'acira-vault';
const MAX_BOXES = 8;                 // a code split over single-character boxes: at most this many fields
// A code about to expire is not typed: wait for the next window instead. EXEC5b: 20 s (was 4 s), capped at one period minus a second so a 30 s code is still usable at once after a window starts.
// Source: skyvern config.py `TOTP_MULTI_FIELD_MIN_REMAINING_SECONDS = 20` and handler.py 8481-8505 `min(20, interval - 1)` (AGPL-3.0). A site checks the code some seconds after it is typed
// (a slow page, a second field, a submit round trip): 4 s left was often too few.
const TOTP_MIN_VALID_MS = 20000;
const TOTP_RECENT_MAX = 64;
const TWO_STEP_MS = 90 * 1000;       // a username-only step (page 1 of a two-page sign-in) lets the password step reuse the Hello check for this long
const GENERATED_TTL_MS = 15 * 60 * 1000;
const OTP_INPUT_TYPES = new Set(['text', 'tel', 'number', 'password', '', 'search']);
const CMD_TIMEOUT_MS = 8000;
const SESSION_WAIT_MS = 1500;
const MAX_FIELDS = 5;
const AGENT_SESSION_WAIT_TICKS = 8; // up to 8 x 25 ms for the transport to replay the agent's frame sessions
const AGENT_SESSION_TICK_MS = 25;
const KEY_DELAY_MS = 4; // pause between typed keys: masks that reformat on a timer need a moment
const IMPORT_RELOCK_MS = 5 * 60 * 1000;
const LOGIN_MATCHES = new Set(['exact', 'upgrade']); // stricter than the browser's own fill, which also accepts 'site'
const LOGIN_PARTS = new Set(['username', 'password']);
const CARD_TOKEN = {card_number: 'cc-number', card_name: 'cc-name', card_exp: 'cc-exp', card_exp_month: 'cc-exp-month', card_exp_year: 'cc-exp-year'};
const LOGIN_TEXT_TYPES = new Set(['text', 'email', 'tel', '', 'search', 'url']);
const CARD_TEXT_TYPES = new Set(['text', 'tel', 'number', '', 'search']);

// ---------------------------------------------------------------------------------------------------------------------------------
// errors: fixed text only
// ---------------------------------------------------------------------------------------------------------------------------------
/** Extends VaultError because passwords.withUnlockedItem rethrows only VaultError/RequestError and hides everything else. */
class FillError extends VaultError {
  constructor(code, message, toolCode, retryable = false) {
    super(code, message);
    this.name = 'FillError';
    this.toolCode = toolCode || 'internal';
    this.retryable = retryable;
  }
}
const fail = (code, message, toolCode, retryable) => { throw new FillError(code, message, toolCode, retryable); };

const VERIFIER = process.platform === 'darwin' ? 'Touch ID or your Mac password' : process.platform === 'win32' ? 'Windows Hello' : 'Your system password'; /* what the person is asked with (passwords/gate.cjs platformVerifier): the name in the messages below */ const VERIFIER_MID = VERIFIER === 'Your system password' ? 'your system password' : VERIFIER; /* the same name inside a sentence */
const VERIFIER_CODE = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'system'; /* a fixed code for the panel and the step line, never a sentence */
/** Vault / Windows Hello codes (passwords/vault.cjs, gate.cjs) -> tool error codes and fixed messages. */
const VAULT_ERRORS = {
  // VAULT1 (C): a cancel and an unanswered prompt read differently, and neither is retried by the model on its own: it tries once more only if the person asks.
  cancelled: ['denied_by_user', `You canceled ${VERIFIER_MID}. Nothing was filled.`, false],
  failed: ['denied_by_user', `${VERIFIER} could not confirm it is you. Nothing was filled.`, false],
  timeout: ['timeout', `${VERIFIER} was not answered in time. Nothing was filled.`, false],
  unavailable: ['blocked_by_policy', 'Acira could not verify you on this PC, so the vault was not used.', false],
  busy: ['timeout', 'Another saved item is being used. Try again in a moment.', true],
  locked: ['target_changed', 'The page or the vault changed while waiting. Nothing was filled.', false],
  conflict: ['target_changed', 'The saved item changed. List the saved items again.', false],
  'expired-card': ['blocked_by_policy', 'That saved card has expired.', false],
  missing: ['element_not_found', 'That saved item no longer exists.', false],
  closed: ['internal', 'The vault is closing.', false],
  'agent-off': ['blocked_by_policy', 'Your AI is switched off in Settings, so saved passwords were not used.', false],
};

function toToolErr(error, {wrote = false, signal} = {}) {
  const delivery = wrote ? 'unknown' : 'not_sent';
  if (signal && signal.aborted) return {ok: false, delivery, code: 'cancelled', message: 'Stopped. Nothing more was filled.', retryable: false};
  if (error instanceof FillError) return {ok: false, delivery, code: error.toolCode, message: error.message, retryable: error.retryable};
  const known = error && VAULT_ERRORS[error.code];
  // VAULT1 (C): the two ways the OS check ends without a fill carry a fixed content-free code, so the chat can word them in the person's language (os_verify:<cancelled|timeout>:<windows|mac|system>)
  if (known) return {ok: false, delivery, code: known[0], message: known[1], retryable: known[2], ...(error.code === 'cancelled' || error.code === 'timeout' ? {diagnostic: `os_verify:${error.code}:${VERIFIER_CODE}`} : {})};
  return {ok: false, delivery, code: 'internal', message: 'The vault could not complete the fill.', retryable: false};
}

// ---------------------------------------------------------------------------------------------------------------------------------
// masking (kept identical to packages/agent-core/src/vault/mask.ts; a test compares them)
// ---------------------------------------------------------------------------------------------------------------------------------
function maskUsername(username) {
  const value = String(username == null ? '' : username).trim();
  if (!value) return '';
  const at = value.lastIndexOf('@');
  if (at > 0 && at < value.length - 1) {
    const local = value.slice(0, at);
    return `${local.slice(0, local.length <= 3 ? 1 : 3)}...@${value.slice(at + 1)}`;
  }
  return `${value.slice(0, value.length <= 3 ? 1 : 2)}...`;
}
const BRANDS = {visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', jcb: 'JCB', diners: 'Diners Club', unionpay: 'UnionPay'};
const brandName = network => BRANDS[String(network || '').toLowerCase()] || 'Card';
// hasTotp / nickname are added only when present, so an item without them keeps its exact earlier shape.
const cleanNickname = text => String(text == null ? '' : text).replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, '').trim().replace(/\d(?:[ -]?\d){7,}/g, '').trim().slice(0, 40); // a run of 8+ digits looks like a card number: never shown
const loginMeta = row => ({itemId: row.id, revision: row.revision, kind: 'login', origin: row.origin, usernameMasked: maskUsername(row.username), ...(cleanNickname(row.nickname) ? {nickname: cleanNickname(row.nickname)} : {}), ...(row.hasTotp ? {hasTotp: true} : {}), ...(row.historyCount ? {historyCount: row.historyCount} : {})});
const cardMeta = row => ({itemId: row.id, revision: row.revision, kind: 'card', last4: String(row.last4 || '').replace(/\D/g, '').slice(-4), brand: brandName(row.network), expired: Boolean(row.expired), ...(cleanNickname(row.nickname) ? {nickname: cleanNickname(row.nickname)} : {})});
/**
 * Two saved logins for one site whose masked names are the same ("joh...@x.com" twice) get a short extra: the day each was added and a number. Only those
 * rows change, so the usual listing is untouched. The model still never sees a full username.
 */
function disambiguate(rows) {
  const groups = new Map();
  for (const row of rows) { const key = `${row.meta.origin}\n${row.meta.usernameMasked}`; (groups.get(key) || groups.set(key, []).get(key)).push(row); }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    group.forEach((row, i) => { row.meta.addedOn = row.createdAt ? new Date(row.createdAt).toISOString().slice(0, 10) : undefined; row.meta.number = i + 1; if (row.meta.addedOn === undefined) delete row.meta.addedOn; });
  }
  return rows.map(row => row.meta);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// in-page helpers (strings run through Runtime.callFunctionOn; they read attributes and compare, nothing leaves the page)
// ---------------------------------------------------------------------------------------------------------------------------------
const PROBE_FN = `function(){try{
 var el=this,tag=(el.tagName||'').toLowerCase();
 var a=function(n){return (el.getAttribute&&el.getAttribute(n))||''};
 var doc=el.ownerDocument,win=doc&&doc.defaultView,top=false;try{top=win===win.top}catch(e){}
 var r=el.getBoundingClientRect?el.getBoundingClientRect():{width:0,height:0};
 var lab='';try{if(el.labels&&el.labels.length)lab=Array.prototype.map.call(el.labels,function(l){return l.textContent||''}).join(' ');
  var lb=a('aria-labelledby');if(lb)lb.split(/\\s+/).forEach(function(id){var n=doc.getElementById(id);if(n)lab+=' '+(n.textContent||'')})}catch(e){}
 var cut=function(s){return String(s||'').slice(0,80)};
 return {conn:!!el.isConnected,tag:tag,type:(a('type')||el.type||'').toLowerCase(),ac:a('autocomplete').toLowerCase(),top:top,
  href:String((doc&&doc.location&&doc.location.href)||''),ro:!!el.readOnly,dis:!!el.disabled,
  ml:(typeof el.maxLength==='number'?el.maxLength:-1),ph:a('placeholder').slice(0,40),vis:r.width>0&&r.height>0,
  aria:cut(a('aria-label')),nm:cut(a('name')),id:cut(el.id),title:cut(a('title')),label:cut(lab.replace(/\\s+/g,' ').trim()),
  dt:cut(a('data-fieldtype')||a('data-cse')||a('data-field')||a('data-braintree-name')),im:a('inputmode').toLowerCase(),
  fa:(function(){try{return el.form&&typeof el.form.action==='string'?el.form.action.slice(0,300):''}catch(e){return ''}})(),
  fp:(function(){try{var f=el.form;if(f)return !!f.querySelector('input[type=password]');return !!(doc&&doc.querySelector('input[type=password]'))}catch(e){return false}})()};
}catch(e){return {err:true}}}`;
// How many characters the field holds (the marker lets a test page recognise it). An empty field is not "cleared" with Backspace: in a split code, Backspace on an empty box jumps to the previous one.
const LENGTH_FN = `function(){/*len*/try{return String(this.value==null?'':this.value).length}catch(e){return -1}}`;
// The security-code handoff only ever asks HOW MANY characters the field holds and whether it still has focus: never the value.
const CSC_STATE_FN = `function(){/*csc*/try{var d=this.ownerDocument;return {len:String(this.value==null?'':this.value).length,focused:d.activeElement===this&&d.hasFocus()}}catch(e){return {len:-1,focused:false}}}`;
const SELECT_ALL_FN =`function(){try{if(this.select)this.select();return true}catch(e){return false}}`;
const VERIFY_FN = `function(want){try{var v=String(this.value==null?'':this.value);
 var d=function(s){return String(s).replace(/\\D/g,'')};
 return {len:v.length,eq:v===want,eqd:d(v)===d(want)&&d(want).length>0,eqi:v.trim().toLowerCase()===String(want).trim().toLowerCase()}}catch(e){return {len:-1}}}`;
const SELECT_OPTION_FN = `function(w){try{var n=w.n,y=w.kind==='year';
 var m=function(s){var t=String(s).replace(/[^0-9]/g,' ').trim().split(/\\s+/)[0];var v=parseInt(t,10);if(isNaN(v))return false;return y?(v===n||v===n%100):v===n};
 for(var i=0;i<this.options.length;i++){var o=this.options[i];if(m(o.value)||m(o.text)){this.selectedIndex=i;
  this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}));return true}}return false}catch(e){return false}}`;

const pad2 = n => String(n).padStart(2, '0');
/** Expiry text for the field, from what the page says about it (maxlength, placeholder). Digits only compare equal on verify. */
function formatExp(part, info, month, year) {
  const ph = String(info.ph || '').toLowerCase();
  if (part === 'card_exp_month') return pad2(month);
  if (part === 'card_exp_year') return info.ml === 2 || (/yy/.test(ph) && !/yyyy/.test(ph)) ? pad2(year % 100) : String(year);
  if (/yyyy/.test(ph)) return `${pad2(month)}/${year}`;
  if (info.ml === 4) return `${pad2(month)}${pad2(year % 100)}`;
  if (info.ml === 7 || /mm\s+\/\s+yy/.test(ph)) return `${pad2(month)} / ${pad2(year % 100)}`;
  return `${pad2(month)}/${pad2(year % 100)}`;
}
const grouped = number => number.replace(/(\d{4})(?=\d)/g, '$1 ');

// ---------------------------------------------------------------------------------------------------------------------------------
// Which card field is this? Mirror of packages/agent-core/src/vault/card-fields.ts (the same vectors run through both in tests).
// autocomplete cc-* is authoritative; hosted payment fields (Adyen, Braintree, ...) often lack it but name themselves (aria-label "Card number",
// name "credit-card-number", data-fieldtype "encryptedExpiryDate"). Disagreeing hints mean "ambiguous" and the field is refused; a security code
// (cvv, cvc: the card security code) is never filled whatever was asked; gift / loyalty / voucher / bank-account style fields are not payment-card fields.
// ---------------------------------------------------------------------------------------------------------------------------------
const AUTOCOMPLETE_PART = {'cc-number': 'card_number', 'cc-name': 'card_name', 'cc-exp': 'card_exp', 'cc-exp-month': 'card_exp_month', 'cc-exp-year': 'card_exp_year', 'cc-csc': 'csc'};
const NOT_A_CARD = /gift|loyalty|reward|membership|voucher|coupon|promo|iban|routing|sortcode|accountnumber|bankaccount|zip|postal/;
const isExcludedText = text => { const t = wordsOf(text); return t.length > 0 && NOT_A_CARD.test(t.join('')); };
const wordsOf = text => String(text == null ? '' : text).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
function partFromText(text) {
  const t = wordsOf(text);
  if (!t.length) return null;
  const set = new Set(t), joined = t.join('');
  const has = (...words) => words.some(w => set.has(w));
  if (has('cvv', 'cvc', 'csc', 'cvn', 'cvv2', 'cvc2') || /securitycode|securitynumber|verificationcode|verificationvalue|cardcode|cardverification/.test(joined)) return 'csc';
  if (NOT_A_CARD.test(joined)) return null;
  if (has('mm') && has('yy', 'yyyy')) return 'card_exp';
  if (/expir|expdate|validthru|validuntil/.test(joined) || has('exp')) {
    if (has('month') || /(exp|expiry|expiration)month/.test(joined)) return 'card_exp_month';
    if (has('year') || /(exp|expiry|expiration)year/.test(joined)) return 'card_exp_year';
    return 'card_exp';
  }
  if (/cardholder|nameoncard|ccname|cardname|holdername|nameoncreditcard/.test(joined) || (has('name') && has('card'))) return 'card_name';
  if (/cardnumber|ccnumber|ccnum|creditcardnumber|debitcardnumber|cardnum|cardno/.test(joined) || has('pan') || (has('number') && has('card', 'credit', 'debit', 'payment'))) return 'card_number';
  if (has('mm') && !has('yy', 'yyyy')) return 'card_exp_month';
  if (has('yy', 'yyyy') && !has('mm')) return 'card_exp_year';
  return null;
}
function classifyCardField({autocomplete, texts}) {
  const ac = String(autocomplete || '').toLowerCase().split(/\s+/).filter(Boolean);
  const acPart = ac.map(t => AUTOCOMPLETE_PART[t]).find(Boolean) || null;
  const otherCc = ac.some(t => t.startsWith('cc-')) && !acPart;
  const found = new Set();
  let excluded = false;
  for (const text of texts) { const p = partFromText(text); if (p) found.add(p); else if (isExcludedText(text)) excluded = true; }
  if (found.has('csc') || acPart === 'csc') return {part: 'csc', how: acPart ? 'autocomplete' : 'hints'};
  if (otherCc) return {part: null, ambiguous: true};
  if (excluded) return acPart ? {part: null, ambiguous: true} : {part: null, excluded: true};
  if (acPart) { for (const p of found) if (p !== acPart) return {part: null, ambiguous: true}; return {part: acPart, how: 'autocomplete'}; }
  if (found.size === 1) return {part: [...found][0], how: 'hints'};
  return {part: null, ambiguous: found.size > 1};
}
/** All number/expiry fields in the same frame origin as the number; the name may also sit in the top page. */
function frameOriginProblem(origins, topOrigin) {
  const number = origins.card_number;
  if (!number) return 'The card number field has no known frame.';
  for (const part of ['card_exp', 'card_exp_month', 'card_exp_year']) if (origins[part] !== undefined && origins[part] !== number) return 'The card number and the expiry are in frames from different sites. Nothing was filled.';
  const name = origins.card_name;
  if (name !== undefined && name !== number && name !== topOrigin) return 'The name field is in a frame from another site than the card number. Nothing was filled.';
  return null;
}
const hintsOf = info => [info.aria, info.ph, info.nm, info.id, info.title, info.label, info.dt];

// ---------------------------------------------------------------------------------------------------------------------------------
// Which field takes a one-time code? The page's own markers decide, never the model's say-so (a code goes only where a code is asked for).
//   autocomplete="one-time-code"; otp/totp/2fa/mfa/authenticator words in name/id/aria/placeholder/label; "code" next to verification/security/auth...;
//   a single numeric 6-8 box named "code"; or a split code: several maxlength=1 numeric boxes, one per digit. Card, password and username fields never qualify.
// Mirrors cdp/target-facts.ts classifyField on the agent side; this one reads the live element right before typing.
// ---------------------------------------------------------------------------------------------------------------------------------
const OTP_WORDS = new Set(['otp', 'totp', 'hotp', '2fa', 'mfa', 'tfa', 'authenticator', 'passcode']);
const OTP_CODE_COMPANIONS = new Set(['verification', 'verify', 'security', 'auth', 'authentication', 'sms', 'login', 'confirmation', 'confirm', 'onetime', 'one', 'time', 'twostep', 'token']);
const OTP_BOX_WORDS = new Set(['otp', 'code', 'digit', 'pin', 'verification', 'char', 'character', 'number']);
function otpFieldKind(info, boxCount) {
  const ac = String(info.ac || '').split(/\s+/).filter(Boolean);
  if (ac.some(t => t.startsWith('cc-') || t === 'current-password' || t === 'new-password' || t === 'username' || t === 'email')) return null;
  const words = new Set(hintsOf(info).flatMap(wordsOf));
  if (words.has('cvv') || words.has('cvc') || words.has('csc') || words.has('card') || words.has('password') && !words.has('onetime') && !ac.includes('one-time-code')) return null;
  if (ac.includes('one-time-code')) return 'otp';
  for (const w of OTP_WORDS) if (words.has(w)) return 'otp';
  if (words.has('code') && [...OTP_CODE_COMPANIONS].some(w => words.has(w))) return 'otp';
  const numeric = info.im === 'numeric' || info.im === 'decimal' || info.type === 'tel' || info.type === 'number';
  if (numeric && words.has('code') && info.ml >= 4 && info.ml <= 10) return 'otp';
  if (boxCount > 1 && info.ml === 1 && (numeric || [...OTP_BOX_WORDS].some(w => words.has(w)))) return 'box';
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Which field takes the saved USERNAME / e-mail? (NEW-B) Only the box of a sign-in form, never a comment, search or newsletter box on the same site: the full saved address is
// personal data and a username-only fill has no password field next to it to prove it is a login form. The page's own markers decide, never the model's say-so:
//   autocomplete="username" / "email"; a name / id / label / placeholder that says user / login / sign in / identifier / account; or an e-mail-looking box (type=email, "email")
//   inside a form that also holds a password field (or, with no <form>, on a page that has one). Search / comment / message / newsletter words always refuse.
// Mirrors usernameLooksRight in vault/tools.ts on the agent side (which cannot see the form's password field); this one reads the live element right before typing.
// ---------------------------------------------------------------------------------------------------------------------------------
const USER_ONLY_TYPES = new Set(['text', 'email', 'tel', '']);
const USER_LOGIN_WORDS = new Set(['user', 'username', 'userid', 'login', 'logon', 'signin', 'identifier', 'loginfmt', 'account', 'handle']);
const USER_EMAIL_WORDS = new Set(['email', 'mail']);
const USER_NOT_WORDS = new Set(['search', 'searchbox', 'query', 'q', 's', 'comment', 'comments', 'message', 'msg', 'reply', 'review', 'feedback', 'newsletter', 'subscribe', 'subscription', 'coupon', 'promo', 'voucher', 'gift', 'captcha', 'chat', 'post', 'tweet', 'bio', 'description', 'note', 'notes', 'subject']);
function usernameFieldKind(info) {
  const ac = String(info.ac || '').split(/\s+/).filter(Boolean);
  if (!USER_ONLY_TYPES.has(info.type)) return {ok: false, why: 'type'};
  if (ac.some(t => t.startsWith('cc-') || t === 'one-time-code' || t === 'current-password' || t === 'new-password' || t === 'search')) return {ok: false, why: 'autocomplete'};
  const words = new Set(hintsOf(info).flatMap(wordsOf));
  if ([...USER_NOT_WORDS].some(w => words.has(w))) return {ok: false, why: 'words'};
  if (ac.includes('username') || ac.includes('email')) return {ok: true};
  if ([...USER_LOGIN_WORDS].some(w => words.has(w)) || (words.has('in') && (words.has('sign') || words.has('log')))) return {ok: true};
  const emailish = info.type === 'email' || [...USER_EMAIL_WORDS].some(w => words.has(w));
  if (emailish && info.fp === true) return {ok: true};
  return {ok: false, why: 'context'};
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The least time (ms) a time-based code must still be valid for before it is typed: 20 s, but never more than period - 1 s (skyvern handler.py 8481). */
function totpMinValidMs(periodSeconds) {
  const p = Number(periodSeconds);
  const cap = Number.isFinite(p) && p > 1 ? (p - 1) * 1000 : TOTP_MIN_VALID_MS;
  return Math.max(0, Math.min(TOTP_MIN_VALID_MS, cap));
}

/**
 * EXEC5b item 8: freshness of a time-based code, for the vault only.
 *  - a code with less than totpMinValidMs left waits for the next window (the wait is `wait(ms)`: aborted by Stop like any fill);
 *  - a code that was ALREADY typed for this item and page in this window and is asked for again was not accepted (the site rejected it, or nothing submitted it): the vault waits for the next
 *    window instead of retyping the same code (skyvern handler.py 8507-8523: remember the rejected code's hash, wait for a later window, never retype it).
 * Only a salted hash of a typed code and its window end are kept, in memory; a code is never logged, returned or stored. `now`, `wait` and the generator are injectable for tests.
 */
function createTotpFreshness({now = Date.now, wait = delay, generate = totpLib.generate} = {}) {
  const typed = new Map();
  const salt = crypto.randomBytes(16);
  const hashOf = code => crypto.createHash('sha256').update(salt).update(String(code)).digest('hex');
  return async function freshTotp(key, totp) {
    let made = generate(totp, now());
    const min = totpMinValidMs(totp && totp.period);
    for (let i = 0; i < 3; i++) {
      const prev = typed.get(key);
      const retype = Boolean(prev) && prev.until > now() && prev.hash === hashOf(made.code);
      if (made.validForMs >= min && !retype) break;
      await wait(made.validForMs + 300);
      made = generate(totp, now());
    }
    typed.set(key, {hash: hashOf(made.code), until: now() + made.validForMs});
    if (typed.size > TOTP_RECENT_MAX) typed.delete(typed.keys().next().value);
    return made;
  };
}
/**
 * VAULT1: what the browser's own check (passwords.withUnlockedItem) did for ONE fill, learned without touching it. The service calls `current()` once before it asks the gate and once right
 * after the gate answered; it awaits the gate only for a fresh check, so a reused check (page 2 of a two-page sign-in) reaches the second call in the same tick. A microtask queued at the
 * first call therefore runs before the second call exactly when a fresh check is pending: that is the moment the person is waiting for the OS prompt (`announce(true)`), and the second call
 * (or the end of the use, or an error, or Stop) is the moment that wait is over (`announce(false)`). Nothing here reads a secret, changes the gate or weakens a check: `current` is passed on as it is.
 * `method()` answers only what was observed: `fresh` for an awaited gate, 'two_step' for a reused one that was asked for, 'unknown' for anything else (never a guess).
 */
function watchVerification({current, reuseAsked, announce}) {
  let calls = 0, awaited = false, consumed = false;
  const wrapped = () => {
    calls += 1;
    if (calls === 1) {
      Promise.resolve().then(() => { if (calls === 1 && !consumed) { awaited = true; announce(true); } });
    } else if (calls === 2) announce(false);
    return current();
  };
  return {
    current: wrapped,
    consumed() { consumed = true; announce(false); },
    end() { announce(false); },
    method(fresh) {
      if (!consumed || calls < 2) return 'unknown';
      if (awaited) return fresh;
      return reuseAsked ? 'two_step' : 'unknown';
    },
  };
}
/** The status hook and the taskbar flash of one fill: `on` once, `off` once, in that order, whatever happens in between. */
function makeAnnouncer({getWindow, notes}) {
  let showing = false, flashed = null;
  const flash = (w, on) => { try { if (w && typeof w.flashFrame === 'function' && !(typeof w.isDestroyed === 'function' && w.isDestroyed())) w.flashFrame(on); } catch { /* a taskbar hint never changes the fill */ } };
  return on => {
    if (on === showing) return;
    showing = on;
    if (on) { try { flashed = getWindow(); } catch { flashed = null; } flash(flashed, true); } else { flash(flashed, false); flashed = null; } // flashFrame only: never focus(), show() or moveTop()
    if (notes && typeof notes.verifying === 'function') { try { notes.verifying(on, {verifier: VERIFIER_CODE}); } catch { /* a status hook never changes the fill */ } }
  };
}
function withTimeout(promise, ms, label) {
  let timer;
  promise.catch?.(() => {});
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timeout: ${label}`)), ms); })]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------------------------------------------------------------------
function createVaultFill({passwords, getWindow = () => null, host, hooks = {}, importer = null, now = Date.now, timers = {setTimeout, clearTimeout}, listWithoutPrompt = process.env.ACIRA_VAULT_LIST_PROMPT !== '1', downloadsDir = null, qr = null, bridges: bridgesOption, mailCode = null, mailLink = null, packaged}) {
  if (!passwords || typeof passwords.withUnlockedItem !== 'function') throw new Error('createVaultFill needs the passwords service.');
  if (!host || typeof host.acquireCdp !== 'function' || typeof host.getTab !== 'function') throw new Error('createVaultFill needs host.acquireCdp and host.getTab.');
  // Connected password managers (1Password, Bitwarden, KeePassXC, ...). `bridges: null` switches them off (tests); a manager can be passed in. Created here, early in main, so a
  // Bitwarden session key in the environment is moved into memory before other child processes start. Creating a bridge runs nothing.
  const bridges = bridgesOption === null || process.env.ACIRA_VAULT_BRIDGES === '0' ? null : bridgesOption || createBridgeManager({bridges: createDefaultBridges({env: process.env})});
  let csvPending = null; // {token, unlockedByUs, timer} for the dialog-based CSV import
  const win = () => { try { return getWindow() || null; } catch { return null; } };
  /**
   * The real passwords service. The composition may hand over a Proxy that forwards METHOD calls only (agent-main.cjs): property reads such as
   * `vault`, `locked` and `enabled` then come back as functions, so the real service is taken from the host's active adapter when needed.
   */
  // W-SYNC3: the vault is the agent's only while the agent is ON. A service that says its agent layer is off is never handed to a tool (the adapter's guarded door throws first; this is the second line).
  const agentOff = () => fail('agent-off', 'Your AI is switched off in Settings, so saved passwords were not used.', 'blocked_by_policy');
  const svc = () => {
    if (passwords.vault && typeof passwords.vault === 'object') return passwords.agentLayer === false ? agentOff() : passwords;
    let real = null, off = false;
    try {
      const adapter = typeof host.activeAdapter === 'function' ? host.activeAdapter() : null;
      real = adapter && typeof adapter.passwords === 'function' ? adapter.passwords() : null;
    } catch (error) { real = null; off = Boolean(error && error.code === 'agent-off'); }
    if (off) return agentOff();
    if (real && real.vault && typeof real.vault === 'object') return real.agentLayer === false ? agentOff() : real;
    return fail('unavailable', 'The saved passwords are not available right now.', 'blocked_by_policy');
  };

  // --- capture withhold (same semantics as agent-core src/vault/withhold.ts; hooks.markWithheld mirrors the mark into the core's registry) ----
  const withheld = new Map(); // tabId -> {documentId, url, runId, at}
  const stripFragment = url => { const text = String(url || ''); const i = text.indexOf('#'); return i < 0 ? text : text.slice(0, i); };
  function markWithheld(info) {
    if (withheld.size >= 500 && !withheld.has(info.tabId)) { const oldest = [...withheld.entries()].sort((a, b) => a[1].at - b[1].at)[0]; if (oldest) withheld.delete(oldest[0]); }
    withheld.set(info.tabId, {documentId: info.documentId, url: info.url ? stripFragment(info.url) : undefined, runId: info.runId, at: now()});
    if (typeof hooks.markWithheld === 'function') { try { hooks.markWithheld(info); } catch { /* the core's registry must not break the fill */ } }
  }
  /** True while frames of this tab must not be kept or shown. `current` ({documentId?, url?}) or host.peekTab ends it at the next navigation. */
  function isCaptureWithheld(tabId, current) {
    const mark = withheld.get(tabId);
    if (!mark) return false;
    let seen = current;
    if (!seen && typeof host.peekTab === 'function') { try { const tab = host.peekTab(tabId); seen = tab ? {url: tab.url} : undefined; } catch { seen = undefined; } }
    if (seen) {
      // With a document id on both sides the document decides: a single-page app that changes its URL (pushState) is still the same document, so the filled
      // values can still be on screen and the withhold stays. Only a caller that knows no document id falls back to the URL (fragment ignored).
      if (seen.documentId && mark.documentId) {
        if (seen.documentId !== mark.documentId) { withheld.delete(tabId); return false; }
        return true;
      }
      if (seen.url && mark.url && stripFragment(seen.url) !== mark.url) { withheld.delete(tabId); return false; }
    }
    return true;
  }
  const offTabClosed = typeof host.onTabClosed === 'function' ? host.onTabClosed(tabId => { withheld.delete(tabId); }) : null;

  // --- listing -------------------------------------------------------------------------------------------------------------
  /** Opens the vault for a listing when it is locked (one Windows Hello "unlock" prompt); the caller locks it again. */
  async function openForListing(profileId) {
    const service = svc();
    if (service.enabled === false) fail('disabled', 'Saved passwords are switched off in Acira settings.', 'blocked_by_policy');
    if (!service.locked) return {unlockedByUs: false};
    const result = await service.handle({type: 'passwords.unlock'}, {profileId, window: win(), privateMode: false, current: () => true});
    const body = result && result.passwords;
    if (body && body.private) fail('private', 'Saved passwords are not available in a private window.', 'blocked_by_policy');
    if (body && body.denied) throw new VaultError(body.denied.code || 'failed', `${VERIFIER} did not unlock the vault.`);
    if (!body || body.unlocked !== true) throw new VaultError((body && body.error && body.error.code) || 'unavailable', 'The vault could not be opened.');
    return {unlockedByUs: true};
  }

  function collect(profileId) {
    const vault = svc().vault;
    const logins = vault.list(profileId).map(row => {
      const md = vault.itemMetadata(profileId, row.id);
      return {raw: row, meta: loginMeta({id: row.id, revision: md.itemRef.revision, origin: row.origin, username: row.username, nickname: row.nickname, hasTotp: row.hasTotp, historyCount: row.historyCount}), createdAt: row.createdAt};
    });
    disambiguate(logins);
    const cards = vault.cards(profileId).map(row => cardMeta({id: row.id, revision: row.revision, network: row.network, last4: row.last4, expired: row.expired, nickname: row.nickname}));
    return {logins, cards};
  }

  /**
   * Masked login metadata for ONE site without a Windows Hello prompt, or null when that is not possible right now (the caller then takes the
   * normal unlock path). Why this is safe to offer: the per-use gate is untouched (every fill still asks Windows Hello, fresh, in
   * passwords.withUnlockedItem); this only tells the model "there is a saved login for the site you are already on, ran...@gmail.com", never
   * another site, never a card, never a secret. Mechanics: the vault's "unlocked" flag is a software switch (the DPAPI key needs no prompt), so
   * unlock -> read -> lock happens synchronously (nothing else can run in between) and only while the vault is locked and no one-item use is in
   * progress (service.locked would be true during a use, vault.locked false): the in-flight use is never disturbed. A passwords service that
   * offers `peekLogins(profileId, origin)` (REQUEST in V.md) is preferred over reaching into the vault. Off with ACIRA_VAULT_LIST_PROMPT=1.
   */
  function quickLogins(profileId, origin) {
    if (!listWithoutPrompt || !origin) return null;
    const service = svc();
    if (service.enabled === false) fail('disabled', 'Saved passwords are switched off in Acira settings.', 'blocked_by_policy');
    const exactOrUpgrade = (savedOrigin) => LOGIN_MATCHES.has(classify(savedOrigin, origin));
    if (typeof service.peekLogins === 'function') {
      try {
        const rows = service.peekLogins(profileId, origin);
        if (Array.isArray(rows)) {
          return disambiguate(rows.filter(r => exactOrUpgrade(r.origin)).map(r => ({
            meta: {itemId: r.id, revision: r.revision, kind: 'login', origin: r.origin, usernameMasked: typeof r.usernameMasked === 'string' ? r.usernameMasked : maskUsername(r.username), ...(cleanNickname(r.nickname) ? {nickname: cleanNickname(r.nickname)} : {}), ...(r.hasTotp ? {hasTotp: true} : {})},
            createdAt: r.createdAt,
          })));
        }
      } catch { /* fall back to the unlock path */ }
      return null;
    }
    const vault = service.vault;
    if (vault.locked === false) {
      // Already open (the person unlocked it): read it as is. During a one-item use the service reports locked while the vault is open: leave it alone.
      if (service.locked === true) return null;
      try { return collect(profileId).logins.filter(l => exactOrUpgrade(l.raw.origin)).map(l => l.meta); } catch { return null; }
    }
    if (vault.locked !== true || service.locked !== true) return null;
    let opened = false;
    try {
      vault.unlock(); opened = true;
      return collect(profileId).logins.filter(l => exactOrUpgrade(l.raw.origin)).map(l => l.meta);
    } catch { return null; } finally {
      if (opened) { try { vault.lock(); } catch { /* the vault stays as it was: locked */ } }
    }
  }

  /**
   * R101 SEC3 (confidentiality labels, agent-main -> site-labels.cjs): does the saved-login store hold ANY login for this registrable site (any subdomain)? A BOOLEAN only: no row, name, count or
   * address leaves this function. `true` / `false`, or `undefined` = it cannot be said right now (locked and not readable without a prompt, switched off, a connected manager that failed, a
   * read error): the label layer treats undefined as "not proven" (a page is only public when the answer is a plain `false`). Same quiet read as quickLogins (the per-use gate is untouched).
   */
  async function hasSavedLoginForSite(profileId, site, pageOrigin) {
    if (!site || typeof site !== 'string') return undefined;
    const sameSite = (savedOrigin) => { try { return registrableDomain(new URL(savedOrigin).hostname) === site; } catch { return true; /* cannot be parsed: it might be this site */ } };
    try {
      if (bridges && bridges.hasConnected() && pageOrigin) {
        let found;
        try { found = await bridges.findForOrigin(pageOrigin); } catch { return undefined; }
        if (found && Array.isArray(found.items) && found.items.length > 0) return true;
      }
      const service = svc();
      if (service.enabled === false) return undefined;
      const vault = service.vault;
      if (!vault || typeof vault.list !== 'function') return undefined;
      const any = () => vault.list(profileId).some(row => sameSite(row && row.origin));
      if (vault.locked === false) return service.locked === true ? undefined : any();
      if (!listWithoutPrompt || vault.locked !== true || service.locked !== true) return undefined;
      let opened = false;
      try { vault.unlock(); opened = true; return any(); } finally { if (opened) { try { vault.lock(); } catch { /* the vault stays as it was: locked */ } } }
    } catch { return undefined; }
  }

  /** BrowserHost.vault.list: masked metadata for the profile; `origin` keeps only the logins that site may use (exact, http->https, same site). */
  async function list(profileId, origin) {
    const own = await listOwn(profileId, origin);
    if (!origin || !bridges || !bridges.hasConnected()) return own;
    // Rows from connected password managers: MASKED only, an opaque handle as the item id, a source label, the exact site only. A manager that fails is skipped (fixed text, never fatal).
    let found = [];
    try { found = (await bridges.findForOrigin(origin)).items; } catch { found = []; }
    const extra = found.map(i => ({itemId: i.handle, revision: 1, kind: 'login', origin: i.origin, usernameMasked: i.usernameMasked, source: i.source, ...(i.hasTotp ? {hasTotp: true} : {})}));
    return [...own, ...extra];
  }

  async function listOwn(profileId, origin) {
    const quick = quickLogins(profileId, origin);
    if (quick) return quick;
    const {unlockedByUs} = await openForListing(profileId);
    try {
      const {logins, cards} = collect(profileId);
      let chosen = logins;
      if (origin) {
        const rank = {exact: 0, upgrade: 1, site: 2};
        chosen = logins
          .map(l => ({l, kind: classify(l.raw.origin, origin)}))
          .filter(x => x.kind)
          .sort((a, b) => rank[a.kind] - rank[b.kind])
          .map(x => x.l);
      }
      return [...chosen.map(l => l.meta), ...(origin ? [] : cards)];
    } finally {
      if (unlockedByUs) await svc().lock();
    }
  }

  /** IPC vault.meta (panel Settings): counts and masked items. Without `unlock` a locked vault answers {locked:true} and nothing else. */
  async function meta(profileId, {unlock = false} = {}) {
    const service = svc();
    const enabled = service.enabled !== false;
    const status = service.vault.status(profileId);
    const base = {enabled, helloEveryTime: true, available: status.available !== false};
    if (!enabled) return {...base, locked: true, items: [], counts: {logins: 0, cards: 0}};
    if (status.locked === true && !unlock) return {...base, locked: true, items: [], counts: null};
    const {unlockedByUs} = await openForListing(profileId);
    try {
      const {logins, cards} = collect(profileId);
      return {...base, locked: false, items: [...logins.map(l => l.meta), ...cards], counts: {logins: logins.length, cards: cards.length}};
    } finally {
      if (unlockedByUs) await svc().lock();
    }
  }

  // --- fill ----------------------------------------------------------------------------------------------------------------
  /**
   * What a fill request may ask for. One of:
   *   login     username and/or password of ONE saved login (a username-only call is page 1 of a two-page sign-in)
   *   totp      the current 2FA code of ONE saved login, typed into 1 field or one box per digit (parts all 'totp')
   *   card      a saved card (number required; the security code is never filled)
   *   generate  a fresh password the shell makes up and types into the new-password (+ confirm) fields (parts all 'new_password'); no saved item
   *   save      op:'save_generated': put the generated password in the vault after the sign-up worked (no fields)
   */
  function validate(req) {
    if (!req || typeof req !== 'object') fail('invalid', 'The fill request is not valid.', 'invalid_args');
    const {runId, tabId, profileId, itemId, revision, fields} = req;
    if (typeof runId !== 'string' || !runId || typeof tabId !== 'string' || !tabId || typeof profileId !== 'string' || !profileId) fail('invalid', 'The fill request is not valid.', 'invalid_args');
    const display = typeof req.display === 'string' ? req.display.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140) : '';
    if (req.op === 'security_code_focus' || req.op === 'security_code_status') {
      if (!Array.isArray(fields) || fields.length !== 1 || !fields[0] || fields[0].part !== 'csc' || !fields[0].target || !Number.isInteger(fields[0].target.backendNodeId)) fail('invalid', 'The security code request is not valid.', 'invalid_args');
      return {runId, tabId, profileId, kind: 'csc', op: req.op, display, fields};
    }
    if (req.op === 'open_mail_link') {
      // Magic links: the vault reads the sign-in LINK the site e-mailed the person and opens it in this tab. The request names only WHEN the page asked and the page's own words; never a link.
      const mail = req.mail;
      if (!mail || !Number.isFinite(mail.askedAtMs)) fail('invalid', 'The mail link request is not valid.', 'invalid_args');
      return {runId, tabId, profileId, kind: 'maillink', display, fields: [], mail: {askedAtMs: Math.floor(mail.askedAtMs), context: typeof mail.context === 'string' ? mail.context.slice(0, 600) : ''}};
    }
    if (req.op === 'save_generated' || req.op === 'check_generated') {
      const username = typeof req.username === 'string' ? req.username.trim().slice(0, 300) : '';
      const replaceItemId = typeof req.replaceItemId === 'string' ? req.replaceItemId : '';
      if (replaceItemId && !/^[0-9a-f]{32}$/.test(replaceItemId)) fail('invalid', 'The saved item is not valid.', 'invalid_args');
      return {runId, tabId, profileId, kind: 'save', check: req.op === 'check_generated', display, username, replaceItemId, fields: []};
    }
    if (!Array.isArray(fields) || fields.length < 1 || fields.length > MAX_BOXES) fail('invalid', 'The fill request has no fields.', 'invalid_args');
    const parts = fields.map(field => {
      if (!field || typeof field.part !== 'string' || !field.target || !Number.isInteger(field.target.backendNodeId)) fail('invalid', 'A field in the fill request is not valid.', 'invalid_args');
      return field.part;
    });
    const only = part => parts.every(p => p === part);
    if (only('mailcode')) {
      // Mail codes: the vault reads the code the site e-mailed the person. The request carries WHEN the page asked and the page's own words, never a code.
      const mail = req.mail;
      if (!mail || !Number.isFinite(mail.askedAtMs)) fail('invalid', 'The mail code request is not valid.', 'invalid_args');
      return {runId, tabId, profileId, kind: 'mailcode', display, fields, mail: {askedAtMs: Math.floor(mail.askedAtMs), context: typeof mail.context === 'string' ? mail.context.slice(0, 600) : ''}};
    }
    if (only('new_password')) {
      if (fields.length > 2) fail('invalid', 'A new password goes into at most two fields (password and confirmation).', 'invalid_args');
      return {runId, tabId, profileId, kind: 'generate', display, fields};
    }
    if (typeof itemId !== 'string' || !/^[0-9a-f]{32}$/.test(itemId) || !Number.isSafeInteger(revision) || revision < 1) fail('invalid', 'The saved item is not valid.', 'invalid_args');
    if (only('totp')) return {runId, tabId, profileId, itemId, revision, kind: 'totp', display, fields};
    if (fields.length > MAX_FIELDS) fail('invalid', 'The fill request has no fields.', 'invalid_args');
    const seen = new Set();
    let login = 0, card = 0;
    for (const part of parts) {
      if (seen.has(part)) fail('invalid', 'A field was listed twice.', 'invalid_args');
      seen.add(part);
      if (LOGIN_PARTS.has(part)) login++; else if (CARD_TOKEN[part]) card++; else fail('invalid', 'That kind of field cannot be filled.', 'invalid_args');
    }
    if (login && card) fail('invalid', 'A login and a card cannot be filled together.', 'invalid_args');
    const kind = login ? 'login' : 'card';
    if (kind === 'card' && !seen.has('card_number')) fail('invalid', 'A card fill needs the card number field.', 'invalid_args');
    if (seen.has('card_exp') && (seen.has('card_exp_month') || seen.has('card_exp_year'))) fail('invalid', 'Use one expiry field or month and year fields.', 'invalid_args');
    return {runId, tabId, profileId, itemId, revision, kind, display, fields};
  }

  /** BrowserHost.vault.fill. Returns a ToolResult: {ok:true, delivery, data:{filled:true}} or {ok:false, ...}. Never a secret. */
  // Page 1 of a two-page sign-in (username only) lets page 2 (password only) for the same item, run, tab and site reuse the Windows Hello check that just
  // passed, for TWO_STEP_MS and never longer than the gate's own short window. Any other fill asks again, fresh.
  const twoStep = new Map();   // `${runId}|${itemId}` -> {tabId, topOrigin, until}
  // A password the shell made up and typed into a sign-up form, waiting for "save it" once the sign-up worked. Held in memory only, never listed or returned.
  const generated = new Map(); // `${runId}|${tabId}` -> {password, origin, url, at}
  const pruneMaps = () => {
    const t = now();
    for (const [key, step] of twoStep) if (step.until <= t) twoStep.delete(key);
    for (const [key, item] of generated) if (t - item.at > GENERATED_TTL_MS) generated.delete(key);
  };

  /**
   * How this fill was verified, as a fixed code (VAULT1 A): 'hello' (a fresh OS check was answered for this fill), 'two_step' (the check of the username page was reused), 'bridge' (a connected password
   * manager supplied it), 'test' (the test gate of an unpackaged test run) or 'unknown' (not observed for certain: never guessed). A fresh check is 'hello' only when the test switch cannot have answered it.
   */
  function freshMethod() {
    if (!process.env.ACIRA_PASSWORDS_TEST_GATE) return 'hello';
    if (packaged === true) return 'hello';
    if (packaged === false) return process.env.ACIRA_BROWSER_TEST_DATA ? 'test' : 'hello'; // the same rule as passwords/gate.cjs testSwitchesAllowed
    return 'unknown';
  }

  /** `notes` (optional, from the tool): `verifying(on, {verifier})` while the OS check is waited for, `verified(method)` once a fill went through. Neither carries a secret. */
  async function fill(req, signal, notes) {
    const state = {wrote: false, navigated: false, detached: false, epoch: 0};
    let method;
    const announce = makeAnnouncer({getWindow: win, notes});
    try {
      const v = validate(req);
      pruneMaps();
      if (signal && signal.aborted) fail('aborted', 'Stopped before the vault filled anything.', 'cancelled');
      if (v.kind === 'save') return await saveGenerated(v, signal);
      if (v.kind === 'csc') return await securityCode(v, signal);
      if (v.kind === 'mailcode') return await mailCodeFill(v, signal);
      if (v.kind === 'maillink') return await mailLinkOpen(v, signal);
      const tab = await host.getTab(v.tabId);
      if (!tab) fail('missing_tab', 'The tab is gone. Nothing was filled.', 'element_not_found');
      if (tab.profileId !== v.profileId) fail('wrong_profile', 'The tab belongs to a different profile than the saved item. Nothing was filled.', 'blocked_by_policy');
      const topUrl = tab.url;
      const topOrigin = normalizeOrigin(topUrl);
      if (!topOrigin) fail('bad_page', 'The vault only fills web pages (http or https).', 'blocked_by_policy');
      if (v.kind === 'card') {
        // The top page must be inside the run's scope. With the composition's check (hooks.siteScope) that is the task's site list; without it,
        // the tab itself must be claimed by this run (never a tab the run does not own or hold). Fails closed in both cases.
        const inScope = typeof hooks.siteScope === 'function' ? hooks.siteScope(v.runId, topOrigin) : Boolean(tab.claim && tab.claim.runId === v.runId);
        if (inScope !== true) fail('scope', 'This site is not part of the task, so the card was not filled.', 'blocked_by_policy');
      }
      const transport = await host.acquireCdp(v.tabId, OWNER);
      if (!transport) fail('busy_page', 'The page is being used by another tool. Try again in a moment.', 'page_busy', true);
      const run = new FillRun({v, tab, topUrl, topOrigin, transport, signal, state});
      try {
        await run.prepare();
        if (v.kind === 'generate') await run.useGenerated();
        else {
          const key = `${v.runId}|${v.itemId}`;
          const identifierOnly = v.kind === 'login' && !v.fields.some(f => f.part === 'password');
          const passwordOnly = v.kind === 'login' && !v.fields.some(f => f.part === 'username');
          const step = passwordOnly ? twoStep.get(key) : null;
          const reuse = Boolean(step && step.until > now() && step.tabId === v.tabId && classify(step.topOrigin, topUrl));
          const purpose = v.kind === 'totp' ? 'totp' : identifierOnly ? 'identifier' : 'use';
          if (bridges && bridges.owns(v.itemId)) {
            try { await withBridgeItem(v, {window: win(), signal, current: run.current, detail: v.display, announce}, run.consume); } finally { announce(false); }
            method = 'bridge';
          } else {
            const watch = watchVerification({current: run.current, reuseAsked: reuse, announce});
            try { await svc().withUnlockedItem(v.profileId, v.itemId, v.revision, {window: win(), signal, current: watch.current, purpose, detail: v.display, reuse}, (...args) => { watch.consumed(); return run.consume(...args); }); } finally { watch.end(); }
            method = watch.method(freshMethod());
          }
          if (v.kind === 'login') { if (identifierOnly) twoStep.set(key, {tabId: v.tabId, topOrigin, until: now() + TWO_STEP_MS}); else twoStep.delete(key); }
        }
      } finally {
        announce(false);
        if (state.wrote) run.finish();
        run.dispose();
      }
      if (method && notes && typeof notes.verified === 'function') { try { notes.verified(method); } catch { /* a bookkeeping hook never changes the fill */ } }
      return {ok: true, delivery: 'done', data: {filled: true}};
    } catch (error) {
      announce(false);
      return toToolErr(error, {wrote: state.wrote, signal});
    }
  }

  /**
   * Mail codes: the code the SITE e-mailed the person, typed by the vault. The trusted mail service (mail-code.cjs) finds it (newest mail from the page's own domain, after the page
   * asked, checked by the matcher) and hands it over for this one fill; it goes into the page's code field(s) and nowhere else: never returned, never logged, registered with the
   * content scrubber so no text the model, a log or a replay reads can show it, and the page is withheld from capture afterwards like any vault fill. The mail is fetched BEFORE the
   * page's debugger is taken, so a wait for the mail never holds the page.
   */
  async function mailCodeFill(v, signal) {
    const state = {wrote: false, navigated: false, detached: false, epoch: 0};
    if (!mailCode || typeof mailCode.fetch !== 'function') fail('unavailable', 'Filling codes from your mail is not available here. You can enter the code yourself.', 'blocked_by_policy');
    const tab = await host.getTab(v.tabId);
    if (!tab) fail('missing_tab', 'The tab is gone. Nothing was typed.', 'element_not_found');
    if (tab.profileId !== v.profileId) fail('wrong_profile', 'The tab belongs to a different profile. Nothing was typed.', 'blocked_by_policy');
    const topUrl = tab.url;
    const topOrigin = normalizeOrigin(topUrl);
    if (!topOrigin) fail('bad_page', 'The vault only fills web pages (http or https).', 'blocked_by_policy');
    const got = await mailCode.fetch({runId: v.runId, tabId: v.tabId, profileId: v.profileId, pageUrl: topUrl, askedAtMs: v.mail.askedAtMs, context: v.mail.context, signal});
    if (!got || got.ok !== true) fail('mail_' + String((got && got.reason) || 'failed'), String((got && got.message) || 'Acira could not fill the code from your mail. You can enter it yourself.'), (got && got.toolCode) || 'blocked_by_policy', false);
    let code = String(got.code || '');
    const confirm = got.confirm;
    got.code = '';
    try {
      // the wait may have taken a while: the page must still be the one that asked
      const live = await host.getTab(v.tabId);
      if (!live || live.profileId !== v.profileId || normalizeOrigin(live.url) !== topOrigin || stripFragment(live.url) !== stripFragment(topUrl)) fail('changed', 'The page changed while the vault waited for the mail. Nothing was typed.', 'target_changed');
      const transport = await host.acquireCdp(v.tabId, OWNER);
      if (!transport) fail('busy_page', 'The page is being used by another tool. Try again in a moment.', 'page_busy', true);
      const run = new FillRun({v, tab: live, topUrl: live.url, topOrigin, transport, signal, state});
      try {
        await run.prepare();
        await run.typeMailCode(code);
        try { if (typeof confirm === 'function') confirm(); } catch { /* a bookkeeping hook never changes the fill */ }
      } finally {
        if (state.wrote) run.finish();
        run.dispose();
      }
    } finally {
      code = '';
    }
    return {ok: true, delivery: 'done', data: {filled: true}};
  }

  /**
   * Magic links: the sign-in LINK the SITE e-mailed the person, opened by the vault in the asking tab. The trusted link service (mail-link.cjs) finds it (the one mail from the page's own
   * domain, after the page asked, checked by the matcher; a click-tracking link is followed by the trusted resolver and must END on the asking site) and hands over the final address for
   * this one open. The address is a bearer token: it is registered with the content scrubber BEFORE the page loads (so no text the model, a log, a history list or a replay reads can show
   * it), it is opened once, in this tab, in this profile's own session, and it is never returned, logged or shown: the model gets only {opened:true} and the address without its query.
   */
  async function mailLinkOpen(v, signal) {
    if (!mailLink || typeof mailLink.fetch !== 'function') fail('unavailable', 'Opening sign-in links from your mail is not available here. You can open the link yourself.', 'blocked_by_policy');
    const tab = await host.getTab(v.tabId);
    if (!tab) fail('missing_tab', 'The tab is gone. Nothing was opened.', 'element_not_found');
    if (tab.profileId !== v.profileId) fail('wrong_profile', 'The tab belongs to a different profile. Nothing was opened.', 'blocked_by_policy');
    const topUrl = tab.url;
    const topOrigin = normalizeOrigin(topUrl);
    if (!topOrigin) fail('bad_page', 'The vault only opens links on web pages (http or https).', 'blocked_by_policy');
    const got = await mailLink.fetch({runId: v.runId, tabId: v.tabId, profileId: v.profileId, pageUrl: topUrl, askedAtMs: v.mail.askedAtMs, context: v.mail.context, signal});
    if (!got || got.ok !== true) fail('mail_' + String((got && got.reason) || 'failed'), String((got && got.message) || 'Acira could not open the link from your mail. You can open it yourself.'), (got && got.toolCode) || 'blocked_by_policy', false);
    let target = String(got.finalUrl || '');
    const secrets = Array.isArray(got.secrets) ? got.secrets.slice() : [];
    const masked = String(got.masked || '');
    const confirm = got.confirm;
    got.finalUrl = ''; got.secrets = [];
    try {
      // the wait may have taken a while: the page must still be the one that asked
      const live = await host.getTab(v.tabId);
      if (!live || live.profileId !== v.profileId || normalizeOrigin(live.url) !== topOrigin || stripFragment(live.url) !== stripFragment(topUrl)) fail('changed', 'The page changed while the vault waited for the mail. Nothing was opened.', 'target_changed');
      // hide the link wherever the model could read it BEFORE the page loads (the address bar text, a tab list, history, a page that shows its own address)
      for (const value of secrets) { if (typeof hooks.registerSecret === 'function') { try { hooks.registerSecret(v.runId, value, {tabId: v.tabId, kind: 'link'}); } catch { /* the scrubber must not break the open */ } } }
      if (typeof hooks.registerSecret !== 'function') fail('unavailable', 'The vault cannot hide the link here, so it was not opened. You can open it yourself.', 'blocked_by_policy');
      const transport = await host.acquireCdp(v.tabId, OWNER);
      if (!transport) fail('busy_page', 'The page is being used by another tool. Try again in a moment.', 'page_busy', true);
      let wrote = false;
      try {
        if (signal && signal.aborted) fail('aborted', 'Stopped before the vault opened anything.', 'cancelled');
        wrote = true;
        const nav = await withTimeout(transport.send('Page.navigate', {url: target}), 15000, 'Page.navigate');
        if (nav && nav.errorText) fail('navigate', 'The link could not be opened. You can open it yourself.', 'navigation_failed');
        // wait for the new document to settle (a page that never settles is left to the model's own reads)
        const end = now() + 12000;
        for (;;) {
          await new Promise(resolve => timers.setTimeout(resolve, 300));
          let state = null;
          try { const r = await withTimeout(transport.send('Runtime.evaluate', {expression: 'document.readyState', returnByValue: true}), CMD_TIMEOUT_MS, 'Runtime.evaluate'); state = r && r.result && r.result.value; } catch { state = null; }
          if (state === 'complete' || state === 'interactive' || now() >= end) break;
        }
        try { if (typeof confirm === 'function') confirm(); } catch { /* a bookkeeping hook never changes the open */ }
      } catch (error) {
        throw error instanceof FillError ? error : Object.assign(error || new Error('open'), {wrote});
      } finally {
        try { transport.release(); } catch { /* ignore */ }
      }
    } finally {
      target = '';
      secrets.length = 0;
    }
    return {ok: true, delivery: 'done', data: {opened: true, shown: masked}};
  }

  /**
   * The card security code (CVV/CVC) is NEVER stored and NEVER filled by Acira (lead decision: no PCI-sensitive storage, no opt-in). The agent stops at the field instead:
   *   security_code_focus   puts the focus in the one security-code field the page marks (its autocomplete token or a CVV label) so the person can type there
   *   security_code_status  -> {len, focused}: how many characters the field holds and whether it still has focus; the VALUE is not read by anyone here
   * The runtime tool (request_security_code) polls the status and resumes the task when the field has been filled.
   */
  async function securityCode(v, signal) {
    const state = {wrote: false, navigated: false, detached: false, epoch: 0};
    const tab = await host.getTab(v.tabId);
    if (!tab) fail('missing_tab', 'The tab is gone.', 'element_not_found');
    if (tab.profileId !== v.profileId) fail('wrong_profile', 'The tab belongs to a different profile.', 'blocked_by_policy');
    const topOrigin = normalizeOrigin(tab.url);
    if (!topOrigin) fail('bad_page', 'The vault only works on web pages (http or https).', 'blocked_by_policy');
    const transport = await host.acquireCdp(v.tabId, OWNER);
    if (!transport) fail('busy_page', 'The page is being used by another tool. Try again in a moment.', 'page_busy', true);
    const run = new FillRun({v, tab, topUrl: tab.url, topOrigin, transport, signal, state});
    try {
      await run.prepare();
      const t = run.targets[0];
      if (v.op === 'security_code_focus') {
        try { await run.send('DOM.focus', {backendNodeId: t.field.target.backendNodeId}, t.sid); } catch { fail('not_fillable', 'The security code field could not be focused.', 'element_not_interactable'); }
        // NEW-C: the person is about to type the code in this document. Whatever happens next, ticks, screenshots and replay frames of it are withheld (no vault card fill needed):
        // a field the page marks only by name or label is not covered by the page-wide input mask. Navigation ends it, like after any fill.
        run.finish();
        return {ok: true, delivery: 'done', data: {focused: true}};
      }
      let objectId;
      try {
        const node = await run.send('DOM.resolveNode', {backendNodeId: t.field.target.backendNodeId, objectGroup: 'acira-vault'}, t.sid);
        objectId = node && node.object && node.object.objectId;
        if (!objectId) fail('stale', 'The field is gone.', 'stale_ref');
        const out = await run.send('Runtime.callFunctionOn', {objectId, functionDeclaration: CSC_STATE_FN, returnByValue: true}, t.sid);
        const seen = out && out.result && out.result.value;
        if (!seen || seen.len < 0) fail('stale', 'The field is gone.', 'stale_ref');
        return {ok: true, delivery: 'done', data: {len: seen.len, focused: Boolean(seen.focused)}};
      } finally {
        if (objectId) run.send('Runtime.releaseObject', {objectId}, t.sid).catch(() => {});
      }
    } finally {
      run.dispose();
    }
  }

  const USERNAME_HINT_EXPR = `(function(){try{var els=document.querySelectorAll('input[autocomplete~="username"],input[type=email],input[name*="user" i],input[name*="email" i],input[id*="email" i],input[id*="user" i]');for(var i=0;i<els.length;i++){var e=els[i];if(e.type==='password'||e.type==='hidden')continue;var r=e.getBoundingClientRect();if(r.width>0&&r.height>0&&e.value&&e.value.length<=300)return String(e.value)}return ''}catch(x){return ''}})()`;
  // The page says whether the sign-up / change really went through. A page can lie about success, so the check is strict and fails closed: no visible NEW-password field, no visible
  // alert/invalid field, no error wording near the top of the page. (Marker lets a test page recognise it.)
  const SIGNUP_STATE_EXPR = `(function(){/*signup-state*/try{var vis=function(e){var r=e.getBoundingClientRect();return r.width>0&&r.height>0&&!e.disabled};var pw=0,np=0;document.querySelectorAll('input[type=password]').forEach(function(e){if(!vis(e))return;pw++;var ac=(e.getAttribute('autocomplete')||'').toLowerCase();if(ac.indexOf('new-password')>=0)np++});var anyAc=!!document.querySelector('input[type=password][autocomplete]');if(!anyAc&&pw>=2)np=pw;var al=0;document.querySelectorAll('[role=alert],[aria-invalid=true],.error,.errors,.alert-danger,.invalid-feedback').forEach(function(e){if(vis(e)&&String(e.textContent||'').trim())al++});var head=String((document.body&&document.body.innerText)||'').slice(0,3000);var err=/\\b(error|invalid|incorrect|failed|not allowed|already (?:in use|exists|registered|taken)|try again|couldn.t|can.t be|too weak|too short|do(?:es)? not match)\\b/i.test(head);return {pw:pw,np:np,al:al,err:err}}catch(x){return {pw:-1,np:-1,al:0,err:true}}})()`;
  const STILL_A_FORM_FN = `(function(){try{var n=0;document.querySelectorAll('input[type=password]').forEach(function(e){var r=e.getBoundingClientRect();if(r.width>0&&r.height>0&&!e.disabled)n++});return n}catch(e){return -1}})()`;

  /**
   * "Save it": after the sign-up (or password change) worked, put the password the shell generated into the vault, for the username the model gives
   * (the identifier it typed into the form: not a secret) or over an existing item (password change). It only saves when the page shows the sign-up
   * went through: another document/URL than when the password was typed, or no visible password field left. One Windows Hello check (unlock) and
   * nothing else; the model gets {saved:true, itemId, revision}, never the password.
   */
  async function saveGenerated(v, signal) {
    const pending = generated.get(`${v.runId}|${v.tabId}`);
    if (!pending) fail('nothing_to_save', 'There is no newly generated password to save. Nothing was saved.', 'invalid_args');
    const tab = await host.getTab(v.tabId);
    if (!tab || tab.profileId !== v.profileId) fail('missing_tab', 'The tab is gone. Nothing was saved.', 'element_not_found');
    // EXACT origin (or the http->https upgrade of it), never "same site": a password generated on login.example.com is not saved while the tab is on shop.example.com.
    if (!normalizeOrigin(tab.url) || !LOGIN_MATCHES.has(classify(pending.origin, tab.url))) fail('changed', 'The page is on a different website than the one the new password was typed into. Nothing was saved.', 'target_changed');
    // SEC-V9: "the sign-up worked" is a signal the PAGE controls, so it is checked strictly and fails closed. The page must have moved on (other URL/document) OR no password field may be
    // left; either way no new-password form may still be showing, no visible alert / invalid field, and no error wording near the top. Anything unclear is "not confirmed": nothing is saved.
    const moved = stripFragment(tab.url) !== pending.url;
    let state = null;
    const transport = await host.acquireCdp(v.tabId, OWNER);
    if (!transport) fail('busy_page', 'The page is being used by another tool. Try again in a moment.', 'page_busy', true);
    try {
      const shown = await withTimeout(transport.send('Runtime.evaluate', {expression: SIGNUP_STATE_EXPR, returnByValue: true}), CMD_TIMEOUT_MS, 'Runtime.evaluate');
      state = shown && shown.result && shown.result.value && typeof shown.result.value === 'object' ? shown.result.value : null;
    } catch { state = null; } finally { try { transport.release(); } catch { /* ignore */ } }
    const formGone = state && (moved ? state.np === 0 : state.pw === 0);
    if (!state || !formGone) fail('not_confirmed', 'The form is still showing, so Acira cannot tell the sign-up or the change worked. Submit it first, then save.', 'invalid_args');
    if (state.al > 0 || state.err) fail('not_confirmed', 'The page shows an error or a warning, so Acira will not save the new password. Fix the form first.', 'invalid_args');
    const username = v.username || pending.username || '';
    // check_generated: the page shows the sign-up / change went through (used by the runtime before it offers the one-click save card). Nothing is saved, no Windows Hello.
    if (v.check) {
      // Does a saved login for this site and the same (masked) username exist? Then saving REPLACES its password (the old one is kept in the item's history): the card says so.
      let replaces = Boolean(v.replaceItemId);
      if (!replaces && username) {
        try { replaces = (svc().peekLogins ? svc().peekLogins(v.profileId, pending.origin) : []).some(r => r.usernameMasked === maskUsername(username)); } catch { replaces = false; }
      }
      return {ok: true, delivery: 'done', data: {confirmed: true, host: displayHost(pending.origin), usernameMasked: maskUsername(username), replaces}};
    }
    if (!username && !v.replaceItemId) fail('no_username', 'Acira could not tell which username or e-mail the sign-up used. Pass it as username.', 'invalid_args');
    if (signal && signal.aborted) fail('aborted', 'Stopped. Nothing was saved.', 'cancelled');
    const service = svc();
    const ctx = {profileId: v.profileId, window: win(), privateMode: false, current: () => !(signal && signal.aborted)};
    const {unlockedByUs} = await openForListing(v.profileId);
    try {
      let itemId = v.replaceItemId;
      if (itemId) {
        // SEC-V3: a password change replaces the saved login of THIS origin only. The item's own origin must be the exact origin (or http->https upgrade) the password was
        // generated for: a sibling subdomain's item ("shop.example.com" while the password came from "login.example.com") is refused, whatever the model passed.
        const existing = service.vault.itemMetadata(v.profileId, itemId);
        const itemOrigin = existing && existing.itemRef.kind === 'login' && existing.descriptor && existing.descriptor.origin;
        if (!itemOrigin || !LOGIN_MATCHES.has(classify(itemOrigin, pending.origin))) fail('origin', 'That saved login belongs to a different website than the new password. Nothing was changed.', 'blocked_by_policy');
        const result = await service.handle({type: 'passwords.update', id: itemId, password: pending.password}, ctx);
        const body = (result && result.passwords) || {};
        if (body.denied) throw new VaultError(body.denied.code || 'failed', `${VERIFIER} did not confirm the change.`);
        if (body.error) throw new VaultError(body.error.code || 'unavailable', 'The saved password could not be changed.');
      } else {
        const result = await service.handle({type: 'passwords.save', origin: pending.origin, username, password: pending.password}, ctx);
        const body = (result && result.passwords) || {};
        if (body.error) throw new VaultError(body.error.code || 'unavailable', 'The password could not be saved.');
        itemId = body.id;
      }
      const revision = service.vault.itemMetadata(v.profileId, itemId).itemRef.revision;
      generated.delete(`${v.runId}|${v.tabId}`);
      return {ok: true, delivery: 'done', data: {filled: true, saved: true, itemId, revision}};
    } finally {
      if (unlockedByUs) await service.lock();
    }
  }

  // --- connected password managers: the same gated fill path -----------------------------------------------------------------
  const BRIDGE_TOOL_CODES = {cancelled: 'cancelled', timeout: 'timeout', denied: 'denied_by_user', origin_mismatch: 'blocked_by_policy', not_found: 'element_not_found', ambiguous: 'element_not_found', locked: 'blocked_by_policy', needs_login: 'blocked_by_policy', not_connected: 'blocked_by_policy', not_installed: 'blocked_by_policy', unsupported: 'invalid_args'};
  /**
   * What withUnlockedItem is for Acira's own vault, for a login that lives in a connected manager: Windows Hello FRESH on every use (the same gate, the same one-line
   * "what this approves" text), then the single login (or the current 2FA code) is fetched for the exact live origin and handed to the one fill consumer, then dropped.
   * Nothing is cached, nothing is written to Acira's vault, and a failure is the manager's fixed text only.
   */
  async function withBridgeItem(v, ctx, consume) {
    const service = svc();
    const gate = service.gate;
    if (!gate || typeof gate.ensureFresh !== 'function') fail('unavailable', 'Acira could not verify you on this PC, so the saved login was not used.', 'blocked_by_policy');
    const guard = () => { if ((ctx.signal && ctx.signal.aborted) || ctx.current() !== true) fail('locked', 'The page or the vault changed while waiting. Nothing was filled.', 'target_changed'); };
    guard();
    // VAULT1 (C): this check is always a fresh one, so the wait for the person is visible from here until the gate answers (Stop and errors end it in fill())
    if (typeof ctx.announce === 'function') ctx.announce(true);
    let verified;
    try { verified = await gate.ensureFresh(v.kind === 'totp' ? 'vault-totp' : 'vault-use', ctx.window, {signal: ctx.signal, detail: ctx.detail}); } finally { if (typeof ctx.announce === 'function') ctx.announce(false); }
    guard();
    if (verified.ok !== true) throw new VaultError(verified.code || 'failed', `${VERIFIER} did not approve this use.`);
    const live = await host.getTab(v.tabId);
    const origin = live && normalizeOrigin(live.url);
    if (!origin) fail('bad_page', 'The vault only fills web pages (http or https).', 'blocked_by_policy');
    let secret = null;
    try {
      if (v.kind === 'totp') { const {code} = await bridges.getTotp(v.itemId, {origin, signal: ctx.signal}); secret = {origin, username: '', totpCode: code}; }
      else secret = await bridges.getSecretForFill(v.itemId, {origin, signal: ctx.signal});
    } catch (error) {
      if (error instanceof BridgeError) fail('bridge_' + error.code, error.message, BRIDGE_TOOL_CODES[error.code] || 'internal', error.code === 'timeout');
      throw error;
    }
    guard();
    try {
      const result = await consume(secret, {itemRef: {kind: 'login'}}, ctx.current);
      if (result !== undefined) fail('internal', 'The vault could not complete the fill.', 'internal');
    } finally {
      if (secret) { secret.password = ''; secret.username = ''; secret.totpCode = ''; secret = null; }
    }
  }

  /** "Copy into Acira vault": the explicit opt-in. One Windows Hello (unlock); the login (and a 2FA seed when the manager gave one) is saved in OUR vault. */
  async function copyBridgeLogin(profileId, entry) {
    const {unlockedByUs} = await openForListing(profileId);
    try {
      const vault = svc().vault;
      const saved = vault.save(profileId, {origin: entry.savedOrigin || entry.origin, username: entry.username, password: entry.password, note: '', ...(entry.totp ? {totp: entry.totp} : {})});
      return {saved: true, itemId: saved.id, updated: !saved.created};
    } finally {
      if (unlockedByUs) await svc().lock();
    }
  }

  /** One fill: the CDP session, the probed targets, the consumer that holds the secret for a moment. */
  const totpFresh = createTotpFreshness({now, wait: delay});

  class FillRun {
    constructor({v, tab, topUrl, topOrigin, transport, signal, state}) {
      Object.assign(this, {v, tab, topUrl, topOrigin, transport, signal, state});
      this.sessions = new Map();      // frameId -> sessionId (OOPIF) this run uses
      this.agentSessions = new Map(); // frameId -> sessionId the agent's auto-attach already opened (replayed by the transport)
      this.frameUrls = new Map(v.fields.filter(f => f.target.frameId && f.target.frameUrl).map(f => [f.target.frameId, f.target.frameUrl]));
      this.ownSessions = new Set();   // sessions this run attached itself
      this.frameIds = new Set();      // frames whose navigation invalidates the fill
      this.top = null;                // {frameId, loaderId, url}
      this.targets = [];              // [{field, sid, info}]
      this.offs = [];
      this.current = () => this.isCurrent();
      this.consume = (secret, metadata) => this.useSecret(secret, metadata);
    }
    send(method, params, sid) { return withTimeout(this.transport.send(method, params || {}, sid || undefined), CMD_TIMEOUT_MS, method); }
    isCurrent() {
      const {state, signal, transport, v} = this;
      if (signal && signal.aborted) return false;
      if (state.navigated || state.detached) return false;
      try { if (transport.epoch() !== state.epoch) return false; } catch { return false; }
      if (typeof host.peekTab === 'function') {
        const tab = host.peekTab(v.tabId);
        if (!tab || tab.profileId !== v.profileId || normalizeOrigin(tab.url) !== this.topOrigin) return false;
      }
      return true;
    }
    assertCurrent() { if (!this.isCurrent()) fail('changed', 'The page changed while the vault was waiting. Nothing was filled.', 'target_changed'); }

    async prepare() {
      const {transport, state} = this;
      state.epoch = transport.epoch();
      this.offs.push(transport.on('Page.frameNavigated', params => { const id = params && params.frame && params.frame.id; if (id && this.frameIds.has(id)) state.navigated = true; }));
      this.offs.push(transport.on('Target.attachedToTarget', params => {
        const info = params && params.targetInfo;
        if (info && info.type === 'iframe' && params.sessionId && !this.ownSessions.has(params.sessionId)) this.agentSessions.set(info.targetId, params.sessionId);
      }));
      this.offs.push(transport.on('Target.detachedFromTarget', params => {
        const gone = params && params.sessionId;
        for (const [frameId, s] of this.agentSessions) if (s === gone) this.agentSessions.delete(frameId);
        const sid = params && params.sessionId;
        for (const [frameId, s] of this.sessions) if (s === sid) { this.sessions.delete(frameId); if (this.frameIds.has(frameId)) state.detached = true; }
      }));
      await this.send('Page.enable').catch(() => {});
      this.top = await this.readTop();
      this.frameIds.add(this.top.frameId);
      if (normalizeOrigin(this.top.url) !== this.topOrigin) fail('changed', 'The page changed before the vault started. Nothing was filled.', 'target_changed');
      for (const field of this.v.fields) {
        const frameId = field.target.frameId;
        const sid = await this.sessionFor(frameId);
        if (frameId) this.frameIds.add(frameId);
        const info = await this.probe(field.target.backendNodeId, sid);
        this.checkTarget({field}, info, sid);
        this.targets.push({field, sid, info});
      }
      if (this.v.kind === 'card') this.checkFrames();
    }

    /** The card number and its expiry parts must be in the same frame origin (the name may also be in the top page): never split a card across sites. */
    checkFrames() {
      const origins = {};
      for (const {field, info} of this.targets) origins[field.part] = normalizeOrigin(info.href) || undefined;
      const problem = frameOriginProblem(origins, this.topOrigin);
      if (problem) fail('frame_mismatch', problem, 'blocked_by_policy');
    }

    async readTop() {
      const tree = await this.send('Page.getFrameTree');
      const frame = tree && tree.frameTree && tree.frameTree.frame;
      if (!frame || !frame.id) fail('changed', 'The page is not ready. Nothing was filled.', 'target_changed');
      this.rootTree = tree.frameTree;
      return {frameId: frame.id, loaderId: frame.loaderId || '', url: frame.url || ''};
    }
    inRootTree(frameId, node = this.rootTree) {
      if (!node) return false;
      if (node.frame && node.frame.id === frameId) return true;
      return (node.childFrames || []).some(child => this.inRootTree(frameId, child));
    }

    /**
     * Session of the frame that holds the field: '' for the page (and same-process frames), the AGENT'S flattened session for an OOPIF.
     * Never open a session of our own when the agent already has one: a second Target.attachToTarget is announced as another
     * `Target.attachedToTarget` to every listener, the agent's frame registry then re-points the frame at OUR session and drops it when we detach
     * ("Frame with the given frameId is not found" on the agent's next call in that frame; reproduced in card-iframes-harness). F's transport replays
     * the sessions auto-attach already announced when a handler is registered, so they are in `agentSessions` by now. Only when the agent has none
     * (nothing auto-attached it yet) the run attaches once itself and detaches when it is done.
     * Spike S-7 (Electron 44): the page session lists the iframe target (Target.getTargets, targetId == frameId), backendNodeIds from the agent's
     * session resolve in the same session. Never touch Target.setAutoAttach here: a second call re-emits nothing and off->on re-attaches every
     * frame under NEW session ids, which would break the agent lease's frame registry.
     */
    async sessionFor(frameId) {
      if (!frameId || frameId === this.top.frameId) return '';
      if (this.sessions.has(frameId)) return this.sessions.get(frameId);
      if (this.inRootTree(frameId)) return '';
      const approved = normalizeOrigin(this.frameUrls.get(frameId) || '');
      let info;
      try {
        const listed = await this.send('Target.getTargets');
        info = ((listed && listed.targetInfos) || []).find(t => t.targetId === frameId && t.type === 'iframe');
      } catch {
        fail('unreachable', 'The frame holding the field cannot be reached. Nothing was filled.', 'target_changed');
      }
      if (!info) fail('unreachable', 'The frame holding the field cannot be reached. Nothing was filled.', 'target_changed');
      if (approved && normalizeOrigin(info.url) !== approved) fail('changed', 'The payment frame changed after you were asked. Nothing was filled.', 'target_changed');
      for (let i = 0; i < AGENT_SESSION_WAIT_TICKS && !this.agentSessions.has(frameId); i++) await delay(AGENT_SESSION_TICK_MS);
      const shared = this.agentSessions.get(frameId);
      if (shared) {
        this.sessions.set(frameId, shared);
        return shared;
      }
      let sid = '';
      try {
        const attached = await this.send('Target.attachToTarget', {targetId: frameId, flatten: true});
        sid = attached && attached.sessionId;
      } catch {
        fail('unreachable', 'The frame holding the field cannot be reached. Nothing was filled.', 'target_changed');
      }
      if (!sid) fail('unreachable', 'The frame holding the field cannot be reached. Nothing was filled.', 'target_changed');
      this.sessions.set(frameId, sid);
      this.ownSessions.add(sid);
      await this.send('DOM.enable', {}, sid).catch(() => {});
      await this.send('Page.enable', {}, sid).catch(() => {});
      return sid;
    }

    async probe(backendNodeId, sid) {
      let objectId;
      try {
        const node = await this.send('DOM.resolveNode', {backendNodeId, objectGroup: 'acira-vault'}, sid);
        objectId = node && node.object && node.object.objectId;
        if (!objectId) fail('stale', 'A field is gone. Nothing was filled.', 'stale_ref');
        const result = await this.send('Runtime.callFunctionOn', {objectId, functionDeclaration: PROBE_FN, returnByValue: true}, sid);
        const info = result && result.result && result.result.value;
        if (!info || info.err || !info.conn) fail('stale', 'A field is gone. Nothing was filled.', 'stale_ref');
        return info;
      } catch (error) {
        if (error instanceof FillError) throw error;
        fail('stale', 'A field is gone. Nothing was filled.', 'stale_ref');
      } finally {
        if (objectId) this.send('Runtime.releaseObject', {objectId}, sid).catch(() => {});
      }
    }

    /** True when the field's form submits to a site that is not this page's (same registrable site is fine: "accounts.example.com" posting to "login.example.com"). An empty/unreadable action is the page itself. */
    formElsewhere(info) {
      const action = String(info.fa || '');
      if (!action || !/^https?:/i.test(action)) return false;
      return !classify(action, this.topUrl);
    }

    /** What may be filled where. Logins: main frame only, password/username inputs. Cards: only fields the page marks cc-*, and the right one for the part. */
    checkTarget({field}, info, sid) {
      const part = field.part;
      const tokens = String(info.ac || '').split(/\s+/);
      if (info.dis || info.ro) fail('not_fillable', 'A field is disabled or read-only. Nothing was filled.', 'element_not_interactable');
      if (this.v.kind === 'csc') {
        // Only a field the page itself marks as a card security code (its autocomplete token, or a CVV/CVC label): the handoff never points the person at any other field.
        if (info.tag !== 'input') fail('not_fillable', 'That is not a text field.', 'element_not_interactable');
        if (classifyCardField({autocomplete: info.ac, texts: hintsOf(info)}).part !== 'csc') fail('not_card_field', 'The page does not mark that field as a card security code field.', 'blocked_by_policy');
        return;
      }
      if (this.v.kind === 'totp' || this.v.kind === 'mailcode') {
        // A code goes only where the page asks for a code, on the main page, never in an embedded frame.
        if (info.top !== true || sid || normalizeOrigin(info.href) !== this.topOrigin) fail('login_frame', '2FA codes are only typed on the main page, never inside an embedded frame.', 'blocked_by_policy');
        if (info.tag !== 'input' || !OTP_INPUT_TYPES.has(info.type)) fail('not_fillable', 'That is not a code field. Nothing was typed.', 'element_not_interactable');
        if (!otpFieldKind(info, this.v.fields.length)) fail('not_otp', 'The page does not mark that field as a one-time-code field, so the code was not typed.', 'blocked_by_policy');
        return;
      }
      if (this.v.kind === 'generate') {
        if (info.top !== true || sid || normalizeOrigin(info.href) !== this.topOrigin) fail('login_frame', 'A new password is only typed on the main page, never inside an embedded frame.', 'blocked_by_policy');
        if (info.tag !== 'input' || !(info.type === 'password' || tokens.includes('new-password'))) fail('not_password', 'That is not a new-password field. Nothing was typed.', 'element_not_interactable');
        if (tokens.includes('current-password')) fail('not_password', 'That field asks for the current password, not a new one. Nothing was typed.', 'blocked_by_policy');
        if (this.formElsewhere(info)) fail('form_action', 'The form sends its data to another website. Nothing was typed.', 'blocked_by_policy');
        return;
      }
      if (this.v.kind === 'login') {
        if (info.top !== true || sid) fail('login_frame', 'Saved logins are only filled on the main page, never inside an embedded frame.', 'blocked_by_policy');
        if (info.tag !== 'input') fail('not_fillable', 'That is not a text field. Nothing was filled.', 'element_not_interactable');
        if (normalizeOrigin(info.href) !== this.topOrigin) fail('login_frame', 'Saved logins are only filled on the main page, never inside an embedded frame.', 'blocked_by_policy');
        // A password is only typed into a form that submits to the same site (a login form that posts elsewhere is how credentials get phished).
        if (part === 'password' && this.formElsewhere(info)) fail('form_action', 'The form sends the password to another website, so it was not filled.', 'blocked_by_policy');
        if (part === 'password' && !(info.type === 'password' || tokens.includes('current-password'))) fail('not_password', 'That is not a password field. Nothing was filled.', 'element_not_interactable');
        if (part === 'username') {
          if (!LOGIN_TEXT_TYPES.has(info.type) || tokens.some(t => t.startsWith('cc-')) || tokens.includes('one-time-code')) fail('not_username', 'That is not a username field. Nothing was filled.', 'element_not_interactable');
          // NEW-B: only the username / e-mail box of a sign-in form (not a comment, search or newsletter box), and only one whose form posts to this site.
          if (!usernameFieldKind(info).ok) fail('not_username', 'That does not look like the username or e-mail box of a sign-in form, so the saved login was not typed there. Nothing was filled.', 'blocked_by_policy');
          if (this.formElsewhere(info)) fail('form_action', 'The form sends its data to another website, so the saved login was not typed. Nothing was filled.', 'blocked_by_policy');
        }
        return;
      }
      const kind = classifyCardField({autocomplete: info.ac, texts: hintsOf(info)});
      if (kind.part === 'csc') fail('not_card_field', 'The security code is never filled by the vault.', 'blocked_by_policy');
      if (kind.part !== part) fail('not_card_field', kind.ambiguous ? 'The page labels that field in conflicting ways, so the card was not filled.' : 'The page does not mark that field as the right card field, so the card was not filled.', 'blocked_by_policy');
      const selectOk = (part === 'card_exp_month' || part === 'card_exp_year') && info.tag === 'select';
      const inputOk = info.tag === 'input' && CARD_TEXT_TYPES.has(info.type);
      if (!selectOk && !inputOk) fail('not_fillable', 'A card field is not a text box. Nothing was filled.', 'element_not_interactable');
      const approvedFrame = normalizeOrigin(field.target.frameUrl || '') || (sid ? null : this.topOrigin);
      if (approvedFrame && normalizeOrigin(info.href) !== approvedFrame) fail('changed', 'The payment frame changed after you were asked. Nothing was filled.', 'target_changed');
    }

    /** The consumer: runs inside withUnlockedItem, holds the secret for the duration of the typing, returns nothing. */
    async useSecret(secret, metadata) {
      const {v, state} = this;
      const itemKind = v.kind === 'card' ? 'card' : 'login'; // a 2FA fill is a use of a login item
      if (!metadata || !metadata.itemRef || metadata.itemRef.kind !== itemKind) fail('kind', 'The saved item is not a ' + itemKind + '. Nothing was filled.', 'invalid_args');
      this.assertCurrent();
      const live = await host.getTab(v.tabId);
      if (!live || live.profileId !== v.profileId || normalizeOrigin(live.url) !== this.topOrigin) fail('changed', 'The page changed while the vault was waiting. Nothing was filled.', 'target_changed');
      const jobs = [];
      if (v.kind === 'totp') {
        // Same exact-origin rule as a password; the seed stays in this function, only the code reaches the field, and the code is never returned or logged.
        if (!LOGIN_MATCHES.has(classify(secret.origin, live.url))) fail('origin', 'This saved login belongs to a different website. Nothing was typed.', 'blocked_by_policy');
        if (!secret.totp && !secret.totpCode) fail('no_totp', 'This saved login has no 2FA key. Nothing was typed.', 'invalid_args');
        let made;
        // A connected password manager hands over the CURRENT code itself (no seed in this process); our own vault hands over the seed and the code is computed here.
        if (secret.totpCode) made = {code: secret.totpCode, validForMs: Infinity};
        else {
          // EXEC5b item 8: at least 20 s left (never a code about to expire), and never the code this item was just typed with in the same window (the site did not accept it): wait for the next window.
          // The wait is aborted by Stop like any fill.
          try { made = await totpFresh(`${v.profileId}|${v.itemId}|${this.topOrigin}`, secret.totp); } catch (error) { if (error instanceof FillError) throw error; fail('bad_totp', 'The saved 2FA key cannot produce a code. Nothing was typed.', 'internal'); }
          this.assertCurrent();
        }
        const code = made.code, boxes = this.targets.length;
        this.registered = [code, code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code];
        if (boxes === 1) jobs.push({t: this.targets[0], text: code});
        else if (boxes === code.length) this.targets.forEach((t, i) => jobs.push({t, text: code[i]}));
        else fail('box_count', `The code has ${code.length} digits but ${boxes} fields were given. Pass one field, or one per digit.`, 'invalid_args');
      } else if (v.kind === 'login') {
        this.registered = this.collectSecrets(secret); // before the first write, so even a partial fill is scrubbed
        // Exact origin (or http->https upgrade of the same host), decided from the browser's own tab URL, never from page content.
        if (!LOGIN_MATCHES.has(classify(secret.origin, live.url))) fail('origin', 'This saved login belongs to a different website. Nothing was filled.', 'blocked_by_policy');
        for (const t of this.targets) {
          if (t.field.part === 'username' && !secret.username) continue; // a login saved without a username
          jobs.push({t, text: t.field.part === 'username' ? secret.username : secret.password});
        }
        if (!jobs.length) fail('empty', 'The saved login has no username to fill.', 'invalid_args');
      } else {
        this.registered = this.collectSecrets(secret);
        for (const t of this.targets) {
          const part = t.field.part;
          if (part === 'card_number') jobs.push({t, text: secret.number});
          else if (part === 'card_name') jobs.push({t, text: secret.cardholder || ''});
          else jobs.push({t, text: null, exp: true});
        }
      }
      for (const job of jobs) {
        this.assertCurrent();
        await this.fillOne(job, secret);
      }
      return undefined;
    }

    /** Mail codes: type the one code into one field, or one character per box. The code stays in this function and in the page's field. */
    async typeMailCode(code) {
      this.assertCurrent();
      const boxes = this.targets.length;
      this.registered = [code, code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code, code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code];
      const jobs = [];
      if (boxes === 1) jobs.push({t: this.targets[0], text: code});
      else if (boxes === code.length) this.targets.forEach((t, i) => jobs.push({t, text: code[i]}));
      else fail('box_count', `The code has ${code.length} characters but ${boxes} fields were given. You can enter it yourself.`, 'invalid_args');
      for (const job of jobs) {
        this.assertCurrent();
        await this.fillOne(job, {});
      }
    }

    /** Sign-up / password change: make a strong password here, type the same one into the new-password (and confirm) fields, remember it for "save it". The model never gets it. */
    async useGenerated() {
      const {v, state} = this;
      this.assertCurrent();
      const live = await host.getTab(v.tabId);
      if (!live || live.profileId !== v.profileId || normalizeOrigin(live.url) !== this.topOrigin) fail('changed', 'The page changed. Nothing was typed.', 'target_changed');
      const password = generatePassword({length: 20, symbols: true});
      this.registered = [password];
      for (const t of this.targets) {
        this.assertCurrent();
        await this.fillOne({t, text: password}, {});
      }
      // The username/e-mail already typed in the same form (so "Save to vault" can name it): read here, shown masked, never a secret.
      let username = '';
      try { const r = await this.send('Runtime.evaluate', {expression: USERNAME_HINT_EXPR, returnByValue: true}); username = r && r.result && typeof r.result.value === 'string' ? r.result.value.slice(0, 300) : ''; } catch { username = ''; }
      generated.set(`${v.runId}|${v.tabId}`, {password, origin: this.topOrigin, url: stripFragment(this.topUrl), username, at: now()});
      return state.wrote;
    }

    async fillOne(job, secret) {
      const {t} = job;
      const sid = t.sid;
      const info = await this.probe(t.field.target.backendNodeId, sid); // again, right before writing
      this.checkTarget(t, info, sid);
      const part = t.field.part;
      let objectId;
      try {
        const node = await this.send('DOM.resolveNode', {backendNodeId: t.field.target.backendNodeId, objectGroup: 'acira-vault'}, sid);
        objectId = node && node.object && node.object.objectId;
        if (!objectId) fail('stale', 'A field is gone. Nothing was filled.', 'stale_ref');
        if (info.tag === 'select') {
          const want = {kind: part === 'card_exp_year' ? 'year' : 'month', n: part === 'card_exp_year' ? secret.expiryYear : secret.expiryMonth};
          this.state.wrote = true;
          const set = await this.send('Runtime.callFunctionOn', {objectId, functionDeclaration: SELECT_OPTION_FN, arguments: [{value: want}], returnByValue: true}, sid);
          if (!(set && set.result && set.result.value === true)) fail('not_accepted', 'The page has no matching option for the card expiry.', 'element_not_interactable');
          return;
        }
        const text = job.exp ? formatExp(part, info, secret.expiryMonth, secret.expiryYear) : job.text;
        if (typeof text !== 'string' || !text) {
          if (part === 'card_name') return; // a card saved without a holder name: leave the field alone
          fail('empty', 'The saved item has nothing to fill into that field.', 'invalid_args');
        }
        job.typed = text;
        this.state.wrote = true;
        try { await this.send('DOM.focus', {backendNodeId: t.field.target.backendNodeId}, sid); } catch { fail('not_fillable', 'A field could not be focused. Nothing more was filled.', 'element_not_interactable'); }
        const digits = part === 'card_number' || part === 'card_exp' || part === 'card_exp_month' || part === 'card_exp_year' || part === 'totp' || part === 'mailcode';
        const accepted = async want => {
          const check = await this.send('Runtime.callFunctionOn', {objectId, functionDeclaration: VERIFY_FN, arguments: [{value: want}], returnByValue: true}, sid);
          const seen = check && check.result && check.result.value;
          return {ok: Boolean(seen && (seen.eq || (digits && seen.eqd) || (part === 'card_name' && seen.eqi))), len: seen ? seen.len : -1};
        };
        // 1) one insertText (what a paste or an IME commit does); the page may reformat it ("4242 4242 ...", "12 / 31"), which is fine: digits are compared.
        await this.clearField(objectId, sid);
        await this.send('Input.insertText', {text}, sid);
        let result = await accepted(text);
        // 2) masked / paste-blocking hosted fields (Adyen, Braintree, strict input masks) refuse a bulk insert or mangle it: clear and type it key by key,
        //    digits only for numbers and expiries (the field puts in its own spaces and slash).
        if (!result.ok && (digits || part === 'card_name')) {
          const keys = digits ? text.replace(/\D/g, '') : text;
          await this.clearField(objectId, sid);
          await this.typeKeys(keys, sid);
          result = await accepted(digits ? keys : text);
        }
        if (!result.ok) {
          if (result.len > 0) await this.clearField(objectId, sid).catch(() => {}); // do not leave half a card number in a page that mangled it
          fail('not_accepted', result.len === 0 ? 'The page did not accept the value (the field stayed empty).' : 'The page changed or cut the value, so the field was cleared. The fill is incomplete.', 'element_not_interactable');
        }
      } catch (error) {
        if (error instanceof FillError) throw error;
        fail('cdp', 'The browser could not type into the field. The fill may be incomplete.', 'element_not_interactable');
      } finally {
        if (objectId) this.send('Runtime.releaseObject', {objectId}, sid).catch(() => {});
      }
    }

    /** Select everything in the focused field and delete it (as a person would with Ctrl+A, Backspace). */
    async clearField(objectId, sid) {
      try {
        const held = await this.send('Runtime.callFunctionOn', {objectId, functionDeclaration: LENGTH_FN, returnByValue: true}, sid);
        if (held && held.result && held.result.value === 0) return;
      } catch { /* fall through to the normal clear */ }
      await this.send('Runtime.callFunctionOn', {objectId, functionDeclaration: SELECT_ALL_FN, returnByValue: true}, sid).catch(() => {});
      await this.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8}, sid);
      await this.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8}, sid);
    }

    /** Real key presses, one character at a time (trusted keydown with text, then keyup). The text is never logged or returned. */
    async typeKeys(text, sid) {
      for (const ch of String(text)) {
        const digit = /\d/.test(ch);
        const base = {key: ch, ...(digit ? {code: `Digit${ch}`} : {}), windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0), nativeVirtualKeyCode: ch.toUpperCase().charCodeAt(0)};
        await this.send('Input.dispatchKeyEvent', {type: 'keyDown', ...base, text: ch, unmodifiedText: ch}, sid);
        await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...base}, sid);
        if (KEY_DELAY_MS) await delay(KEY_DELAY_MS);
      }
    }

    /** Values to give the content guard's scrubber so they never show up in model text, logs or replay. */
    collectSecrets(secret) {
      const values = new Set();
      if (this.v.kind === 'login') {
        if (secret.password) values.add(secret.password);
        if (secret.username && secret.username.length >= 4) values.add(secret.username);
      } else {
        if (secret.number) { values.add(secret.number); values.add(grouped(secret.number)); }
        if (secret.cardholder && secret.cardholder.length >= 4) values.add(secret.cardholder);
        // VAULT2: the expiry the vault typed (as MM/YYYY and MM/YY): too short to hide as plain text everywhere, so it is matched only in its own shape (policy/filled-values.ts)
        const mm = Number(secret.expiryMonth), yy = Number(secret.expiryYear);
        if (mm >= 1 && mm <= 12 && yy >= 2000) {
          this.kinds = this.kinds || {};
          for (const text of [String(mm).padStart(2, '0') + '/' + yy, String(mm).padStart(2, '0') + '/' + String(yy).slice(-2)]) { values.add(text); this.kinds[text] = 'card_exp'; }
        }
      }
      return [...values];
    }

    /** After the typing (even a partial one): scrub registration and capture withhold for the document. */
    finish() {
      const {v} = this;
      const cardValues = v.kind === 'card' ? [...(this.registered || [])] : []; // what the vault typed: the only secrets the card-frame exception covers
      try {
        // VAULT2: with the tab, so the value stays hidden from the model for as long as the TAB lives (a hostile page can copy it; the next task on the tab must not see the copy)
        if (typeof hooks.registerSecret === 'function') for (const value of this.registered || []) { try { hooks.registerSecret(v.runId, value, {tabId: v.tabId, kind: (this.kinds && this.kinds[value]) || 'secret'}); } catch { /* the scrubber must not break the fill */ } }
      } finally {
        this.registered = null;
        this.kinds = null;
      }
      try {
        markWithheld({runId: v.runId, tabId: v.tabId, documentId: this.top ? `${this.top.frameId}:${this.top.loaderId}` : undefined, url: this.topUrl});
      } catch { /* ignore */ }
      // A saved card typed into a frame (the checkout's payment iframe) may be sent on to THAT frame's own origin when the order is placed: tell the quarantine sentinel which exact
      // origins the vault filled (never anything else), so an iframe checkout is not blocked as 'a card number leaving'.
      if (v.kind === 'card' && typeof hooks.allowSecretEgress === 'function') {
        // Only a frame of ANOTHER origin than the page (the merchant's own page is not a payment frame), bound to this tab, for the card values only.
        for (const t of this.targets || []) { const origin = normalizeOrigin(t.info && t.info.href); if (origin && origin !== this.topOrigin) { try { hooks.allowSecretEgress(v.runId, origin, {tabId: v.tabId, values: cardValues}); } catch { /* ignore */ } } }
      }
    }

    dispose() {
      for (const off of this.offs.splice(0)) { try { off(); } catch { /* ignore */ } }
      for (const sid of this.ownSessions) this.transport.send('Target.detachFromTarget', {sessionId: sid}).catch(() => {});
      this.ownSessions.clear();
      this.sessions.clear();
      try { this.transport.release(); } catch { /* ignore */ }
    }
  }

  // --- import -------------------------------------------------------------------------------------------------------------
  /**
   * "I exported it": which password exports are sitting in the Downloads folder. Names, browser, age and size only: never a path, never a row.
   * A file counts when its name looks like a browser's password export ("Chrome Passwords.csv", "Microsoft Edge Passwords (1).csv", "logins.csv", ...)
   * AND its first line (the column names, nothing else is read) has a website column and a password column. Newest first, at most 5, last 14 days.
   */
  // Browsers name theirs "Chrome Passwords.csv", "Microsoft Edge Passwords.csv", "logins.csv"; password managers "bitwarden_export_2026....csv", "1PasswordExport-....csv",
  // "lastpass_vault_export.csv", "Proton Pass_export.csv", "Dashlane-credentials.csv", "nordpass.csv"; Apple writes "Passwords.csv". The first line must still be a passwords header.
  const EXPORT_FILE = /^(?:(?:(chrome|chromium|microsoft edge|edge|brave|opera(?: gx)?|vivaldi|firefox|comet|dia|aside|arc|browseros)[ _-]+)?(?:passwords|logins)|[\w .-]*?(?:bitwarden|1password|lastpass|proton[ _-]?pass|dashlane|nordpass|keepass(?:xc)?)[\w .()-]*)(?: \(\d+\))?\.csv$/i;
  const EXPORT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
  const URL_COLUMNS = ['url', 'login_uri', 'website', 'web site', 'hostname', 'origin', 'address', 'login url', 'login_url'];
  const PASSWORD_COLUMNS = ['password', 'login_password', 'pass'];
  function readHeaderLine(file) {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      let text = buf.toString('utf8', 0, n);
      if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
      const cut = text.search(/[\r\n]/);
      return cut >= 0 ? text.slice(0, cut) : text.slice(0, 512);
    } catch { return ''; } finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } } }
  }
  function exportKind(header) {
    let cells;
    try { cells = (parseCsv(header + '\n')[0] || []).map(c => String(c).trim().toLowerCase()); } catch { return null; }
    if (!cells.some(c => URL_COLUMNS.includes(c)) || !cells.some(c => PASSWORD_COLUMNS.includes(c))) return null;
    if (cells.includes('httprealm') || cells.includes('formactionorigin')) return 'firefox';
    if (cells.includes('login_uri') && cells.includes('login_totp')) return 'bitwarden';
    if (cells.includes('additional_urls') || cells.includes('cardholdername')) return 'nordpass';
    if (cells.includes('createtime') && cells.includes('modifytime')) return 'proton';
    if (cells.includes('otpsecret') || cells.includes('username2')) return 'dashlane';
    if (cells.includes('grouping') && cells.includes('extra')) return 'lastpass';
    if (cells.includes('otpauth') && (cells.includes('archived') || cells.includes('tags'))) return '1password';
    if (cells.includes('otpauth')) return 'safari'; // Apple Passwords / Safari: Title,URL,Username,Password,Notes,OTPAuth
    if (cells.includes('group') && cells.includes('totp')) return 'keepassxc';
    return 'chromium';
  }
  /** The user's Downloads folder: Electron's own answer when running in the browser (it follows a moved folder), else <home>/Downloads. */
  function defaultDownloads() {
    try {
      const electron = require('electron');
      const dir = electron && electron.app && typeof electron.app.getPath === 'function' ? electron.app.getPath('downloads') : '';
      if (typeof dir === 'string' && dir) return dir;
    } catch { /* not running inside Electron (tests): fall through */ }
    return path.join(os.homedir(), 'Downloads');
  }
  // 1Password .1pux (a ZIP: "PK\x03\x04") and Bitwarden .json (an object with "items") have no CSV header line: they are recognised by their first bytes only.
  const ONEPUX_FILE = /^[\w .()-]*\.1pux$/i;
  const BITWARDEN_JSON_FILE = /^bitwarden[\w .()-]*\.json$/i;
  function nativeExportKind(file, name) {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(4096);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      if (ONEPUX_FILE.test(name)) return n >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04 ? '1password' : null;
      if (BITWARDEN_JSON_FILE.test(name)) { const head = buf.toString('utf8', 0, n).replace(/^\uFEFF/, '').trimStart(); return head.startsWith('{') && head.includes('"items"') ? 'bitwarden' : null; }
      return null;
    } catch { return null; } finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } } }
  }
  function findExports() {
    const dir = typeof downloadsDir === 'function' ? downloadsDir() : downloadsDir || defaultDownloads();
    let entries;
    try { entries = fs.readdirSync(dir, {withFileTypes: true}); } catch { return {files: []}; }
    const t = now();
    const files = [];
    for (const entry of entries) {
      if (entry.isFile() && (ONEPUX_FILE.test(entry.name) || BITWARDEN_JSON_FILE.test(entry.name))) {
        const nativeFile = path.join(dir, entry.name);
        let nst;
        try { nst = fs.statSync(nativeFile); } catch { continue; }
        if (nst.size < 16 || nst.size > (ONEPUX_FILE.test(entry.name) ? 64 * 1024 * 1024 : CSV_LIMITS.bytes) || t - nst.mtimeMs > EXPORT_MAX_AGE_MS) continue;
        const nativeKind = nativeExportKind(nativeFile, entry.name);
        if (nativeKind) files.push({name: entry.name, browser: nativeKind, minutesAgo: Math.max(0, Math.round((t - nst.mtimeMs) / 60000)), kb: Math.max(1, Math.round(nst.size / 1024))});
        continue;
      }
      const m = entry.isFile() && EXPORT_FILE.exec(entry.name);
      if (!m) continue;
      const file = path.join(dir, entry.name);
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      if (st.size < 16 || st.size > CSV_LIMITS.bytes || t - st.mtimeMs > EXPORT_MAX_AGE_MS) continue;
      const kind = exportKind(readHeaderLine(file));
      if (!kind) continue;
      const named = m[1] ? m[1].toLowerCase().replace('microsoft ', '') : '';
      const browser = ['chrome', 'chromium', 'edge', 'brave', 'firefox', 'opera', 'opera gx', 'vivaldi', 'comet', 'dia', 'aside', 'arc', 'browseros'].includes(named) ? named : kind !== 'chromium' ? kind : 'unknown';
      files.push({name: entry.name, browser, minutesAgo: Math.max(0, Math.round((t - st.mtimeMs) / 60000)), kb: Math.max(1, Math.round(st.size / 1024))});
    }
    files.sort((a, b) => a.minutesAgo - b.minutesAgo);
    return {files: files.slice(0, 5)};
  }

  const sumResults = batch => {
    let imported = 0, skipped = 0;
    const failed = [];
    for (const r of (batch && batch.results) || []) {
      if (r.status === 'imported') { imported += (r.count || 0) + (r.folders || 0); skipped += r.skipped || 0; }
      else if (r.status === 'failed') failed.push(r.category);
    }
    return {imported, skipped, ...(failed.length ? {failed} : {})};
  };
  const importsApi = {
    /** Browser profiles found on this PC (Chrome, Edge, Brave, Arc, Vivaldi, Opera, Opera GX, Comet, Dia, Aside, BrowserOS, Firefox, ...): [{id, name}]. */
    async sources() {
      if (!importer) return [];
      const found = await importer.discoverAsync();
      // Opera keeps one unnamed profile: "Opera", not "Opera - Opera".
      return found.map(s => ({id: s.id, name: s.name === s.browser ? s.name : `${s.browser} - ${s.name}`}));
    },
    /**
     * Bookmarks, history and the source's default search engine through the existing importer (counts and the engine name only).
     * `imported`/`skipped` count bookmarks and history; the search engine is reported on its own: `settings` (how many Acira settings the
     * import applied, which the importer records for Undo), `searchEngine` (google | duckduckgo | bing, only when one was applied) and
     * `unsupportedSearchEngine` (the other browser's default, by name, when Acira does not offer it and the setting was left alone).
     */
    async runBrowserImport(sourceId, profileId) {
      if (!importer) throw new Error('Importing browser data is not available.');
      const batch = importer.run(sourceId, ['bookmarks', 'history', 'preferences'], {profileId});
      const results = (batch && batch.results) || [];
      const counts = sumResults({results: results.filter(r => r.category !== 'preferences')});
      const prefs = results.find(r => r.category === 'preferences');
      const engine = batch && batch.importedSettings && batch.importedSettings.searchEngine;
      if (prefs && prefs.status === 'failed') counts.failed = [...(counts.failed || []), 'search engine'];
      return {
        ...counts,
        settings: prefs && prefs.status === 'imported' ? prefs.count || 0 : 0,
        ...(typeof engine === 'string' ? {searchEngine: engine} : {}),
        ...(prefs && typeof prefs.unsupportedSearchEngine === 'string' ? {unsupportedSearchEngine: prefs.unsupportedSearchEngine} : {}),
      };
    },
    /** Passwords from a CSV file at `filePath` (a Chrome/Edge/Brave password export): unlock with Windows Hello, parse, save, counts only. */
    async passwordsCsv(profileId, filePath) {
      if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !/\.(csv|txt|json|1pux)$/i.test(filePath)) throw new Error('Choose a .csv, .json or .1pux file exported from your browser or password manager.');
      let size;
      try { size = fs.statSync(filePath).size; } catch { throw new Error('That file could not be read.'); }
      if (size > (/\.1pux$/i.test(filePath) ? 64 * 1024 * 1024 : CSV_LIMITS.bytes)) throw new Error(/\.1pux$/i.test(filePath) ? 'This file is larger than 64 MB.' : 'This file is larger than 8 MB.');
      let parsed;
      try { parsed = parseExport(fs.readFileSync(filePath), path.basename(filePath)); } catch (error) { throw new Error(String((error && error.message) || 'That file could not be read.').slice(0, 200)); }
      const {unlockedByUs} = await openForListing(profileId);
      try {
        const vault = svc().vault;
        const existing = new Map(vault.all(profileId).map(item => [`${item.origin}\n${item.username}`, {password: item.password, hasTotp: Boolean(item.hasTotp)}]));
        const seen = new Set();
        let imported = 0, skipped = parsed.skipped;
        for (const entry of parsed.entries) {
          const key = `${entry.origin}\n${entry.username.trim()}`;
          const known = existing.get(key);
          // Same password is a skip, unless the file brings a 2FA key the vault does not have yet.
          if (seen.has(key) || (known && known.password === entry.password && !(entry.totp && !known.hasTotp))) { skipped++; continue; }
          seen.add(key);
          try { const saved = vault.save(profileId, entry); if (saved.created || saved.changed) imported++; else skipped++; } catch { skipped++; }
        }
        return {imported, skipped};
      } finally {
        if (unlockedByUs) await svc().lock();
      }
    },
    /**
     * I5 import hub: logins already read from another browser (never a file) -> the vault, behind one Windows Hello unlock. `entries` are {origin, username, password, note?, totp?}.
     * Returns {imported, skipped, ids}: `ids` are the items this call CREATED (Undo removes exactly those; edited items are not undone). Secrets are never returned or logged.
     */
    async savePasswords(profileId, entries) {
      if (!Array.isArray(entries)) throw new Error('There are no passwords to save.');
      const {unlockedByUs} = await openForListing(profileId);
      try {
        const vault = svc().vault;
        const existing = new Map(vault.all(profileId).map(item => [`${item.origin}\n${item.username}`, true]));
        let imported = 0, skipped = 0;
        const ids = [];
        for (const entry of entries) {
          const key = `${entry.origin}\n${String(entry.username || '').trim()}`;
          // A login the vault already has (same site and username) is never overwritten, so Undo has nothing to restore.
          if (existing.has(key)) { skipped++; continue; }
          try {
            const saved = vault.save(profileId, entry);
            if (saved.created) { imported++; ids.push(saved.id); } else skipped++;
            existing.set(key, entry.password);
          } catch { skipped++; }
        }
        return {imported, skipped, ids};
      } finally {
        if (unlockedByUs) await svc().lock();
      }
    },
    /** I5 import hub Undo: removes the vault items an import created (by id). Returns {removed}. */
    async removePasswords(profileId, ids) {
      if (!Array.isArray(ids) || !ids.length) return {removed: 0};
      const {unlockedByUs} = await openForListing(profileId);
      try {
        const vault = svc().vault;
        let removed = 0;
        for (const id of ids) { try { vault.remove(profileId, id); removed++; } catch { /* already gone */ } }
        return {removed};
      } finally {
        if (unlockedByUs) await svc().lock();
      }
    },
  };
  // The import hub (desktop/import-hub) is made by agent-main (it needs the agent store) and handed over once with setImportHub; import.hub then reaches it.
  let importHub = null;
  const setImportHub = hub => { importHub = hub || null; };

  /**
   * IPC import.csv for the panel: the existing, hardened passwords import (native file picker, one-shot token, counts).
   *   {step:'preview'} -> {token,total,new,update,same,skipped,name} | {cancelled:true} | {unreadable}
   *   {step:'apply', token} -> {added, updated, failed}      {step:'trash', token} -> {fileTrashed}
   * The vault is opened with one Windows Hello prompt for the preview and locked again after apply (or after 5 minutes).
   */
  async function importCsv(profileId, request) {
    const step = request && request.step;
    if (step === 'find') return findExports();
    const service = svc();
    const ctx = {profileId, window: win(), privateMode: false, current: () => true};
    const relock = async () => {
      if (!csvPending) return;
      const pending = csvPending; csvPending = null;
      timers.clearTimeout(pending.timer);
      if (pending.unlockedByUs) await service.lock();
    };
    if (step === 'preview') {
      await relock();
      const {unlockedByUs} = await openForListing(profileId);
      const result = await service.handle({type: 'passwords.import.preview'}, ctx);
      const body = (result && result.passwords) || {};
      if (!body.token) { if (unlockedByUs) await service.lock(); return body; }
      const timer = timers.setTimeout(() => { relock().catch(() => {}); }, IMPORT_RELOCK_MS);
      timer.unref && timer.unref();
      csvPending = {token: body.token, unlockedByUs, timer};
      return body;
    }
    // After apply the token stays valid (the vault stays open) so the plain-text file can be moved to the Recycle Bin or deleted; 'done' or the timer locks again.
    if (step === 'apply') {
      const result = await service.handle({type: 'passwords.import.apply', token: request.token}, ctx);
      const body = (result && result.passwords) || {};
      return {added: body.added || 0, updated: body.updated || 0, failed: body.failed || 0, ...(body.error ? {error: body.error} : {})};
    }
    if (step === 'trash' || step === 'delete') {
      const result = await service.handle({type: step === 'trash' ? 'passwords.import.trash-file' : 'passwords.import.delete-file', token: request.token}, ctx);
      await relock();
      return (result && result.passwords) || {};
    }
    if (step === 'done') { await relock(); return {done: true}; }
    throw new Error('Unknown import step.');
  }

  // --- 2FA keys (panel Settings > Passwords & cards) -------------------------------------------------------------------------
  // The seed goes IN (pasted text, or an otpauth:// QR scanned here in main) and never comes back out: replies carry {digits, period, algorithm, issuer?}.
  // A QR scan keeps its decoded link in this process under a one-shot token for five minutes; the panel only ever holds the token.
  const qrApi = qr || {
    async pickImage(window) {
      const {dialog} = require('electron');
      const result = await dialog.showOpenDialog(window || undefined, {title: 'Choose a QR code image', properties: ['openFile'], filters: [{name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp']}]});
      return result.canceled ? null : (result.filePaths && result.filePaths[0]) || null;
    },
    nativeImage: () => require('electron').nativeImage,
    clipboard: () => require('electron').clipboard,
  };
  let qrPending = null; // {token, uri, expires}
  const describeTotp = totp => ({digits: totp.digits, period: totp.period, algorithm: totp.algorithm, ...(totp.issuer ? {issuer: totp.issuer} : {})});
  async function withOpenVault(profileId, work) {
    const {unlockedByUs} = await openForListing(profileId);
    try { return await work(); } finally { if (unlockedByUs) await svc().lock(); }
  }
  async function totpIpc(profileId, request) {
    const ctx = {profileId, window: win(), privateMode: false, current: () => true};
    if (request.action === 'scan') {
      let found;
      try {
        if (request.source === 'clipboard') found = await qrLib.scanClipboard({clipboard: qrApi.clipboard(), nativeImage: qrApi.nativeImage()});
        else if (request.source === 'file') {
          const file = await qrApi.pickImage(win());
          if (!file) return {cancelled: true};
          found = qrLib.scanFile(file, {nativeImage: qrApi.nativeImage()});
        } else throw new Error('Choose a QR image file or the clipboard.');
      } catch (error) {
        throw new Error(error instanceof qrLib.QrError || error instanceof totpLib.TotpError || (error && error.message === 'Choose a QR image file or the clipboard.') ? error.message : 'That image could not be read.');
      }
      const token = crypto.randomBytes(16).toString('hex');
      qrPending = {token, uri: found.uri, expires: now() + 5 * 60 * 1000};
      return {token, ...describeTotp(found.totp)};
    }
    if (request.action === 'set' || request.action === 'remove') {
      if (typeof request.itemId !== 'string' || !/^[0-9a-f]{32}$/.test(request.itemId)) throw new Error('Choose a saved login.');
      let input = '';
      if (request.action === 'set') {
        if (typeof request.token === 'string') {
          if (!qrPending || qrPending.token !== request.token || qrPending.expires < now()) throw new Error('That scan expired. Scan the QR code again.');
          input = qrPending.uri;
        } else if (typeof request.input === 'string' && request.input.trim()) input = request.input;
        else throw new Error('Paste a 2FA setup key or scan a QR code.');
      }
      const result = await withOpenVault(profileId, () => svc().handle(request.action === 'set' ? {type: 'passwords.totp.set', id: request.itemId, input} : {type: 'passwords.totp.remove', id: request.itemId}, ctx));
      input = '';
      const body = (result && result.passwords) || {};
      if (body.denied) throw new Error(body.denied.message || `${VERIFIER} did not confirm it is you.`);
      if (body.error) throw new Error(body.error.message || 'The 2FA key could not be saved.');
      if (request.action === 'set') qrPending = null;
      return {ok: true, ...(body.totp || {})};
    }
    throw new Error('Unknown 2FA request.');
  }

  /** Forget what this run was holding (a generated password nobody saved, a two-page sign-in step): call when a run ends. */
  function forgetRun(runId) {
    for (const key of [...generated.keys()]) if (key.startsWith(`${runId}|`)) generated.delete(key);
    for (const key of [...twoStep.keys()]) if (key.startsWith(`${runId}|`)) twoStep.delete(key);
  }

  function dispose() { try { if (offTabClosed) offTabClosed(); } catch { /* ignore */ } try { if (bridges) bridges.dispose(); } catch { /* ignore */ } withheld.clear(); generated.clear(); twoStep.clear(); qrPending = null; }

  const CSV_STEPS = new Set(['preview', 'apply', 'trash', 'delete', 'done', 'find']);
  /**
   * Panel IPC for the names this module owns: vault.meta, import.sources, import.run, import.csv (payloads in .scratch/builders/V.md).
   * `ctx.profileId` is the browser profile the panel is working in; without it the host's active profile is used.
   */
  async function ipc(name, payload, ctx = {}) {
    const request = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const needProfile = async () => {
      const id = ctx.profileId || (typeof host.activeProfileId === 'function' ? await host.activeProfileId() : null);
      if (typeof id !== 'string' || !id) throw new Error('No browser profile is active.');
      return id;
    };
    switch (name) {
      case 'vault.meta': return meta(await needProfile(), {unlock: request.unlock === true});
      case 'vault.totp': return totpIpc(await needProfile(), request);
      case 'vault.item': {
        // Per-item actions from the panel. restorePrevious: the previous password comes back (history of the last five), one Windows Hello.
        if (typeof request.itemId !== 'string' || !/^[0-9a-f]{32}$/.test(request.itemId)) throw new Error('Unknown request.');
        if (request.action === 'nickname') {
          // VAU-2: a short optional name for a login ("Work"). Not a secret, but it rewrites the sealed record, so it asks Windows Hello like any edit.
          if (typeof request.nickname !== 'string' || request.nickname.length > 80) throw new Error('Enter a short nickname.');
          const profileId = await needProfile();
          const result = await withOpenVault(profileId, () => svc().handle({type: 'passwords.update', id: request.itemId, nickname: request.nickname}, {profileId, window: win(), privateMode: false, current: () => true}));
          const body = (result && result.passwords) || {};
          if (body.denied) throw new Error(body.denied.message || `${VERIFIER} did not confirm it is you.`);
          if (body.error) throw new Error(body.error.message || 'The nickname could not be saved.');
          return {ok: true, nickname: cleanNickname(request.nickname)};
        }
        if (request.action !== 'restorePrevious') throw new Error('Unknown request.');
        const profileId = await needProfile();
        const result = await withOpenVault(profileId, () => svc().handle({type: 'passwords.restorePrevious', id: request.itemId}, {profileId, window: win(), privateMode: false, current: () => true}));
        const body = (result && result.passwords) || {};
        if (body.denied) throw new Error(body.denied.message || `${VERIFIER} did not confirm it is you.`);
        if (body.error) throw new Error(body.error.message || 'The previous password could not be restored.');
        return {ok: true, restored: true, historyCount: body.historyCount || 0};
      }
      case 'vault.bridges': {
        if (!bridges) throw new Error('Connected password managers are not available in this build.');
        const profileId = await needProfile();
        return bridges.ipc(request, {copyToAcira: entry => copyBridgeLogin(profileId, entry)});
      }
      case 'vault.bitwarden': { // the first, Bitwarden-only channel: kept as an alias
        const bw = bridges && bridges.bridges().find(b => b.id === 'bitwarden');
        if (!bw || !bw.legacy) throw new Error('Bitwarden is not available in this build.');
        const profileId = await needProfile();
        return bw.legacy.ipc(request, {copyToAcira: entry => copyBridgeLogin(profileId, entry)});
      }
      case 'import.sources': return importsApi.sources();
      case 'import.run': {
        if (typeof request.sourceId !== 'string' || !request.sourceId || request.sourceId.length > 64) throw new Error('Choose a browser profile to import from.');
        return importsApi.runBrowserImport(request.sourceId, await needProfile());
      }
      case 'import.hub': {
        if (!importHub) throw new Error('Importing browser data is not available in this build.');
        return importHub.handle(request, {profileId: await needProfile()});
      }
      case 'import.csv': {
        if (!CSV_STEPS.has(request.step) || (request.step !== 'preview' && request.step !== 'done' && request.step !== 'find' && !/^[0-9a-f]{32}$/.test(String(request.token || '')))) throw new Error('That import step is not valid.');
        return importCsv(await needProfile(), {step: request.step, token: request.token});
      }
      default: throw new Error('Unknown request.');
    }
  }

  return {list, hasSavedLoginForSite, meta, fill, importCsv, findExports, imports: importsApi, setImportHub, ipc, openForListing, isCaptureWithheld, clearCaptureWithheld: tabId => withheld.delete(tabId), forgetRun, dispose};
}

module.exports = {createVaultFill, createTotpFreshness, totpMinValidMs, TOTP_MIN_VALID_MS, FillError, maskUsername, loginMeta, cardMeta, formatExp, toToolErr, classifyCardField, partFromText, frameOriginProblem, otpFieldKind, usernameFieldKind, OWNER};
