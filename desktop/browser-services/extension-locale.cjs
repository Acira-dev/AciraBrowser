'use strict';
// The language extensions read: chrome.i18n.getMessage and the _locales folder it uses, chrome.i18n.getUILanguage(), the manifest's __MSG_...__ names. In Chromium these
// follow the browser's interface language. Here they follow the language chosen in Settings › Languages ("Same as Windows" follows the system's).
//
// Why Acira answers this itself: the engine (Electron's extension loader) picks the message language when it loads an extension, and it takes it from nothing the app can
// reach: with `--lang=de` as a real command-line switch, with -AppleLanguages (de), with LC_ALL=de_DE.UTF-8, with the ICU default German, an extension still loads its
// English folder (measured, bare engine, 5 Dec). Only chrome.i18n.getUILanguage() in a page followed `--lang`, and `--lang` also changes navigator.languages and the
// Accept-Language header every website gets, which this change must not touch. So the pages and workers of an extension ask here (a synchronous IPC, one answer per
// context: ext-api/locale-renderer.cjs) and read the folder of the chosen language themselves, the way Chromium's own bundle does:
//   the folders tried, most specific first (extension_l10n_util.cc GetAllFallbackLocales): de_DE, de, then the extension's default_locale;
//   a message is looked up by lower-cased name; $name$ is its placeholder's content, $1..$9 the call's substitutions, $$ one dollar sign;
//   @@extension_id, @@ui_locale, @@bidi_dir, @@bidi_reversed_dir, @@bidi_start_edge, @@bidi_end_edge are predefined.
// Nothing about the platform is involved: the same on Windows, Linux and Mac. What websites read (navigator.language, navigator.languages, Accept-Language) is not touched here.
const fs = require('node:fs'), path = require('node:path');

const CHANNEL = 'acira:extension-i18n';
const MAX_FILE = 2 * 1024 * 1024;
/** Interface languages Acira ships (src/i18n/locales.ts; tests/extension-locale.test.ts keeps this equal) -> the tag chrome.i18n.getUILanguage() answers. */
const SHIPPED = {en: 'en-US', es: 'es', fr: 'fr', de: 'de', 'pt-BR': 'pt-BR', it: 'it', ja: 'ja', 'zh-CN': 'zh-CN', ar: 'ar', tr: 'tr', ru: 'ru', ko: 'ko', hi: 'hi'};
const RTL = new Set(['ar', 'fa', 'he', 'iw', 'ur', 'ps', 'sd', 'ug', 'yi', 'ckb', 'dv']);

/** The language extensions get, as a tag ('de', 'zh-CN', 'en-US'): the one chosen in Settings, else the system's. */
function uiTag(setting, systemTag) {
  const wanted = typeof setting === 'string' ? setting.trim().toLowerCase() : '';
  const code = Object.keys(SHIPPED).find(key => key.toLowerCase() === wanted);
  if (code) return SHIPPED[code];
  const system = typeof systemTag === 'string' && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(systemTag) ? systemTag.replace('_', '-') : 'en-US';
  return system;
}
const isEnglish = tag => /^en(?:[-_]|$)/i.test(tag);

/** Chromium's fallback list for an application locale ('zh-CN' -> zh_CN, zh), as folder names. */
function fallbackFolders(tag) {
  const normal = String(tag).replace('-', '_'), list = [normal], cut = normal.indexOf('_');
  if (cut > 0) list.push(normal.slice(0, cut));
  return list;
}

const withoutBom = text => (text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text);
function readJson(file) {
  try { if (fs.statSync(file).size > MAX_FILE) return null; const value = JSON.parse(withoutBom(fs.readFileSync(file, 'utf8'))); return value && typeof value === 'object' ? value : null; } catch { return null; }
}
/** The extension's _locales folder names as they are on disk, matched without regard to case ('zh_cn' for zh_CN). */
function localeFolders(root) {
  try { return fs.readdirSync(path.join(root, '_locales'), {withFileTypes: true}).filter(entry => entry.isDirectory()).map(entry => entry.name); } catch { return []; }
}
const clean = name => String(name).replace(/[^A-Za-z0-9_-]/g, '');

