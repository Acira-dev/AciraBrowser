'use strict';
// What a tab shows when the look for its page's own icon came back empty. A pinned tab used to lose the icon it was saved with the first time its site
// refused the file (a site that was down, a sign-in that had run out) and became one more globe until the site answered again. The icon a tab shows
// belongs to the host it came from: while the tab is on that host it stays; on another site it goes (never one site's icon on another site's page).
// Pure: the caller hands over what it knows.
const { getDomain } = require('tldts');

const hostOf = (url) => { try { const parsed = new URL(url); return /^https?:$/.test(parsed.protocol) ? parsed.hostname.replace(/^www\./, '').toLowerCase() : ''; } catch { return ''; } };
const siteOf = (host) => (host && getDomain(host, { allowPrivateDomains: true })) || host;

/** The icon to show after nothing was found: the one shown (`shown`, taken from `from`, a host), the one kept for the page's site (`stored`), or ''.
 *  `asked`: the engine reported no icons and the page was only looked at by us, so it may simply not have answered yet (a busy page): then an icon from
 *  another host of the same site stays as well (m. and www. of one site). */
function iconAfterNothing({ shown = '', from = '', pageUrl = '', stored = '', asked = false } = {}) {
  const host = hostOf(pageUrl);
  if (shown && host && host === from) return shown;
  if (stored) return stored;
  return shown && asked && host && siteOf(host) === siteOf(from) ? shown : '';
}
module.exports = { iconAfterNothing, hostOf };
