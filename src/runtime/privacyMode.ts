import type { Settings } from './types';

/** Privacy mode as the interface shows it (15.1): on for the window's profile, and this page's site is not one of those left out. The same rule as desktop/privacy-mode.cjs leftOut: a listed
 *  site stands for its own pages and for those of its subdomains. */
export function privacyModeOn(settings: Pick<Settings, 'privacyMode' | 'privacyOptions'>, url: string): boolean {
  return settings.privacyMode === true && !siteLeftOut(settings, url);
}

export function siteLeftOut(settings: Pick<Settings, 'privacyOptions'>, url: string): boolean {
  const sites = settings.privacyOptions?.sites;
  if (!sites?.length) return false;
  let host = '';
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return false; }
  return Boolean(host) && sites.some((site) => { const own = site.replace(/^www\./, ''); return host === own || host.endsWith('.' + own); });
}

const EMAIL = /[\p{L}\p{N}._%+-]+(?:@|%40)(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}/gu;
/** A stored name as a list may show it: while Privacy mode is on, an email address in it is dots. Names of tabs and visits come covered from main (desktop/privacy-mode.cjs view); this is for the
 *  names it leaves alone because they are edited and saved, a bookmark's. */
export const coverEmails = (settings: Pick<Settings, 'privacyMode'>, name: string): string =>
  settings.privacyMode === true && /@|%40/.test(name) ? name.replace(EMAIL, '\u2022\u2022\u2022\u2022\u2022\u2022') : name;

/** As desktop/privacy-mode.cjs LIMITS. */
const WORDS = 100, WORD_LENGTH = 120;
/** One word or phrase per line, no empty line, none twice. */
export const wordsOf = (text: string) => [...new Set(text.split('\n').map((line) => line.trim().slice(0, WORD_LENGTH)).filter(Boolean))].slice(0, WORDS);