/** The messages of one folder: {lowercased name: {message, placeholders: {lowercased: content}}}; entries that are not a message are left out. */
function readMessages(root, folder) {
  const raw = readJson(path.join(root, '_locales', folder, 'messages.json')), out = Object.create(null);   // null-prototype maps: a message may be called constructor or __proto__
  if (!raw) return out;
  for (const [name, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== 'object' || typeof entry.message !== 'string') continue;
    const placeholders = Object.create(null);
    if (entry.placeholders && typeof entry.placeholders === 'object') for (const [key, holder] of Object.entries(entry.placeholders)) if (holder && typeof holder.content === 'string') placeholders[key.toLowerCase()] = holder.content;
    out[name.toLowerCase()] = Object.keys(placeholders).length ? {message: entry.message, placeholders} : {message: entry.message};
  }
  return out;
}

/** Messages in the order Chromium reads them: the language's own folders, then the default_locale; the first folder that has a name wins. */
function mergedMessages(root, manifest, tag) {
  const present = localeFolders(root), byLower = new Map(present.map(name => [name.toLowerCase(), name]));
  const wanted = [...fallbackFolders(tag)];
  const base = typeof manifest.default_locale === 'string' ? clean(manifest.default_locale) : '';
  if (base && !wanted.some(name => name.toLowerCase() === base.toLowerCase())) wanted.push(base);
  const merged = Object.create(null);
  for (const name of wanted) {
    const folder = byLower.get(name.toLowerCase());
    if (!folder) continue;
    for (const [key, entry] of Object.entries(readMessages(root, folder))) if (!(key in merged)) merged[key] = entry;
  }
  return merged;
}

/** `$name$` -> the placeholder's content, `$$` -> `$` (message_bundle.cc ReplacePlaceholders). A name with no placeholder stays as written. */
const own = Object.prototype.hasOwnProperty;
const withPlaceholders = entry => entry.message.replace(/\$\$|\$([A-Za-z0-9_@]+)\$/g, (whole, name) => {
  if (whole === '$$') return '$';
  const content = entry.placeholders && own.call(entry.placeholders, name.toLowerCase()) ? entry.placeholders[name.toLowerCase()] : undefined;
  return typeof content === 'string' ? content : whole;
});

function predefined(extensionId, tag) {
  const folder = String(tag).replace('-', '_'), rtl = RTL.has(folder.split('_')[0].toLowerCase());
  return {'@@extension_id': extensionId, '@@ui_locale': folder, '@@bidi_dir': rtl ? 'rtl' : 'ltr', '@@bidi_reversed_dir': rtl ? 'ltr' : 'rtl', '@@bidi_start_edge': rtl ? 'right' : 'left', '@@bidi_end_edge': rtl ? 'left' : 'right'};
}

/** Every string in the raw manifest that holds __MSG_name__, as [path, localized string]; a name the folders do not have stays as written (the engine's text then stands). */
function manifestPatches(raw, messages, extensionId, tag) {
  const fixed = predefined(extensionId, tag), patches = [];
  const text = value => value.replace(/__MSG_([A-Za-z0-9_@]+)__/g, (whole, name) => {
    const key = name.toLowerCase();
    if (own.call(fixed, key)) return fixed[key];
    return messages && own.call(messages, key) ? withPlaceholders(messages[key]) : whole;
  });
  const walk = (value, trail) => {
    if (typeof value === 'string') { if (value.includes('__MSG_')) { const next = text(value); if (next !== value) patches.push([trail, next]); } return; }
    if (Array.isArray(value)) { value.forEach((item, index) => walk(item, [...trail, index])); return; }
    if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) walk(item, [...trail, key]);
  };
  walk(raw, []);
  return patches;
}

const cache = new Map();   // root -> {signature, tag, payload}
const signatureOf = (root, manifestFile, folders) => {
  const parts = [];
  for (const file of [manifestFile, ...folders]) { try { const stat = fs.statSync(file); parts.push(file + ':' + stat.mtimeMs + ':' + stat.size); } catch { parts.push(file + ':none'); } }
  return parts.join('|');
};

/**
 * What an extension's pages and workers need, for the language `setting` (null for an extension that needs nothing, e.g. English: the engine's own answers already are English).
 * {ui, messages, patches}: ui the tag chrome.i18n.getUILanguage() answers, messages the merged folder contents, patches the manifest's localized strings.
 */
