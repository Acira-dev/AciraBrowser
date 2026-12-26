'use strict';
// What an extension can access, in words (install review, permissions.request, "What it can access"): no raw permission names or host patterns in any
// language, host patterns grouped into one line, file addresses left out, and no outdated "availability must be verified" notes (websites hunt, 2 Nov).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const i18n = require('../desktop/i18n.cjs'), tx = require('../desktop/browser-services/tx.cjs');
const {describe, accessLines, PERMISSION_IDS, SILENT_PERMISSIONS, reviewDetail} = require('../desktop/browser-services/extension-manager.cjs');
const {knownPermissions} = require('../desktop/browser-services/extension-permission-table.cjs');
const LOCALES = ['en', 'es', 'fr', 'de', 'pt-BR', 'it', 'ja', 'zh-CN', 'ar', 'tr', 'ru', 'ko', 'hi'];
const catalog = locale => JSON.parse(fs.readFileSync(path.join(__dirname, `../src/i18n/${locale}.json`), 'utf8'));
const use = locale => tx.setTranslator({t: (id, params) => { i18n.setMainLocale(locale, 'en-US'); return i18n.tm(id, params); }, locale: () => i18n.setMainLocale(locale, 'en-US')});
test.after(() => tx.setTranslator(null));
// The manifests of the five Web Store extensions the hunt installed (their permission and host lists).
const DARK_READER = {manifest_version: 3, name: 'Dark Reader', version: '4.9.134', permissions: ['alarms', 'contextMenus', 'storage', 'tabs', 'fontSettings', 'scripting'], host_permissions: ['*://*/*'], content_scripts: [{matches: ['<all_urls>']}]};
const BITWARDEN = {manifest_version: 3, name: 'Bitwarden', version: '2026.10.1', permissions: ['activeTab', 'alarms', 'clipboardRead', 'clipboardWrite', 'contextMenus', 'idle', 'nativeMessaging', 'notifications', 'offscreen', 'scripting', 'storage', 'tabs', 'unlimitedStorage', 'webNavigation', 'webRequest', 'webRequestAuthProvider', 'sidePanel'], host_permissions: ['https://*/*', 'http://*/*'], content_scripts: [{matches: ['*://*/*', 'file:///*']}]};
const UBOL = {manifest_version: 3, name: 'uBlock Origin Lite', version: '2026.1026.1812', permissions: ['activeTab', 'declarativeNetRequest', 'declarativeNetRequestWithHostAccess', 'scripting', 'storage', 'userScripts'], host_permissions: ['<all_urls>']};
const VIMIUM = {manifest_version: 3, name: 'Vimium', version: '2.4.2', permissions: ['tabs', 'bookmarks', 'history', 'storage', 'sessions', 'notifications', 'scripting', 'favicon', 'webNavigation', 'search', 'clipboardRead', 'clipboardWrite'], content_scripts: [{matches: ['<all_urls>']}, {matches: ['file:///*']}]};
const RAW = /\b(fontSettings|clipboardRead|unlimitedStorage|userScripts|webRequestAuthProvider|nativeMessaging|declarativeNetRequest\w*|sidePanel)\b|\*:\/\/|file:\/\/|<all_urls>|availability must be verified|ext\.(perm|note)\./;

test('every permission the engine knows has words, in every language', () => {
  for (const name of Object.keys(knownPermissions())) assert.ok(PERMISSION_IDS[name] || SILENT_PERMISSIONS.has(name), name + ' has neither words nor Chrome\'s silence');
  const [en, ...others] = LOCALES.map(catalog);
  for (const id of new Set([...Object.values(PERMISSION_IDS), 'ext.perm.site', 'ext.perm.sites', 'ext.perm.sites2', 'ext.perm.sites3', 'ext.perm.sessionsTabs', 'ext.reviewCan', 'ext.perm.other', 'ext.note.nativeMessaging'])) {
    assert.ok(en[id], id);
    others.forEach((c, index) => assert.ok(c[id] && (c[id] !== en[id] || en[id].length <= 14), LOCALES[index + 1] + ' ' + id));
  }
});

