// SPDX-License-Identifier: AGPL-3.0-only
/* The address field at rest says where you are in the site's own words (96-native-agent-design §4.1, "say what a site says"):
 * `github.com / Pull requests`. The host comes first, exactly as urlDisplay shows it (scheme and `www.` hidden, the registrable domain at full
 * strength, the subdomain and port quieter, punycode for a lookalike name), and the page's own title follows it, muted, only when the address
 * has a path or a query (a site's front page reads `github.com`). The chat page reads `Acira / <chat title>`.
 *
 * Security: this is the at-rest text only. Focusing or editing the field always shows the full address. The title is the page's own text, so it
 * can never stand in for the host: it comes after it, in the quiet ink, isolated from bidi reordering, and a title that names another site's
 * domain (`paypal.com` on evil.example) is not shown at all (the field falls back to the path, as before). */
import { registrableDomain, urlDisplay, type UrlDisplay } from './urlDisplay';
import { displayHostname } from './idnDisplay';

/** The chat page's address (the lead's internal page, src/runtime/navigation.ts). */
export const CHAT_PAGE_URL = 'acira://chat';
export const isChatPageUrl = (value: string) => /^acira:\/\/chat(?:[/?#]|$)/i.test(value.trim());

export interface AddressIdentity extends UrlDisplay {
  /** The page's own title after `host / `, cleaned; absent when the field shows the URL as before. */
  title?: string;
  /** The chat page: `Acira` in place of a host. */
  brand?: 'acira';
}

/** Controls, bidi overrides and isolates: a title must never reorder or hide the host before it. */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁯﻿]/g;
/** A host-like token inside a title (`paypal.com`, `accounts.google.co.uk`). */
const HOST_TOKEN = /(?:^|[^\p{L}\d@-])((?:[\p{L}\d](?:[\p{L}\d-]{0,61}[\p{L}\d])?\.)+[\p{L}]{2,63})(?![\p{L}\d-])/giu;
export const TITLE_MAX = 120;

export function cleanTitle(title: string | undefined): string {
  const text = (title ?? '').replace(UNSAFE, '').replace(/\s+/g, ' ').trim();
  return text.length > TITLE_MAX ? text.slice(0, TITLE_MAX - 1).trimEnd() + '…' : text;
}

/** Top-level names a title may use to pass for another site. Library names ("Node.js", "Vue.js") and files ("report.pdf") end in names that are not
 *  here, so they never count as a host. */
const SITE_TLDS = new Set(('com net org io co ai app dev gov edu mil int me info biz xyz online site store shop tech link live page cloud email mail '
  + 'bank pay money finance login support help security uk de fr es it nl ru cn jp br in au ca us eu ch se no dk fi pl be at cz pt gr tr ir kr tw hk '
  + 'sg mx ar cl za nz ie il ua vn id th my ph pk sa ae eg ng ke tv cc ly gg to sh so').split(' '));

/** True when the title names a domain other than the page's own registrable domain (or its own host). */
export function titleNamesOtherSite(title: string, hostname: string): boolean {
  const own = registrableDomain(hostname.toLowerCase().replace(/^www\./, ''));
  for (const match of title.matchAll(HOST_TOKEN)) {
    const token = match[1].toLowerCase().replace(/^www\./, '');
    if (!SITE_TLDS.has(token.slice(token.lastIndexOf('.') + 1))) continue;
    if (registrableDomain(token) !== own) return true;
  }
  return false;
}

/** What the field shows at rest for `value` (the tab's address) and `title` (the tab's own title). Null: nothing at rest (the input shows the text). */
export function addressIdentity(value: string, title?: string): AddressIdentity | null {
  if (isChatPageUrl(value)) {
    const named = cleanTitle(title);
    return { prefix: '', domain: 'Acira', rest: '', insecure: false, brand: 'acira', ...(named && named !== 'Acira' ? { title: named } : {}) };
  }
  const display = urlDisplay(value);
  if (!display) return null;
  let url: URL;
  try { url = new URL(value); } catch { return display; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return display;
  // A front page reads as its host alone (Strawberry's rule: the title only with a path or a query).
  const deep = url.pathname !== '/' || url.search !== '';
  if (!deep) return display;
  const named = cleanTitle(title);
  if (!named) return display;
  const hostname = displayHostname(url.hostname).replace(/^www\./, ''), lower = named.toLowerCase();
  // A title that is only the address (a page still loading, a file listing) adds nothing.
  const plain = value.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '').toLowerCase();
  if (lower === hostname.toLowerCase() || lower === url.hostname.toLowerCase() || lower === plain || lower === value.toLowerCase()) return display;
  if (titleNamesOtherSite(named, url.hostname)) return display;
  const port = display.rest.match(/^:\d+/)?.[0] ?? '';
  return { ...display, rest: port, title: named };
}
