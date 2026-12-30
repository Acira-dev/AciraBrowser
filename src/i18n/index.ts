import { useSyncExternalStore } from 'react';
import en from './en.json';
import { format, type Params } from './format';
import { resolveLocale, type LocaleCode } from './locales';
import { applyDocumentLocale } from './direction';
import { platformCatalogText, systemId } from './platform';
import { createSaid } from './said';

/** Every message id, taken from the English catalog: a typo in `t('…')` is a type error. */
export type MessageId = keyof typeof en;
type Catalog = Record<string, string>;

const loaders: Record<LocaleCode, () => Promise<{ default: Catalog }>> = {
  en: () => Promise.resolve({ default: en as Catalog }),
  es: () => import('./es.json'), fr: () => import('./fr.json'), de: () => import('./de.json'), 'pt-BR': () => import('./pt-BR.json'),
  it: () => import('./it.json'), ja: () => import('./ja.json'), 'zh-CN': () => import('./zh-CN.json'),
  ar: () => import('./ar.json'), tr: () => import('./tr.json'), ru: () => import('./ru.json'),
  ko: () => import('./ko.json'), hi: () => import('./hi.json'),
};
// The agent's own messages (src/i18n/agent/keys.json lists their ids; a build keeps them out of the catalogs above and puts each language's in its own file, `?agent`).
// They are read only when the agent is on: `ensureAgentMessages` before its first screen, and from then on a language change brings its agent file along.
let agentLoaders: Record<LocaleCode, () => Promise<{ default: Catalog }>> = {
  en: () => import('./en.json?agent'),
  es: () => import('./es.json?agent'), fr: () => import('./fr.json?agent'), de: () => import('./de.json?agent'), 'pt-BR': () => import('./pt-BR.json?agent'),
  it: () => import('./it.json?agent'), ja: () => import('./ja.json?agent'), 'zh-CN': () => import('./zh-CN.json?agent'),
  ar: () => import('./ar.json?agent'), tr: () => import('./tr.json?agent'), ru: () => import('./ru.json?agent'),
  ko: () => import('./ko.json?agent'), hi: () => import('./hi.json?agent'),
};
const cacheKey = 'acira-locale', loopKey = 'acira-locale-reloads';
let locale: LocaleCode = 'en', catalog: Catalog = en as Catalog, version = 0;
let agentWanted = false, agentReady = false, agentCatalog: Catalog = {}, agentEnglish: Catalog = {};
const listeners = new Set<() => void>();
const systemTag = () => (typeof navigator === 'undefined' ? 'en' : navigator.language);

const said = createSaid();
/** Looks a message up in the active language, then English, then shows the id (never blank). Plain function: usable anywhere, including module level, because the language is fixed for a page's lifetime (changing it reloads the view). */
export function t(id: MessageId, params?: Params): string {
  // Premium pass (10 Dec): Acira has no AI of its own; with an AI connected, a sentence that has a "{ai}" twin (its own id + "Ai", src/i18n/agent) is worded with that AI as the actor.
  // (a caller that passes its own `ai`, even '', words the sentence itself: an outside agent is the actor there, not the connected AI)
  if (aiName && params?.ai === undefined) { const twin = `${id}Ai` as MessageId; if (catalog[twin] ?? agentCatalog[twin]) { id = twin; params = { ...params, ai: aiName }; } }
  // (the agent's panel has no window.acira: there the system is read from the page itself)
  const platform = typeof window !== 'undefined' ? window.acira?.platform || (/Mac/.test(navigator.platform) ? 'darwin' : /Linux/.test(navigator.platform) ? 'linux' : '') : '';
  const here = systemId(id, platform);
  const text = format(locale, platformCatalogText(id, catalog[here] ?? agentCatalog[here] ?? catalog[id] ?? agentCatalog[id] ?? (en as Catalog)[id] ?? agentEnglish[id] ?? id, platform), params);
  if (params) said.note(text, id, params);
  return text;
}
export const currentLocale = () => locale;

/** The connected AI the sentences name (setAiName): '' while none is connected, then the sentences keep their own words about Acira. */
let aiName = '';
export const currentAiName = () => aiName;
/** Tells the words which AI is the actor ("Claude", "ChatGPT": the short name). Everything that reads `useT()` re-draws when it changes. */
export function setAiName(name: string): void {
  const next = name.trim();
  if (next === aiName) return;
  aiName = next; version++;
  listeners.forEach(listener => listener());
}

/** The catalog message `text` was made from by t() in this language (said.ts): a toast sent as text carries its id with it. */
export const saidAs = (text: string) => said.find(text, locale, () => { const english = allEnglish(); return (Object.keys(english) as MessageId[]).filter(id => !(catalog[id] ?? agentCatalog[id] ?? english[id]).includes('{')).map(id => [id, t(id)] as const); });

