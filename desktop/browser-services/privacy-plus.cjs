'use strict';
const {t}=require('./tx.cjs');
// Advanced anti-tracking choices that go beyond list blocking: CNAME uncloaking (F15), skipping tracking redirects (F16)
// and fingerprint protection (F58). Application-wide, applied live (fingerprint protection from the next page load).
// `pagesUnchanged`: "Keep web pages unchanged" (15.1, page-changes.cjs), for every website; off. One website: the site panel (content-blocking.cjs).
// `passkeys`: may sites ask Windows for a passkey or security key. Off for everyone from 28 Oct (R3-37: sign-in pages' background requests
// opened Windows Security's passkey dialog again and again); the guard has since let only a request a press asked for reach Windows, so
// Beta 15 turns it on for Windows. Elsewhere it stays off (a Mac has no such choice; Linux keeps its own WebAuthn answers).
// The file names the choices the person made (`chosen`): set() writes the whole choice, so before Beta 15 a stored passkeys:false was the
// default as often as the person's own "off". A stored value the person did not choose reads as this platform's default; one they chose
// stays. Open pages follow at their next passkey call.
const fs = require('node:fs'), path = require('node:path'), { randomUUID } = require('node:crypto'), { readJsonFile } = require('../atomic-file.cjs');
const FINGERPRINT_LEVELS = Object.freeze(['off', 'standard', 'strict']);
const defaultsFor = platform => Object.freeze({ cnameUncloaking: true, skipTrackingRedirects: true, stripTrackingParams: true, deAmp: true, fingerprint: 'standard', phishingLists: true, pageWarnings: true, passkeys: platform === 'win32', pagesUnchanged: false });
/** This platform's defaults. */
const DEFAULTS = defaultsFor(process.platform);
/** Choices whose stored value counts only when the person made it (their default changed after files had been written with the old one). */
const CHOSEN_ONLY = Object.freeze(['passkeys']);
function normalize(value, base = DEFAULTS) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Choose valid anti-tracking settings.');
  const next = { ...base };
  for (const key of Object.keys(value)) {
    if (!(key in DEFAULTS)) throw new Error('Unknown anti-tracking setting.');
    if (key === 'fingerprint') { if (!FINGERPRINT_LEVELS.includes(value.fingerprint)) throw new Error('Choose off, standard or strict fingerprint protection.'); } else if (typeof value[key] !== 'boolean') throw new Error('Choose on or off.');
    next[key] = value[key];
  }
  return Object.freeze(next);
}
function createPrivacyPlus({ directory, fileSystem = fs, platform = process.platform }) {
  const base = platform === process.platform ? DEFAULTS : defaultsFor(platform);
  const file = path.join(directory, 'privacy-plus.json'); let saved = base, chosen = [];
  // A missing or damaged file means the defaults; a damaged one is kept aside first (atomic-file.cjs readJsonFile).
  try {
    const document = readJsonFile(file, { maxBytes: 4096, fileSystem });
    if (document?.version === 1) {
      chosen = Array.isArray(document.chosen) ? document.chosen.filter(key => typeof key === 'string' && key in DEFAULTS) : [];
      const choice = normalize(document.choice, base), kept = { ...choice };
      for (const key of CHOSEN_ONLY) if (!chosen.includes(key)) kept[key] = base[key];
      saved = Object.freeze(kept);
    }
  } catch { /* choices this Acira does not know: the defaults */ }
  return {
    get: () => saved,
    set(patch) {
      const next = normalize(patch, saved), temp = file + '.' + randomUUID() + '.tmp';
      const made = [...new Set([...chosen, ...Object.keys(patch)])];
      try { fileSystem.mkdirSync(directory, { recursive: true }); fileSystem.writeFileSync(temp, JSON.stringify({ version: 1, choice: next, chosen: made }), { encoding: 'utf8', flag: 'wx', mode: 0o600 }); fileSystem.renameSync(temp, file); } catch { throw new Error('Anti-tracking settings could not be saved. Check that Acira can write to its profile and try again.'); } finally { try { fileSystem.unlinkSync(temp); } catch { } }
      saved = next; chosen = made; return saved;
    },
    defaults: () => base
  };
}
/** Rows for the Settings overview, in plain words; `stats` come from the running modules. */
function privacyPlusRows(settings, stats = {}) {
  const cname = stats.cname || {}, debounce = stats.debounce || {}, nav = stats.navigation || {};
  const state = flag => flag ? 'on' : 'off';
  return [
    { id: 'cname-uncloaking', title: t('privacy.cname.title'), state: state(settings.cnameUncloaking), detail: settings.cnameUncloaking ? (cname.cloaked ? t('privacy.cname.onCaught', { count: cname.cloaked }) : t('privacy.cname.on')) : t('privacy.cname.off') },
    { id: 'tracking-redirects', title: t('privacy.redirects.title'), state: state(settings.skipTrackingRedirects), detail: settings.skipTrackingRedirects ? (debounce.debounced ? t('privacy.redirects.onSkipped', { count: debounce.debounced }) : t('privacy.redirects.on')) : t('privacy.redirects.off') },
    { id: 'tracking-params', title: t('privacy.params.title'), state: state(settings.stripTrackingParams), detail: settings.stripTrackingParams ? (nav.stripped ? t('privacy.params.onCleaned', { count: nav.stripped }) : t('privacy.params.on')) : t('privacy.params.off') },
    { id: 'de-amp', title: t('privacy.amp.title'), state: state(settings.deAmp), detail: settings.deAmp ? (nav.deAmped ? t('privacy.amp.onOpened', { count: nav.deAmped }) : t('privacy.amp.on')) : t('privacy.amp.off') },
    { id: 'fingerprint', title: t('privacy.fingerprint.title'), state: settings.fingerprint === 'off' || settings.pagesUnchanged ? 'off' : 'on', detail: settings.pagesUnchanged && settings.fingerprint !== 'off' ? t('antiTracking.fingerprintUnchanged') : t({ off: 'privacy.fingerprint.off', standard: 'privacy.fingerprint.standard', strict: 'privacy.fingerprint.strict' }[settings.fingerprint]) }
  ];
}
module.exports = { createPrivacyPlus, privacyPlusRows, DEFAULTS, FINGERPRINT_LEVELS, defaultsFor };
