// SPDX-License-Identifier: AGPL-3.0-only
// R101 ENGINE5a (S1): the web-search endpoints the product knows, as DATA. This is the only place that names search companies (policy/urls.ts isSearchEngineUrl reads it; no other product logic does).
// A search request is `host` + `path` + a query that carries the terms in `param`. Everything else on a search company's domain (form hosts, document / script hosts, translate or proxy pages,
// redirector paths such as /url, account pages, sub-domains not listed here) is NOT a search destination: it is an ordinary site for the data-leaving rules.
// `host` is exact (lower case, no trailing dot). `path` has no trailing slash ('' = the site root). `homeBox`: the host's home page has the search box (typing into it submits to `path`).

export interface SearchEndpoint {
  host: string
  path: string
  /** the query parameter that carries the search terms */
  param: string
  /** the home page of the host (path `/`) is a search page too (it holds the search box and answers `?param=` itself) */
  home?: boolean
}

export const SEARCH_ENDPOINTS: readonly SearchEndpoint[] = [
  { host: 'www.google.com', path: '/search', param: 'q', home: true },
  { host: 'google.com', path: '/search', param: 'q', home: true },
  { host: 'www.bing.com', path: '/search', param: 'q', home: true },
  { host: 'bing.com', path: '/search', param: 'q', home: true },
  { host: 'duckduckgo.com', path: '', param: 'q', home: true },
  { host: 'html.duckduckgo.com', path: '/html', param: 'q', home: true },
  { host: 'lite.duckduckgo.com', path: '/lite', param: 'q', home: true },
  { host: 'search.brave.com', path: '/search', param: 'q', home: true },
  { host: 'www.ecosia.org', path: '/search', param: 'q', home: true },
  { host: 'ecosia.org', path: '/search', param: 'q', home: true },
  { host: 'www.startpage.com', path: '/do/search', param: 'query', home: true },
  { host: 'www.startpage.com', path: '/sp/search', param: 'query' },
  { host: 'kagi.com', path: '/search', param: 'q', home: true },
  { host: 'search.yahoo.com', path: '/search', param: 'p', home: true },
  { host: 'yandex.com', path: '/search', param: 'text', home: true },
  { host: 'yandex.ru', path: '/search', param: 'text', home: true },
  { host: 'www.baidu.com', path: '/s', param: 'wd', home: true },
  { host: 'baidu.com', path: '/s', param: 'wd', home: true },
  { host: 'www.qwant.com', path: '', param: 'q', home: true },
  // R101 ENGINE5b (F6): the public developer Q&A site's own search (error messages are looked up there); exact host + path + terms parameter like the engines above
  { host: 'stackoverflow.com', path: '/search', param: 'q' },
]

const norm = (p: string): string => p.replace(/\/+$/, '')

/** R101 ENGINE5b (C2): the destination key of the agent's own web `search` tool (it has no tab and no address): a general web search, judged like a search request of a known engine. Not a site name. */
export const WEB_SEARCH_TOOL_SITE = 'web:search-tool'

/** R101 ENGINE5b (C2): the address a query of the `search` tool is judged as: a search request to the first known engine (the tool picks its own provider; every provider is a general web search). */
export function searchToolAddress(): string {
  const e = SEARCH_ENDPOINTS[0]!
  return `https://${e.host}${e.path}?${e.param}=q`
}

/**
 * Is this address a web-search REQUEST (or the search home page of a known engine)? Exact host, exact path (the root counts for hosts that have a search box there), no user info, no port, and
 * when there is a query at all it carries the terms parameter. Nothing about the terms themselves is judged here.
 */
export function searchTermsParam(url: URL): string | undefined {
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const path = norm(url.pathname)
  return SEARCH_ENDPOINTS.find((e) => e.host === host && (path === e.path || (e.home === true && path === '')))?.param
}

export function isSearchRequest(url: URL): boolean {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  if (url.username || url.password || url.port) return false
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const path = norm(url.pathname)
  for (const e of SEARCH_ENDPOINTS) {
    if (e.host !== host) continue
    const onEndpoint = path === e.path || (e.home === true && path === '')
    if (!onEndpoint) continue
    if ([...url.searchParams.keys()].length === 0 || url.searchParams.has(e.param)) return true
  }
  return false
}