function payloadFor({root, extensionId, setting, systemTag}) {
  const tag = uiTag(setting, systemTag);
  if (isEnglish(tag)) return {ui: tag, messages: null, patches: [], predefined: null};   // the engine's own answers are English: nothing is read from the disk
  const manifestFile = path.join(root, 'manifest.json'), raw = readJson(manifestFile);
  if (!raw) return {ui: tag, messages: null, patches: [], predefined: null};
  const folders = localeFolders(root).map(name => path.join(root, '_locales', name, 'messages.json'));
  const signature = signatureOf(root, manifestFile, folders), kept = cache.get(root);
  if (kept && kept.signature === signature && kept.tag === tag && kept.id === extensionId) return kept.payload;
  const messages = mergedMessages(root, raw, tag);
  const payload = {ui: tag, messages: Object.keys(messages).length ? messages : null, patches: manifestPatches(raw, messages, extensionId, tag), predefined: predefined(extensionId, tag)};
  cache.set(root, {signature, tag, id: extensionId, payload});
  while (cache.size > 64) cache.delete(cache.keys().next().value);
  return payload;
}

/** The name (or `field`: 'description') an extension is listed under (Extensions page, dialogs): its manifest text in the chosen language, else `fallback`. */
function nameFor({root, extensionId, setting, systemTag, fallback, field = 'name'}) {
  try {
    const hit = payloadFor({root, extensionId, setting, systemTag}).patches.find(([trail]) => trail.length === 1 && trail[0] === field);
    return hit ? hit[1] : fallback;
  } catch { return fallback; }
}

/** The extension's manifest with its __MSG_ strings in the chosen language (a copy; the engine's own is left as it is). Acira's own lists read it: Settings › Shortcuts, chrome.action.getTitle. */
function localizedManifest(extension) {
  try {
    const manifest = extension && extension.manifest;
    if (!manifest || typeof manifest !== 'object' || !extension.path) return manifest;
    const {setting, systemTag} = current(), patches = payloadFor({root: extension.path, extensionId: extension.id, setting, systemTag}).patches;
    if (!patches.length) return manifest;
    const copy = JSON.parse(JSON.stringify(manifest));
    for (const [trail, value] of patches) {
      let at = copy;
      for (let i = 0; i < trail.length - 1 && at && typeof at === 'object'; i++) at = at[trail[i]];
      if (at && typeof at === 'object' && Object.prototype.hasOwnProperty.call(at, trail[trail.length - 1])) at[trail[trail.length - 1]] = value;
    }
    return copy;
  } catch { return extension && extension.manifest; }
}

let source = () => ({setting: undefined, systemTag: 'en-US'}), listening = false;
/** main.cjs gives the live source: {setting: Settings › Languages value, systemTag: app.getLocale()}. Read at every answer, so a change reaches the next page or worker that starts. */
function setSource(next) { if (typeof next === 'function') source = next; }
const current = () => { try { return source() || {}; } catch { return {}; } };
const nameNow = (extension, fallback, field = 'name') => { const {setting, systemTag} = current(); return nameFor({root: extension && extension.path, extensionId: extension && extension.id, setting, systemTag, fallback, field}); };

/** The synchronous question an extension page or worker asks (ipcRenderer.sendSync(CHANNEL)): answered only for the extension that asks, in its own session. */
function answer(event, ipc = {}) {
  try {
    const sender = event.sender, frameUrl = String((event.senderFrame && event.senderFrame.url) || (sender && sender.getURL && sender.getURL()) || ''), match = /^chrome-extension:\/\/([a-p]{32})(?:\/|$)/.exec(frameUrl);
    const extension = match && sender && sender.session && sender.session.extensions && sender.session.extensions.getExtension(match[1]);
    if (!extension) return null;
    const {setting, systemTag} = current();
    return payloadFor({root: extension.path, extensionId: extension.id, setting, systemTag});
  } catch { return null; }
}
function listen(ipcMain) {
  if (listening) return;
  try { if (!ipcMain || typeof ipcMain.on !== 'function') return; ipcMain.on(CHANNEL, (event) => { event.returnValue = answer(event); }); listening = true; } catch { /* no ipc here (a unit test) */ }
}

module.exports = {localizedManifest, current, CHANNEL, SHIPPED, uiTag, isEnglish, fallbackFolders, mergedMessages, manifestPatches, withPlaceholders, predefined, payloadFor, nameFor, nameNow, setSource, listen, answer};