test('the hunt\'s five extensions: their review lines are words, sites are one line, file access and stale notes are gone', () => {
  use('en');
  const lines = manifest => describe({id: 'x', manifest}).access;
  // REVIEW H43: Chrome's warnings, and only those (its permissions list): storage, alarms, context menus, fonts and scripting warn of nothing; tabs is inside "all your data"
  assert.deepEqual(lines(DARK_READER), ['Read and change all your data on all websites']);
  const bitwarden = describe({id: 'x', manifest: BITWARDEN});
  assert.deepEqual(bitwarden.access, ['Read and change all your data on all websites', 'Read data you copy and paste', 'Modify data you copy and paste', 'Communicate with cooperating native applications', 'Display notifications']);
  assert.deepEqual(bitwarden.supportWarnings, ['Some of its features need its desktop app on this computer.'], 'the only note left, and in words');
  const ubol = describe({id: 'x', manifest: UBOL});
  assert.deepEqual(ubol.access, ['Read and change all your data on all websites', 'Block content on any page']);
  assert.deepEqual(ubol.supportWarnings, [], 'declarativeNetRequest and sidePanel work now: no "availability must be verified" line');
  assert.deepEqual(lines(VIMIUM), ['Read and change all your data on all websites', 'Read and change your bookmarks', 'Read data you copy and paste', 'Modify data you copy and paste', 'Read the icons of the websites you visit', 'Read and change your browsing history on all signed-in devices', 'Display notifications']);
  assert.deepEqual(lines({manifest_version: 3, name: 'S', version: '1', permissions: ['storage']}), [], 'storage alone warns of nothing: no list');
  assert.deepEqual(lines({manifest_version: 3, name: 'S', version: '1', permissions: ['tabs', 'sessions']}), ['Read your browsing history on all your signed-in devices']);
  for (const locale of LOCALES) {
    use(locale);
    for (const manifest of [DARK_READER, BITWARDEN, UBOL, VIMIUM]) { const d = describe({id: 'x', manifest}); for (const line of [...d.access, ...d.supportWarnings]) { assert.doesNotMatch(line, RAW, `${locale} ${manifest.name}: ${line}`); assert.ok(!(line in knownPermissions()), `${locale} ${manifest.name}: raw name ${line}`); } }
  }
});

test('host patterns: grouped into one line, deduplicated across schemes, at most five named; file addresses never listed', () => {
  use('en');
  const t = tx.t;
  assert.deepEqual(accessLines(t, {origins: ['https://mail.example.com/*', 'http://mail.example.com/*']}), ['• Read and change your data on mail.example.com']);
  assert.deepEqual(accessLines(t, {origins: ['https://*.github.com/*', 'https://gist.example.org/*', 'file:///*']}), ['• Read and change your data on github.com and gist.example.org']);
  assert.deepEqual(accessLines(t, {origins: ['https://a.example/*', 'https://b.example/*', 'https://c.example/*']}), ['• Read and change your data on a.example, b.example, and c.example']);
  const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(name => `https://${name}.example/*`);
  assert.deepEqual(accessLines(t, {origins: many}), ['• Read and change your data on a number of websites']);
  // the review: Chrome's "It can:" over the list, and no list (nor header) when nothing warns
  assert.equal(reviewDetail(t, {profile: 'Personal', access: '', notes: ''}), 'For the Personal profile.\n\nIt cannot open files on this PC.'.replace('PC', t('ext.reviewDetail', {profile: '', access: '', notes: ''}).match(/this (\S+)\.$/)[1]));
  assert.match(reviewDetail(t, {profile: 'Personal', access: '• Display notifications', notes: ''}), /^For the Personal profile\.\n\nIt can:\n• Display notifications\n\nIt cannot open files on this \S+\.$/);
  assert.deepEqual(accessLines(t, {origins: ['file:///*']}), [], 'no line for file addresses (the review says it cannot open files)');
  assert.deepEqual(accessLines(t, {permissions: ['runtime', 'menus', 'experimentalThing']}), ['• Use browser features Acira doesn’t have (those parts won’t work)'], 'names the engine does not know share one line');
});
