/** The main process's side of the catalog (menus, toasts, dialogs). Built to desktop/i18n.cjs with every catalog inside the bundle.
 *  Only English (the fallback) is built at start; another language is built the first time it is the one in use. Each `require` of a
 *  catalog is a lazily run module in the esbuild bundle, so the twelve unused catalogs stay unparsed text instead of live objects
 *  (R4-37: all thirteen as objects held about 10 MB of the main process's heap; English alone 0.4 MB). */
import { createRequire } from 'node:module';
// (named imports under their own names: a bare `path` or `fs` here would rename the same names in main.cjs's bundle)
import { readFileSync as readAgentFile } from 'node:fs';
import { join as joinAgentPath } from 'node:path';
import { brotliDecompressSync as unpackAgentFile } from 'node:zlib';
import en from './en.json';
import { format, type Params } from './format';
import { resolveLocale, type LocaleCode } from './locales';
import { platformCatalogText, systemId } from './platform';
import { createSaid } from './said';

export type MessageId = keyof typeof en;
type Catalog = Record<string, string>;
// In the bundle `require` is esbuild's (the literal paths below are what puts each catalog in the bundle as a lazily run module).
// Run from source as ES modules (the tsx tests, from the repository root) there is no `require`, and Node's own reads the same files.
// (No module-URL lookup here: the release bundle is CommonJS and must build without warnings.)
const fromSource = typeof require === 'function' ? null : createRequire(process.cwd() + '/src/i18n/main.ts');
const pick = (bundled: () => Catalog, file: string): (() => Catalog) => fromSource ? () => fromSource(file) as Catalog : bundled;
const load: Record<Exclude<LocaleCode, 'en'>, () => Catalog> = {
  es: pick(() => require('./es.json'), './es.json'), fr: pick(() => require('./fr.json'), './fr.json'), de: pick(() => require('./de.json'), './de.json'),
  'pt-BR': pick(() => require('./pt-BR.json'), './pt-BR.json'), it: pick(() => require('./it.json'), './it.json'), ja: pick(() => require('./ja.json'), './ja.json'),
  'zh-CN': pick(() => require('./zh-CN.json'), './zh-CN.json'), ar: pick(() => require('./ar.json'), './ar.json'), tr: pick(() => require('./tr.json'), './tr.json'),
  ru: pick(() => require('./ru.json'), './ru.json'), ko: pick(() => require('./ko.json'), './ko.json'), hi: pick(() => require('./hi.json'), './hi.json'),
};
const catalogs: Partial<Record<LocaleCode, Catalog>> = { en };
const catalog = (code: LocaleCode): Catalog => catalogs[code] ??= code === 'en' ? en : load[code]();
let locale: LocaleCode = 'en';

/** The agent's messages (src/i18n/agent/keys.json): a packaged build keeps them out of the catalogs above and writes each language's as <folder>/<code>.json.br (scripts/agent-messages.mjs). The gate gives the folder
 *  when the agent is turned on; until then, and in a source run (whole catalogs), there is nothing to read. Only the language in use, and English, are ever unpacked. */
let agentFolder: string | null = null;
const agentCatalogs: Partial<Record<LocaleCode, Catalog>> = {};
export function useAgentMessages(folder: string | null): void { agentFolder = folder; for (const code of Object.keys(agentCatalogs)) delete agentCatalogs[code as LocaleCode]; }
const agentCatalog = (code: LocaleCode): Catalog => {
  if (!agentFolder) return {};
  if (agentCatalogs[code]) return agentCatalogs[code]!;
  let messages: Catalog = {};
  try { messages = JSON.parse(unpackAgentFile(readAgentFile(joinAgentPath(agentFolder, `${code}.json.br`))).toString('utf8')) as Catalog; } catch { /* no file: the whole catalog has them (a source run) or the agent has no sentence in this language */ }
  return agentCatalogs[code] = messages;
};
const find = (code: LocaleCode, id: string): string | undefined => catalog(code)[id] ?? agentCatalog(code)[id];

/** `setting` is the Settings › Languages value ('system' or a code); `systemTag` is Electron's app.getLocale(). */
export function setMainLocale(setting: string | undefined, systemTag: string): LocaleCode { locale = resolveLocale(setting, systemTag); return locale; }
const said = createSaid();
export function tm(id: MessageId, params?: Params): string {
  const text = format(locale, platformCatalogText(id, find(locale, systemId(id, process.platform)) ?? find(locale, id) ?? find('en', id) ?? id, process.platform), params);
  if (params) said.note(text, id, params);
  return text;
}
export const mainLocale = () => locale;
/** The catalog message `text` was made from by tm() in the language in use (said.ts): main's toasts keep their id with it. */
export const saidAs = (text: string) => said.find(text, locale, () => (Object.keys({ ...(en as Catalog), ...agentCatalog('en') }) as MessageId[]).filter(id => !(find(locale, id) ?? find('en', id) ?? '').includes('{')).map(id => [id, tm(id)] as const));
export { resolveLocale };