let reverse: Map<string, string> | null = null;
const allEnglish = (): Catalog => (agentWanted ? { ...(en as Catalog), ...agentEnglish } : (en as Catalog));
/** For text that is still English in code (hints, titles built from a label): its translation when the English text is in the catalog, else itself. */
export function translateText(english: string): string {
  // One English word can be several messages ("About" is Settings' About page and the site report's "About" row): a Settings section's own
  // name (section.*) wins, since that is what these labels are; otherwise the last message with the text, as before (14.10: German Settings
  // said "Betrifft", the report's word, for its About page). The screenshot editor's words never win (15.1): its "Free" is a shape, not a price.
  const rank = (id: string) => (id.startsWith('section.') ? 1 : id.startsWith('shots.') ? -1 : 0);
  reverse ??= new Map(Object.entries(allEnglish()).sort(([a], [b]) => rank(a) - rank(b)).map(([id, text]) => [text, id]));
  const id = reverse.get(english);
  return id ? t(id as MessageId) : english;
}

export async function setLocale(code: LocaleCode): Promise<void> {
  if (code === locale) {
    if (typeof document !== 'undefined') applyDocumentLocale(document.documentElement, code);
    return;
  }
  let next: Catalog, nextAgent: Catalog = {};
  // the agent's file of the new language comes with it when the agent's messages are wanted (read AFTER the catalog is in: the agent may have been turned on while it was coming)
  try { next = (await loaders[code]()).default; } catch { return; }
  // the agent's file of the new language: if it cannot be read the language still changes (the browser's own words), and the agent keeps what it had
  if (agentWanted) { try { nextAgent = (await agentLoaders[code]()).default; } catch { nextAgent = agentCatalog; } }
  catalog = next; agentCatalog = nextAgent; locale = code;
  if (typeof document !== 'undefined') applyDocumentLocale(document.documentElement, code);
  try { localStorage.setItem(cacheKey, code); } catch { /* the language still applies for this run */ }
  version++; listeners.forEach(listener => listener());
}

/** The agent's messages for the language in use (and English, the fallback) are in: from here `t()` finds every agent id, and a language change keeps them. Resolves when they are loaded; a person never sees an id or English first,
 *  because what draws the agent waits for this (agentUi.ts). Safe to call again. */
let agentLoading: Promise<void> | null = null;
export function ensureAgentMessages(): Promise<void> {
  if (agentReady) return Promise.resolve();
  agentWanted = true;
  agentLoading ??= (async () => {
    try {
      const wanted = locale;
      const [own, english] = await Promise.all([agentLoaders[wanted]().then(module => module.default), agentLoaders.en().then(module => module.default)]);
      // the language may have changed while the files were coming: its own file is brought by setLocale, which saw agentWanted
      if (locale === wanted) agentCatalog = own;
      else agentCatalog = (await agentLoaders[locale]()).default;
      agentEnglish = english; reverse = null; agentReady = true;
      version++; listeners.forEach(listener => listener());
    } finally { agentLoading = null; }
  })();
  return agentLoading;
}
/** Tests only: replaces how the agent's files are read (to make one fail). */
export const setAgentLoadersForTests = (loaders: Partial<typeof agentLoaders>): void => { agentLoaders = { ...agentLoaders, ...loaders }; };
/** True once ensureAgentMessages has finished. */
export const agentMessagesReady = (): boolean => agentReady;

/** Before the first render and before any screen module runs: the last language used, else the system's, so nothing flashes in English first. */
export async function initLocale(): Promise<void> {
  let cached = '';
  try { cached = localStorage.getItem(cacheKey) || ''; } catch { /* no cache */ }
  await setLocale(resolveLocale(cached || 'system', systemTag()));
  // A page that loaded in its language ends that language's reload count: switching back and forth is never a loop.
  try { sessionStorage.removeItem(`${loopKey}:${locale}`); } catch { /* nothing counted */ }
}

/** Applies the Settings › Languages choice ('system' follows the Windows display language). A page is built in one language, so a
 *  change remembers the new one and reloads the view (the browser's state lives in the main process and loses nothing). */
let reloading = false;
export async function applyLanguageSetting(setting: string | undefined): Promise<void> {
  const target = resolveLocale(setting, systemTag());
  // Every snapshot comes here; those that arrive before this page unloads must not ask for (and count) another reload.
  if (target === locale || reloading) return;
  try {
    // A loop is the same language failing to stick: three reloads into it within a minute that each loaded another language. A load
    // that lands in its language clears its count (initLocale), and each language is counted on its own.
    const key = `${loopKey}:${target}`, now = Date.now(), seen = (JSON.parse(sessionStorage.getItem(key) || '[]') as number[]).filter(time => now - time < 60000);
    if (seen.length >= 3) return;
    sessionStorage.setItem(key, JSON.stringify([...seen, now]));
    localStorage.setItem(cacheKey, target);
    reloading = true;
    location.reload();
  } catch { await setLocale(target); }
}

/** For components that want to re-render if the language is ever switched without a reload. */
export function useT() {
  useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => version, () => version);
  return t;
}
