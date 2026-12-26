'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-A (gaps 3.1, N2): ONE answer to "which site is this?" for the whole agent, in the shell (the egress sentinel, the quarantine trial, the page watch) and in the
// core (packages/agent-core/src/policy/site-identity.ts re-exports this file; the core's bundle inlines it). Nothing else decides what "the same site" means.
//
// Two questions, kept apart on purpose:
//  1. registrableDomain(host): the public-suffix list's answer (ICANN and PRIVATE suffixes, tldts). "bank.co.il" and "evil.co.il" are two sites, so are
//     "alice.github.io" and "bob.github.io", "a.s3.amazonaws.com" and "b.s3.amazonaws.com". The hand-made suffix list this file replaces merged every "*.co.il",
//     "*.com.eg", "*.com.ar", "*.gov.in", "*.s3.amazonaws.com", "*.r2.dev" and "*.ngrok-free.app" host into one site, so data leaving the bank's page to another
//     site with the same ending looked like "the same site" to the network guard.
//  2. the SITE THE PERSON NAMED (named-site decisions: task scope, "this is the site you asked for"): on a platform where the owner of a page is its sub-domain
//     or its path (a Google Doc, a Google Site, a storage bucket, a GitHub gist, a WordPress blog, a company's Atlassian or Zendesk tenant ...) the named site is the exact
//     host, and for the path-owned ones the named path prefix, never the whole platform. Naming "docs.google.com/document/d/ABC" does not name every Google Doc, and
//     naming "docs.google.com" does not name mail.google.com.
const { getDomain } = require('tldts');

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const cleanHost = host => String(host == null ? '' : host).trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
function hostnameOf(value) {
  try { return cleanHost(new URL(value).hostname); } catch { return ''; }
}

/** eTLD+1 with ICANN and PRIVATE suffixes; an IP address, "localhost", a single label or a name that is itself a public suffix is its own site. */
function registrableDomain(host) {
  const h = cleanHost(host);
  if (!h) return '';
  if (IPV4.test(h) || h.includes(':')) return h;
  try { return getDomain(h, { allowPrivateDomains: true }) || h; } catch { return h; }
}
const siteOfHost = registrableDomain;
const siteOfUrl = url => siteOfHost(hostnameOf(url));
/** Two hosts are the same site for the network guard (a data flow, a page loading its own assets). The platform rule below is NOT part of this: it is for named-site decisions. */
const sameSiteHosts = (a, b) => { const x = registrableDomain(a), y = registrableDomain(b); return Boolean(x) && x === y; };

