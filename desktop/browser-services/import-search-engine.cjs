'use strict';
// The default search engine a Chromium-family profile records, mapped to the engines Acira can use (runtime.cjs `engines`:
// google, duckduckgo, bing). Read-only: it takes an already parsed Preferences object and touches no file.
//
// Chromium keeps the saved default in `default_search_provider_data.template_url_data` ({url, keyword, short_name}); a policy-set default
// (and the fixtures older tests use) appears as `default_search_provider.search_url`. Chrome's own Google entry stores the URL as a template
// that starts with {google:baseURL}. Opera, Vivaldi, Comet, Dia and BrowserOS share the Chromium layout; whether each of them writes the
// data above for its own default is UNVERIFIED (only the Chromium source was checked), in which case nothing is imported and nothing is invented.

const KNOWN = [
  ['google', /^(?:https:\/\/www\.google\.[a-z.]+\/|\{google:baseURL\})/i, /^(?:www\.)?google\.[a-z.]+$/i],
  ['duckduckgo', /^https:\/\/(?:www\.)?duckduckgo\.com\//i, /^(?:www\.)?duckduckgo\.com$/i],
  ['bing', /^https:\/\/www\.bing\.com\//i, /^(?:www\.)?bing\.com$/i],
];

const text = (value, max = 200) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : '');

/**
 * @returns {{id?: 'google'|'duckduckgo'|'bing', unsupported?: string}}
 *  `id`: an engine Acira offers. `unsupported`: the profile has a default Acira does not offer (its short name, else its address' host),
 *  so the importer reports it instead of guessing. `{}`: the profile records no default at all.
 */
function searchEngineFrom(prefs) {
  const data = prefs && typeof prefs === 'object' ? prefs : {};
  const saved = data.default_search_provider_data && typeof data.default_search_provider_data === 'object' ? data.default_search_provider_data.template_url_data : null;
  const policy = data.default_search_provider && typeof data.default_search_provider === 'object' ? data.default_search_provider : null;
  const urls = [text(policy?.search_url, 2048), text(saved?.url, 2048)].filter(Boolean);
  const keyword = text(saved?.keyword, 120);
  for (const [id, byUrl, byKeyword] of KNOWN) {
    if (urls.some((url) => byUrl.test(url)) || (keyword && byKeyword.test(keyword))) return { id };
  }
  if (!urls.length && !keyword) return {};
  const name = text(saved?.short_name, 60) || text(policy?.name, 60) || (() => { try { return new URL(urls[0]).hostname; } catch { return keyword; } })();
  return { unsupported: (name || 'another search engine').slice(0, 60) };
}

module.exports = { searchEngineFrom };