// ---- platforms where the page's OWNER is its sub-domain (a tenant) and the public-suffix list does not already split them -----------------------------------------------
// (github.io, pages.dev, vercel.app, netlify.app, blogspot.com, herokuapp.com, s3.amazonaws.com, r2.dev, web.app ... are split by the list already: registrableDomain()
// is the tenant for them.) The names below are the rest: the apex is a platform, "<tenant>.apex" belongs to a person or a company.
const TENANT_APEXES = new Set([
  'wordpress.com', 'tumblr.com', 'substack.com', 'weebly.com', 'wixsite.com', 'squarespace.com', 'notion.site', 'ghost.io', 'hashnode.dev', 'carrd.co',
  'webflow.io', 'glitch.me', 'repl.co', 'replit.app', 'bubbleapps.io', 'strikingly.com', 'mystrikingly.com', 'itch.io', 'neocities.org', 'surge.sh', 'fly.dev',
  // (a company that uses SEVERAL hosts of one platform for its own work, e.g. acme.sharepoint.com + acme-my.sharepoint.com, acme.okta.com + acme-admin.okta.com, wd5.myworkday.com/<tenant>,
  // is deliberately NOT listed: naming one of them must keep covering the others.)
  'atlassian.net', 'zendesk.com', 'freshdesk.com', 'freshservice.com', 'service-now.com', 'bamboohr.com', 'statuspage.io', 'intercom.help',
  'helpscoutdocs.com', 'readme.io', 'gitbook.io', 'zohodesk.com', 'my.site.com', 'canva.site', 'framer.website',
  'forumotion.com', 'proboards.com', 'freeforums.net', 'boards.net', 'discourse.group', 'invisioncommunity.com', 'tiiny.site',
]);
// ---- platforms where the page's owner is in the PATH (a file, a user, a bucket) --------------------------------------------------------------------------------------------
// host -> a pattern that captures the owner prefix of a pathname ("/document/d/ABC", "/view/site-name", "/bucket", "/user"). A URL without such a path names only its host.
const PATH_OWNED = new Map([
  ['docs.google.com', /^\/(?:document|spreadsheets|presentation|forms|drawings)\/(?:u\/\d+\/)?d\/(?:e\/)?[^/?#]+/i],
  ['drive.google.com', /^\/(?:file\/d\/[^/?#]+|drive\/(?:u\/\d+\/)?folders\/[^/?#]+|folderview|open)/i],
  ['sites.google.com', /^\/(?:(?:a|u)\/[^/?#]+\/)?(?:view|site)\/[^/?#]+/i],
  ['script.google.com', /^\/macros\/s\/[^/?#]+/i],
  ['storage.googleapis.com', /^\/[^/?#]+/],
  ['storage.cloud.google.com', /^\/[^/?#]+/],
  ['gist.github.com', /^\/[^/?#]+/],
  ['raw.githubusercontent.com', /^\/[^/?#]+/],
  ['gist.githubusercontent.com', /^\/[^/?#]+/],
  ['pastebin.com', /^\/[^/?#]+/],
  ['www.dropbox.com', /^\/(?:s|scl\/fi|scl\/fo|sh)\/[^/?#]+/i],
  ['dropbox.com', /^\/(?:s|scl\/fi|scl\/fo|sh)\/[^/?#]+/i],
  ['onedrive.live.com', /^\/(?:view|edit|embed|redir)/i],
  ['1drv.ms', /^\/[^/?#]+\/[^/?#]+/],
  ['medium.com', /^\/@[^/?#]+/],
  ['dev.to', /^\/[^/?#]+/],
  ['sourceforge.net', /^\/projects\/[^/?#]+/i],
  ['codepen.io', /^\/[^/?#]+/],
  ['jsfiddle.net', /^\/[^/?#]+/],
  ['figma.com', /^\/(?:file|design|proto|board|slides)\/[^/?#]+/i],
  ['www.figma.com', /^\/(?:file|design|proto|board|slides)\/[^/?#]+/i],
  ['linktr.ee', /^\/[^/?#]+/],
]);

function tenantApexOf(host) {
  const h = cleanHost(host);
  for (const apex of TENANT_APEXES) if (h === apex || h.endsWith('.' + apex)) return apex;
  return '';
}
/** A host where whatever is on it belongs to somebody else than the platform: a tenant platform, or a path-owned file host. */
function isUserContentHost(host) {
  const h = cleanHost(host);
  // (a host under a PRIVATE public suffix, alice.github.io, is already its own site: registrableDomain() is the tenant, and its own sub-domains belong to it)
  return Boolean(h) && (PATH_OWNED.has(h) || Boolean(tenantApexOf(h)));
}
// R101 SECFIX2: apexes that are tenant platforms for the DELIVERY of typed input (the quarantine trial's D1 gate: text the agent typed on a page counts as delivered only to the same party) but that the table above
// deliberately does NOT list: a company's several hosts there (acme.sharepoint.com + acme-my.sharepoint.com, a workspace host + app.slack.com) stay one site for a named-site scope. Listing them in TENANT_APEXES would
// narrow every named-site decision (scope, bare homes, plan sites, ask model); here they only make the delivery of typed text stricter.
const DELIVERY_TENANT_APEXES = new Set(['slack.com', 'sharepoint.com']);
/** A host whose tenant (or file owner) is somebody else than the platform, for the delivery of typed input: every user-content host, plus the apexes of DELIVERY_TENANT_APEXES. */
function isTenantHost(host) {
  const h = cleanHost(host);
  if (!h) return false;
  if (isUserContentHost(h)) return true;
  for (const apex of DELIVERY_TENANT_APEXES) if (h === apex || h.endsWith('.' + apex)) return true;
  return false;
}
/**
 * Who a page is, for the delivery of text typed on it (a page saving its own input): the registrable domain (public-suffix list) as everywhere, EXCEPT on a tenant / user-content host, where the party is the
 * exact host (another workspace of a shared apex, a script or site host of the same company platform: docs.google.com is not script.google.com).
 */
function deliveryKey(host) {
  const h = cleanHost(host);
  return h ? (isTenantHost(h) ? h : registrableDomain(h)) : '';
}
/** Is a request to `requestHost` the same party as the page on `pageHost` (same `deliveryKey`)? */
function sameDeliveryHost(pageHost, requestHost) {
  const a = deliveryKey(pageHost);
  return Boolean(a) && a === deliveryKey(requestHost);
}
/** The owner prefix of a path on a path-owned platform ("/document/d/ABC"), '' when the host is not path-owned or the path does not name an owner. */
function ownerPrefix(host, pathname) {
  const re = PATH_OWNED.get(cleanHost(host));
  if (!re) return '';
  const m = re.exec(String(pathname || '/'));
  return m ? m[0] : '';
}
const urlOf = value => { try { return value instanceof URL ? value : new URL(String(value)); } catch { return null; } };

/**
 * The entry a task scope keeps for a URL the person named: the origin, or, for a path-owned platform whose URL names an owner ("/document/d/ABC"), origin + owner prefix.
 * A bare origin (the person named only "docs.google.com", or attached a tab there) stays the whole exact host.
 */
function scopeEntry(value) {
  const u = urlOf(value);
  if (!u || !/^https?:$/.test(u.protocol)) return '';
  const prefix = ownerPrefix(hostnameOf(u.href), u.pathname);
  return prefix ? u.origin + prefix : u.origin;
}
/**
 * Is this URL on "the site the person named"? `entry` is an origin or a scopeEntry(). A user-content host matches only itself (and only inside the named owner
 * prefix when the entry has one); a URL on a user-content host never matches an entry for another host of the same registrable domain (docs.google.com is not google.com).
 * Everything else is "the same registrable domain" (login.shop.com is shop.com).
 */
function sameNamedSite(entry, url) {
  const e = urlOf(entry), u = urlOf(url);
  if (!e || !u) return false;
  const he = hostnameOf(e.href), hu = hostnameOf(u.href);
  if (!he || !hu) return false;
  const eUser = isUserContentHost(he), uUser = isUserContentHost(hu);
  if (eUser || uUser) {
    if (he !== hu) return false;
    const prefix = ownerPrefix(he, e.pathname);
    if (!prefix) return true; // the whole exact host was named
    const path = u.pathname.toLowerCase(), want = prefix.toLowerCase();
    return path === want || path.startsWith(want + '/');
  }
  return registrableDomain(he) === registrableDomain(hu);
}
/** A comparable key for "the site the person named": the exact host (+ owner prefix) on user-content platforms, the registrable domain elsewhere. */
function namedSiteKey(value) {
  const u = urlOf(value);
  if (!u) return '';
  const host = hostnameOf(u.href);
  if (isUserContentHost(host)) return host + ownerPrefix(host, u.pathname).toLowerCase();
  return registrableDomain(host);
}

module.exports = { registrableDomain, siteOfHost, siteOfUrl, sameSiteHosts, hostnameOf, cleanHost, isUserContentHost, isTenantHost, deliveryKey, sameDeliveryHost, DELIVERY_TENANT_APEXES, ownerPrefix, scopeEntry, sameNamedSite, namedSiteKey, TENANT_APEXES, PATH_OWNED };
