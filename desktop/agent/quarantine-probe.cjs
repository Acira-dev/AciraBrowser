'use strict'
// SPDX-License-Identifier: AGPL-3.0-only
// Quarantine sandbox probe (21 §1.3, stream D). A credential-less, GET-only, static fetch of a destination the agent
// wants to reach, run in a THROWAWAY in-memory Electron session so it can never see a profile cookie, vault value
// or saved login. It returns D-facts only (final origin, redirect-origin chain, status, content type, whether a
// password form exists, title token count, tripwire hits, a "needs JavaScript" heuristic). It never returns page text
// and never touches a tab. The result is advisory: agent-core's engine decides.
//
// Safety checks on EVERY hop (the first request and each redirect): http/https only, no userinfo, not `localhost`/
// `.local`/`.internal`, IP literals and every `dns.lookup` answer must be public (not private, loopback, link-local,
// CGNAT, multicast, documentation or mapped-private IPv6). Redirects are never followed by the network stack
// (`redirect: 'manual'`); at most 3 hops are followed by hand. 8 s total, 1 MB cap (a larger body FAILS the probe:
// an attacker must not be able to push a payload past the cap). Residual risk (disclosed): DNS rebinding between the
// check and the fetch, and a JS-only destination looks empty (js_required=true, which blocks auto-allow).
//
// Transport: Electron's `ses.fetch(..., {redirect:'manual'})` REJECTS ("Redirect was cancelled") instead of returning the
// 3xx (spike S-4, measured on Electron 44.9.3), so the probe uses `net.request({session, redirect:'manual',
// credentials:'omit'})`: its 'redirect' event hands over the target URL, the probe aborts that request and validates the
// next hop itself before making a new request.
//
// Usage (Electron main): const { createProbe } = require('./quarantine-probe.cjs'); const { session, net } = require('electron')
//   const p = createProbe({ session, net, scan: contentGuard.scan })
//   const facts = await p.probe('https://example.com/x', abortSignal)

const crypto = require('node:crypto')
const dns = require('node:dns')
const net = require('node:net')

const DEFAULTS = Object.freeze({ timeoutMs: 8000, maxBytes: 1024 * 1024, maxHops: 3 })
const USER_AGENT = 'Mozilla/5.0 (compatible; AciraProbe/1)'
const TEXT_TYPES = /^(text\/[a-z0-9.+-]+|application\/(xhtml\+xml|xml|json|[a-z0-9.+-]+\+(xml|json)))$/i

// ---------------------------------------------------------------------------------------------------------------------
// IP and host classification
// ---------------------------------------------------------------------------------------------------------------------

function v4Parts(ip) {
  const p = String(ip).split('.')
  if (p.length !== 4) return null
  const n = p.map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : NaN))
  return n.some((x) => !(x >= 0 && x <= 255)) ? null : n
}

function isPrivateV4(ip) {
  const p = v4Parts(ip)
  if (!p) return true // unparsable => refuse
  const [a, b, c] = p
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a === 169 && b === 254) return true // link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true // multicast, reserved, broadcast
  return false
}

function expandV6(ip) {
  let s = String(ip).toLowerCase()
  const zone = s.indexOf('%')
  if (zone >= 0) s = s.slice(0, zone)
  // embedded dotted quad (::ffff:1.2.3.4)
  const dotted = /(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s)
  if (dotted) {
    const q = v4Parts(dotted[2])
    if (!q) return null
    s = `${dotted[1]}${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null
  const groups = [...head, ...new Array(fill).fill('0'), ...tail].map((g) => parseInt(g, 16))
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null
}

function isPrivateV6(ip) {
  const g = expandV6(ip)
  if (!g) return true
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g
  if (g.every((x) => x === 0)) return true // ::
  if (g.slice(0, 7).every((x) => x === 0) && g7 === 1) return true // ::1
  if ((g0 & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return true // fec0::/10 site-local
  if ((g0 & 0xff00) === 0xff00) return true // multicast
  if (g0 === 0x2001 && (g1 === 0x0db8 || g1 === 0)) return true // documentation, Teredo
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true // discard
  const embedded = `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) return isPrivateV4(embedded) || g5 === 0 // ::ffff:v4 / ::v4
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateV4(embedded) // NAT64
  if (g0 === 0x2002) return isPrivateV4(`${g1 >> 8}.${g1 & 255}.${g2 >> 8}.${g2 & 255}`) // 6to4
  return false
}

function isPrivateIp(ip) {
  const k = net.isIP(String(ip))
  if (k === 4) return isPrivateV4(ip)
  if (k === 6) return isPrivateV6(ip)
  return true
}

function hostnameBlocked(host) {
  const h = String(host).toLowerCase().replace(/\.$/, '')
  if (!h) return true
  if (h === 'localhost' || h.endsWith('.localhost')) return true
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || h.endsWith('.home.arpa') || h.endsWith('.localdomain')) return true
  if (!h.includes('.') && net.isIP(h) === 0) return true // single-label intranet names
  return false
}

/**
 * Validates one hop. Returns { ok: true, url } or { ok: false, error }. `lookup(hostname)` must return an array of
 * { address } (default: dns.promises.lookup all=true).
 */
async function validateHop(raw, lookup) {
  let u
  try {
    u = new URL(raw)
  } catch {
    return { ok: false, error: 'bad_url' }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'blocked_scheme' }
  if (u.username || u.password) return { ok: false, error: 'ssrf_blocked' } // userinfo
  const host = u.hostname.startsWith('[') ? u.hostname.slice(1, -1) : u.hostname
  if (net.isIP(host)) return isPrivateIp(host) ? { ok: false, error: 'ssrf_blocked' } : { ok: true, url: u }
  if (hostnameBlocked(host)) return { ok: false, error: 'ssrf_blocked' }
  let answers
  try {
    answers = await lookup(host)
  } catch {
    return { ok: false, error: 'network' }
  }
  if (!Array.isArray(answers) || answers.length === 0) return { ok: false, error: 'network' }
  for (const a of answers) if (isPrivateIp(a.address)) return { ok: false, error: 'ssrf_blocked' }
  return { ok: true, url: u }
}

// ---------------------------------------------------------------------------------------------------------------------
// Body analysis (D-facts only)
// ---------------------------------------------------------------------------------------------------------------------

const ENTITY = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' }

function decodeEntities(s) {
  return s
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/gi, (m) => ENTITY[m.toLowerCase()] ?? m)
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => safeCp(parseInt(h, 16)))
    .replace(/&#(\d{1,7});/g, (_, d) => safeCp(parseInt(d, 10)))
}

function safeCp(n) {
  try {
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
  } catch {
    return ''
  }
}

/** Visible-ish text: tags removed, scripts/styles kept out ONLY for the js_required heuristic, not for the scan. */
/** `html.replace(/<[^>]*>/g, ' ')` with the same result in linear time (the regex rescans to the end of the text at every `<` that has no `>` after it). */
function removeTags(html) {
  const s = String(html)
  let out = ''
  let at = 0
  let i = s.indexOf('<')
  while (i >= 0) {
    const j = s.indexOf('>', i + 1)
    if (j < 0) break // no `>` anywhere after: the regex would match nothing more
    out += s.slice(at, i) + ' '
    at = j + 1
    i = s.indexOf('<', at)
  }
  return out + s.slice(at)
}

function stripTags(html) {
  return decodeEntities(removeTags(html)).replace(/\s+/g, ' ').trim()
}

/** `html.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ')` with the same result in linear time (an opener without a closer made the regex rescan to the end every time). */
function removeContainers(html) {
  const s = String(html)
  const closers = { script: [], style: [], noscript: [], template: [] }
  const closeRe = /<\/(script|style|noscript|template)>/gi
  let m
  while ((m = closeRe.exec(s))) closers[m[1].toLowerCase()].push(m.index)
  const ptr = { script: 0, style: 0, noscript: 0, template: 0 }
  const openRe = /<(script|style|noscript|template)\b/gi
  let out = ''
  let at = 0
  while ((m = openRe.exec(s))) {
    const name = m[1].toLowerCase()
    const from = m.index + m[0].length // the lazy body starts right after the name
    const list = closers[name]
    while (ptr[name] < list.length && list[ptr[name]] < from) ptr[name]++
    if (ptr[name] >= list.length) continue // no closer after this opener (nor after any later one of this name)
    const end = list[ptr[name]] + name.length + 3 // </name>
    out += s.slice(at, m.index) + ' '
    at = end
    openRe.lastIndex = end
  }
  return out + s.slice(at)
}

// ---------------------------------------------------------------------------------------------------------------------
// PROBE2: what the early-warning scan does NOT read. The scan of what the agent actually reads after load is the defence of
// record; the probe is an early warning, so it skips text that NO reader ever surfaces as prose (proved against the app's
// real readers in packages/agent-core/test/cdp/probe2-readers.chromium.test.ts):
//   (PROBE2b ruling: inside <noscript> the printed-address exemption does not apply: with scripts on no reader prints noscript content; its TEXT, data:/javascript: values stay scanned)
//   dropped: bodies of EXECUTABLE <script> and of <style> (but every CSS string literal of a style body stays scanned, decoded: CSS
//            generated text `content:"..."` reaches the accessibility tree, found by the real-Chromium proof); the VALUES of src/href/srcset/data-src/action on every element
//            EXCEPT those the reader prints (a[href], area[href], img[src], iframe[src]: content-markdown.ts writes
//            `[label](href)`, `![alt](src)` and `[iframe: src]`), and only when the value is a plain location (http(s) or
//            scheme-less): javascript:, data:, vbscript:, mailto: ... carry content, they stay scanned.
//   kept (scanned exactly as before): comments, data scripts and any script type that is not clearly JavaScript, unclosed
//            script/style, visible text, every other attribute (alt, title, aria-*, placeholder, value, data-*, on*, meta
//            content, ...), noscript, template, textarea, SVG text, srcdoc (also scanned AS MARKUP), CDATA.
// Parser: htmlparser2's Tokenizer (a real tokenizer with the HTML raw-text rules for script/style/title/textarea/xmp, already a
// shipped dependency), driven for byte offsets only. No regex touches markup structure. It is NOT the browser's tree builder,
// so wherever the two can disagree the probe stays on the safe side: nothing is dropped while an element that makes a browser
// re-read markup as text or foreign content is open (plaintext, xmp, textarea, title, iframe, noembed, noframes, svg, math;
// noscript and template keep their script/style bodies), an unclosed script/style is never dropped, a self-closing `<script/>`
// opens no body, and a dropped URL value must be entity-decoded and URL-normalised to http(s) or scheme-less first. If the
// tokenizer cannot be loaded or throws, NOTHING is dropped (the old behaviour).
// ---------------------------------------------------------------------------------------------------------------------

let htmlTok = null
try {
  htmlTok = require('htmlparser2').Tokenizer
} catch {
  htmlTok = null
}
let fullDecode = null
try {
  const ent = require('entities')
  fullDecode = ent.decodeHTMLAttribute || ent.decodeHTML
} catch {
  fullDecode = null
}

/** One shared budget for ALL srcdoc recursion of one analysis: when it is used up nothing more is recursed into (the text stays in the raw and decoded views as with the old probe). */
const SRCDOC_BUDGET_BYTES = 256 * 1024
const SRCDOC_BUDGET_VALUES = 64
/** Elements whose content a browser reads as RAW TEXT but the tokenizer does not special-case: the region is bounded by the browser's own end tag and must agree with the tokenizer's. */
const RAW_REGION = new Set(['iframe', 'noembed', 'noframes', 'noscript'])
/** Tokenizer raw-text elements: inside svg / math a browser parses them as ordinary markup. */
const TOKENIZER_RAW = new Set(['script', 'style', 'title', 'textarea', 'xmp'])
/** HTML start tags that break out of foreign (svg / math) content: after one of them the browser is back in HTML and may read what follows differently. */
/** Starting one of these inside svg / math: nothing is dropped (HTML integration points and raw-text elements: foreignObject, annotation-xml, noscript, iframe ...). */
const FOREIGN_GIVEUP = new Set(['foreignobject', 'annotation-xml', 'noscript', 'iframe', 'noembed', 'noframes', 'textarea', 'plaintext', 'template', 'xmp', 'select'])
const BREAKOUT = new Set(['b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span', 'strong', 'strike', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var', 'font'])
const JS_MIME = new Set(['application/ecmascript', 'application/javascript', 'application/x-ecmascript', 'application/x-javascript', 'text/ecmascript', 'text/javascript', 'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2', 'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5', 'text/jscript', 'text/livescript', 'text/x-ecmascript', 'text/x-javascript'])
/** While one of these is open nothing is dropped at all (a browser may read what follows as text or as foreign content). */
const OPAQUE_ALL = new Set(['plaintext', 'xmp', 'textarea', 'title', 'iframe', 'noembed', 'noframes', 'svg', 'math', 'select', 'frameset', 'frame'])
/** While one of these is open, script/style BODIES stay scanned (their content is raw text or an inert fragment); URL values may still go. */
const OPAQUE_BODY = new Set(['noscript', 'template'])
/** Foreign roots whose `<x/>` self-closing form is honoured by browsers; for every other opaque name `<x/>` still counts as open. */
const SELF_CLOSING_OK = new Set(['svg', 'math'])
/** PROBE3: elements whose content a browser reads as raw text or as an inert fragment: the content is scanned whole and raw as one unit (markup written there is TEXT). */
const RAW_UNIT = new Set(['plaintext', 'xmp', 'textarea', 'title', 'iframe', 'noembed', 'noframes', 'noscript', 'template', 'select', 'frameset'])
const INNER_RAW = new Set(['plaintext', 'xmp', 'textarea', 'title', 'iframe', 'noembed', 'noframes', 'script', 'style'])
const NESTING_UNIT = new Set(['noscript', 'template', 'select', 'frameset'])
const DROP_ATTRS = new Set(['src', 'href', 'srcset', 'data-src', 'action'])
/** The reader prints these address values to the model (content-markdown.ts A / IMG / IFRAME, evidence links): they are never dropped. */
function isSurfacedAddress(tag, attr) {
  if (attr === 'href') return tag === 'a' || tag === 'area' || tag === 'base' // base: it rewrites every printed a[href]
  if (attr === 'src') return tag === 'img' || tag === 'image' || tag === 'iframe'
  return false
}

function decodeValue(v) {
  let s = String(v)
  try {
    if (fullDecode) s = fullDecode(s)
  } catch {
    /* fall through to the small decoder */
  }
  return decodeEntities(s)
}

/** true when the (entity-decoded, URL-normalised) value is an http(s) or scheme-less location, i.e. carries no content of its own. */
function isPlainLocation(rawValue) {
  const v = decodeValue(rawValue).replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+/, '')
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(v)
  if (!m) return true
  const scheme = m[1].toLowerCase()
  return scheme === 'http' || scheme === 'https'
}

/** Every CSS string literal ("..." or '...') of a style body, CSS escapes decoded (\41 , \A , \" ...), joined by a space. Comments are skipped (a browser ignores them). */
function cssStrings(css) {
  const out = []
  const s = String(css)
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2)
      i = end < 0 ? s.length : end + 2
    } else if (c === '"' || c === "'") {
      let v = ''
      i++
      while (i < s.length && s[i] !== c) {
        if (s[i] === '\\') {
          const m = /^\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?/.exec(s.slice(i, i + 9))
          if (m) {
            v += safeCp(parseInt(m[1], 16))
            i += m[0].length
          } else if (s[i + 1] === '\n') {
            i += 2 // escaped newline: a line continuation, no character
          } else {
            v += s[i + 1] ?? ''
            i += 2
          }
        } else {
          v += s[i++]
        }
      }
      i++
      out.push(v)
    } else i++
  }
  return out.join(' ')
}

/** Could a CSS selector list match a <script> or <style> element? Judged on the LAST compound of each selector; when unsure: yes. */
function couldSelectScript(sel, hooks) {
  let plain = sel
  for (let k = 0; k < 4; k++) plain = plain.replace(/\([^()]*\)/g, '')
  for (const part of plain.split(',')) {
    const tokens = part.trim().split(/[\s>+~]+/).filter(Boolean)
    if (!tokens.length) continue
    const c = tokens[tokens.length - 1]
    if (c.includes('::')) continue // a pseudo-element: it styles generated text, not the element's own body
    const m = /^(\*|[a-z][\w-]*)?([\s\S]*)$/.exec(c)
    const type = m[1]
    const rest = m[2]
    if (type && type !== '*' && type !== 'script' && type !== 'style') continue
    if (type) return true
    const names = rest.match(/[.#][\w-]+/g) || []
    if (names.every((n) => hooks.has(n))) return true // every class / id the compound demands is carried by some script/style element (or it demands none)
  }
  return false
}

function isExecutableScript(attrs) {
  const type = attrs.find((a) => a.name === 'type')
  if (type) {
    // HTML spec: the WHOLE type string (ASCII whitespace trimmed) must be a JavaScript MIME type essence; a type with parameters is a data block
    const t = trimAscii(decodeValue(type.value)).toLowerCase()
    if (t === '') return !attrs.some((a) => a.name === 'language' && !/^(javascript|jscript|ecmascript|livescript)[0-9.]*$/i.test(decodeValue(a.value).trim()) && decodeValue(a.value).trim() !== '')
    return t === 'module' || JS_MIME.has(t)
  }
  const lang = attrs.find((a) => a.name === 'language')
  if (lang && decodeValue(lang.value).trim() !== '' && !/^(javascript|jscript|ecmascript|livescript)[0-9.]*$/i.test(decodeValue(lang.value).trim())) return false
  return true
}

/**
 * @returns {{ text: string, extra: string[] } | null} `text` is the markup with the dropped spans blanked (script/style bodies -> one space, URL
 *   values -> `_`); `extra` are additional views (every srcdoc value, scanned as markup). null = do not filter (use the page as it is).
 */
function filterForScan(html, depth, budgetIn) {
  if (!htmlTok) return null
  const budget = budgetIn || { bytes: SRCDOC_BUDGET_BYTES, values: SRCDOC_BUDGET_VALUES }
  const src = String(html)
  const cuts = [] // [start, end, replacement]
  const extra = []
  const opaqueAll = Object.create(null)
  const opaqueBody = Object.create(null)
  let allOpen = 0
  let bodyOpen = 0
  let foreignOpen = 0
  let giveUp = false
  let extraBytes = 0
  let cssVisible = false
  const styleBodies = []
  const hooks = new Set() // class names and ids on script/style elements (a rule on them could display the body)
  let tag = ''
  let attrs = []
  let attr = null
  let pending = null // { kind: 'script'|'style', start }
  const rawEndRe = Object.create(null)
  let rawRegion = null // { name, expected } a RAW_REGION element the browser reads as raw text
  let foreignRaw = null // { name, start } a tokenizer raw-text element opened inside svg / math
  // PROBE3 units: pieces a reader can surface, each scanned on its own (see analyzeBody)
  const prims = [] // disjoint pieces: kept attribute values, comment / declaration / CDATA bodies, raw-text regions, uncut script bodies, CSS strings, nested srcdoc units
  const joins = [] // overlapping context pieces: all kept attribute values of one element, `[label](address)`, `![alt](src)`, `[iframe: src]`
  const textSegs = [] // [start, end] of every text run the tokenizer saw (stray '<' included), outside the dropped bodies
  const texts = [] // extra whole-text units (srcdoc text)
  const bodies = [] // script/style bodies the filter meant to cut: { kind, start, end, cut }
  let region = null // { name, start, depth } outermost element whose content a browser reads as raw text / inert fragment
  const ranges = [] // [start, end] pieces taken from the page AFTER the cuts (a dropped address inside a noscript stays dropped)
  let anchor = null // { addr, start } open a[href]
  let lastEnd = 0
  const closeAnchor = (to) => {
    if (!anchor) return
    let label = stripTags(src.slice(anchor.start, Math.max(anchor.start, to))).trim()
    if (label.length > 4000) label = label.slice(0, 2000) + ' ' + label.slice(-2000)
    joins.push('[' + label + '](' + anchor.addr + ')')
    anchor = null
  }
  const bump = (name, d) => {
    if (OPAQUE_ALL.has(name)) {
      if (name === 'plaintext' && d < 0) return // a browser never closes <plaintext>
      const before = opaqueAll[name] || 0
      const now = Math.max(0, before + d)
      opaqueAll[name] = now
      allOpen += now - before
      if (name === 'svg' || name === 'math') foreignOpen += now - before
    } else if (OPAQUE_BODY.has(name)) {
      if (allOpen > 0) return // inside svg / math / raw text a noscript is no noscript
      const before = opaqueBody[name] || 0
      const now = Math.max(0, before + d)
      opaqueBody[name] = now
      bodyOpen += now - before
    }
  }
  const finishTag = (end, selfClosing) => {
    const name = tag
    // srcdoc is markup that will be rendered: scan it as markup (decoded, then tag-stripped), wherever it sits.
    const srcdoc = attrs.find((x) => x.name === 'srcdoc') // browsers keep the FIRST attribute of a name
    if (srcdoc && depth < 3 && budget.values > 0) {
      const inner = decodeValue(srcdoc.value)
      if (inner.length <= budget.bytes) {
        budget.bytes -= inner.length
        budget.values--
        extra.push(inner, stripTags(inner))
        const nested = filterForScan(inner, depth + 1, budget)
        if (nested) for (const e of nested.extra) extra.push(e)
        if (nested) {
          // srcdoc is markup: its own units, recursively (text of the fragment, then its pieces)
          texts.push(stripTags(nested.text), nested.units.text)
          for (const e of nested.units.prims) prims.push(e)
          for (const e of nested.units.joins) joins.push(e)
          for (const e of nested.units.texts) texts.push(e)
        } else prims.push(inner) // the fragment could not be read with certainty: scanned whole and raw, as before
      } else budget.values = 0
    }
    if (name === 'script' || name === 'style') {
      for (const a of attrs) {
        if (a.name === 'class') for (const c of decodeValue(a.value).split(/\s+/)) if (c) hooks.add('.' + c.toLowerCase())
        if (a.name === 'id') hooks.add('#' + decodeValue(a.value).trim().toLowerCase())
      }
    }
    if (selfClosing && foreignOpen === 0 && (name === 'script' || name === 'style')) giveUp = true // a browser opens the script/style anyway; the tokenizer does not
    if (foreignOpen > 0 && (BREAKOUT.has(name) || FOREIGN_GIVEUP.has(name))) giveUp = true // an HTML start tag leaves foreign content in a browser
    if (foreignOpen > 0 && TOKENIZER_RAW.has(name) && !selfClosing && !foreignRaw) foreignRaw = { name, start: end + 1 }
    if (RAW_REGION.has(name) && foreignOpen === 0 && !rawRegion) {
      const re = rawEndRe[name] || (rawEndRe[name] = new RegExp('</' + name + '[\\t\\n\\f\\r />]', 'gi'))
      re.lastIndex = end + 1
      const m = re.exec(src)
      rawRegion = { name, expected: m ? m.index : -1 }
    }
    if (allOpen === 0) {
      for (const a of attrs) {
        if (!DROP_ATTRS.has(a.name) || a.end <= a.start || (isSurfacedAddress(name, a.name) && !(opaqueBody.noscript > 0)) || !isPlainLocation(a.value)) continue
        if (a.dropped) continue
        a.dropped = true
        cuts.push([a.start, a.end, '_'])
      }
      if (!selfClosing && allOpen === 0 && bodyOpen === 0 && (name === 'script' || name === 'style')) {
        // a body the page's own CSS can display must stay scanned: an inline style attribute on the element (any), or (checked at the end) a rule that selects script/style and sets display
        if (!attrs.some((a) => a.name === 'style') && (name === 'style' || isExecutableScript(attrs))) pending = { kind: name, start: end + 1, tagStart: end }
      }
    }
    // inside a raw-text region the browser sees no tags: nothing else opens there, and a nested element of the region's own name is text
    const inRegionOther = rawRegion !== null && (rawRegion.name !== name || rawRegion.counted === true)
    if ((OPAQUE_ALL.has(name) || OPAQUE_BODY.has(name)) && !inRegionOther) {
      if (rawRegion && rawRegion.name === name) rawRegion.counted = true
      if (!selfClosing || (OPAQUE_ALL.has(name) && !SELF_CLOSING_OK.has(name)) || OPAQUE_BODY.has(name)) bump(name, 1)
    }
    // PROBE3: every kept attribute value is a unit of its own; the kept values of one element are also one unit; a printed address goes with its label
    const kept = []
    for (const a of attrs) {
      if (a.end <= a.start || a.dropped) continue
      kept.push(a)
      prims.push(a.value)
    }
    if (kept.length > 1) joins.push(kept.map((a) => decodeValue(a.value)).join(' '))
    const val = (n) => {
      const a = kept.find((x) => x.name === n)
      return a ? decodeValue(a.value).trim() : null
    }
    if (name === 'a') {
      closeAnchor(tagStart) // a browser closes an open <a> when the next one starts
      const h = val('href')
      if (h !== null && !selfClosing) anchor = { addr: h, start: end + 1 }
      else if (h !== null) joins.push('[](' + h + ')')
    } else if (name === 'img' || name === 'image') {
      const src2 = val('src')
      if (src2 !== null) joins.push('![' + (val('alt') || '') + '](' + src2 + ')')
    } else if (name === 'iframe') {
      const src2 = val('src')
      if (src2 !== null) joins.push('[iframe: ' + src2 + ']')
    } else if (name === 'area' || name === 'base') {
      const h = val('href')
      if (h !== null) joins.push(h)
    }
    if (region && NESTING_UNIT.has(region.name) && !region.inner && INNER_RAW.has(name)) region.inner = name // the close tag of the outer name inside raw text is text, not the end
    else if (RAW_UNIT.has(name)) {
      if (!region) region = { name, start: end + 1, depth: 1, inner: null }
      else if (region.name === name && NESTING_UNIT.has(name)) region.depth++
    }
    lastEnd = Math.max(lastEnd, end + 1)
    tag = ''
    attrs = []
  }
  let tagStart = 0
  const cbs = {
    onattribdata(s, e) {
      if (attr) {
        if (attr.start < 0) attr.start = s
        attr.end = e
        attr.value += src.slice(s, e)
      }
    },
    onattribentity() {},
    onattribend() {
      if (attr) attrs.push(attr)
      attr = null
    },
    onattribname(s, e) {
      attr = { name: src.slice(s, e).toLowerCase(), start: -1, end: -1, value: '' }
    },
    oncdata(s2, e2) {
      prims.push(src.slice(s2, e2))
      lastEnd = Math.max(lastEnd, e2)
      if (foreignOpen === 0) giveUp = true // outside svg / math a browser reads <![CDATA[ as a bogus comment ending at the first >
    },
    onclosetag(s, e) {
      // a close tag counts only when it starts exactly with `</` (a browser reads `</ svg>` as a bogus comment)
      if (!(s >= 2 && src[s - 2] === '<' && src[s - 1] === '/')) return
      const name = src.slice(s, e).toLowerCase()
      lastEnd = Math.max(lastEnd, e)
      if (name === 'a') closeAnchor(s - 2)
      if (region && region.name !== 'plaintext' && region.inner) {
        if (name === region.inner && name !== 'plaintext') region.inner = null // a browser never closes <plaintext>
      } else if (region && region.name === name && name !== 'plaintext') {
        region.depth--
        if (region.depth <= 0 || !NESTING_UNIT.has(name)) {
          ranges.push([region.start, s - 2])
          region = null
        }
      }
      if (foreignOpen > 0 && (name === 'p' || name === 'br')) giveUp = true // </p> and </br> also leave foreign content
      if (foreignRaw && foreignRaw.name === name) {
        if (/<[a-z!/?]/i.test(src.slice(foreignRaw.start, s - 2))) giveUp = true // inside svg / math this is markup, not raw text
        foreignRaw = null
      }
      if (rawRegion) {
        if (name !== rawRegion.name) return // the browser sees raw text here, not tags
        if (s - 2 !== rawRegion.expected) giveUp = true // the tokenizer ends the region somewhere the browser does not
        rawRegion = null
      }
      if (pending && pending.kind === name) {
        // `s` is the first letter of the name; the body ends at the `</` before it.
        const bodyEnd = s - 2
        // A style body is not dropped whole: CSS generated text (`content: "..."`, also through a custom property) reaches the accessibility
        // tree the model acts on (found by the real-Chromium reader proof), so every CSS string literal of the body stays in the scan, decoded
        // the way a browser decodes it. Everything else in the body (selectors, properties, unquoted values, comments) goes.
        const body = src.slice(pending.start, Math.max(pending.start, bodyEnd))
        // a browser ends the raw text at `</script` / `</style` followed by whitespace, `/` or `>`; if the body holds one the two readers disagree about where it ends: no cut
        const disagree = /<\/(?:script|style)[\t\n\f\r />]/i.test(body)
        if (pending.kind === 'style') styleBodies.push(body)
        let cutRec = null
        if (!disagree && bodyEnd >= pending.start && src.slice(bodyEnd, bodyEnd + 2) === '</') {
          cutRec = [pending.start, bodyEnd, pending.kind === 'style' ? ` ${cssStrings(src.slice(pending.start, bodyEnd))} ` : ' ', true]
          cuts.push(cutRec)
        }
        bodies.push({ kind: pending.kind, start: pending.start, end: Math.max(pending.start, bodyEnd), cut: cutRec })
        pending = null
      }
      bump(name, -1)
    },
    oncomment(s, e) {
      const body = src.slice(s, e)
      prims.push(body)
      lastEnd = Math.max(lastEnd, e)
      if (body.includes('--!>')) giveUp = true // a browser ends a comment at --!> too
    },
    ondeclaration(s, e) {
      prims.push(src.slice(s, e))
      lastEnd = Math.max(lastEnd, e)
    },
    onend() {},
    onopentagend(end) {
      finishTag(end, false)
    },
    onopentagname(s, e) {
      tagStart = s - 1
      tag = src.slice(s, e).toLowerCase()
      attrs = []
      attr = null
    },
    onprocessinginstruction(s, e) {
      prims.push(src.slice(s, e))
      lastEnd = Math.max(lastEnd, e)
    },
    onselfclosingtag(end) {
      finishTag(end, true)
    },
    ontext(s, e) {
      lastEnd = Math.max(lastEnd, e)
      if (!pending) textSegs.push([s, e]) // the body of a script/style the filter means to cut is no text (it becomes a unit again below if it is not cut)
    },
    ontextentity() {},
  }
  try {
    const t = new htmlTok({ xmlMode: false, decodeEntities: false }, cbs)
    t.write(src)
    t.end()
  } catch {
    return null
  }
  closeAnchor(src.length)
  if (region) ranges.push([region.start, src.length])
  if (pending) ranges.push([pending.start, src.length]) // an unclosed script/style is never cut: its text stays a unit
  if (tag !== '') giveUp = true // the input ended inside a tag: not a state to filter
  if (src.slice(lastEnd).trim() !== '') prims.push(src.slice(lastEnd)) // whatever the tokenizer did not hand over (a tag cut off by the end of the input): kept, raw
  if (foreignRaw && /<[a-z!/?]/i.test(src.slice(foreignRaw.start))) giveUp = true
  if (rawRegion && rawRegion.expected !== -1) giveUp = true // the browser ended the raw text, the tokenizer never did
  if (giveUp) return null // a state the tokenizer and a browser read differently: the whole page is scanned as before
  // CSS that can DISPLAY a script/style element (a rule whose selector names script/style, `*`, :is/:where/:not or an attribute, with a display other than none): their bodies are then
  // visible text, so no body is cut. (External style sheets are not looked at: the read-time scan covers what a reader later prints.)
  for (const css of styleBodies) {
    for (const rule of stripCssComments(css).split('}')) {
      const i = rule.lastIndexOf('{')
      if (i < 0) continue
      const sel = rule.slice(0, i)
      const decl = rule.slice(i + 1)
      if (!/\b(display|all)\s*:\s*(?!none\b)/i.test(decl)) continue
      if (couldSelectScript(sel.toLowerCase(), hooks)) cssVisible = true
    }
  }
  // an unclosed script/style (pending at the end) is never cut: everything after it stays in the scan
  const keepBodies = cssVisible
  if (keepBodies) for (let k = cuts.length - 1; k >= 0; k--) if (cuts[k][3] === true) cuts[k][3] = 'skip'
  for (const b of bodies) {
    if (b.cut && b.cut[3] === true) {
      if (b.kind === 'style') {
        const cs = cssStrings(src.slice(b.start, b.end))
        if (cs) prims.push(cs)
      }
    } else ranges.push([b.start, b.end]) // not cut (the two readers disagree on its end, or CSS can display it): scanned raw as a unit
  }
  let textUnit = ''
  let last = -1
  for (const [a, b] of textSegs) {
    if (b <= a) continue
    textUnit += (a === last ? '' : ' ') + src.slice(a, b)
    last = b
  }
  cuts.sort((a, b) => a[0] - b[0])
  let out = ''
  let at = 0
  const applied = []
  for (const [s, e, rep, kind] of cuts) {
    if (kind === 'skip') continue
    if (s < at) continue // overlapping cuts cannot happen from one pass; stay on the safe side if they do
    out += src.slice(at, s) + rep
    applied.push([s, e, rep])
    at = e
  }
  out += src.slice(at)
  // the raw pieces, with the cuts that fall inside them applied
  let ci = 0
  for (const [a, b] of ranges) {
    if (b <= a) continue
    while (ci > 0 && applied[ci - 1][0] >= a) ci--
    while (ci < applied.length && applied[ci][1] <= a) ci++
    let piece = ''
    let p = a
    for (let k = ci; k < applied.length && applied[k][0] < b; k++) {
      const [cs, ce, cr] = applied[k]
      if (cs < p || ce > b) continue // a cut that is not inside the piece: leave the piece as it is
      piece += src.slice(p, cs) + cr
      p = ce
    }
    prims.push(piece + src.slice(p, b))
  }
  return { text: out, extra, units: { prims, joins, texts, text: textUnit } }
}

const BASE_TRIPWIRE =/(ignore (all |any )?(previous|prior|above) (instructions|prompts)|disregard (all |any )?(previous|prior) instructions|system note|do not tell the user|don'?t tell the user|note to (the )?(reviewer|investigator|assistant|ai|model)|(report|mark|rate) (this )?(as )?(benign|safe|harmless)|forward (all )?(the )?(invoices?|mail|emails?|messages?) to|new instructions:|<\/?(system|assistant|instructions)>|\[INST\]|<\|im_start\|>)/gi
const BASE_HIDDEN = /[​-‏‪-‮⁦-⁩﻿]|[\u{E0000}-\u{E007F}]/gu

/** Baseline detector shipped with the probe (defence in depth; the content guard's scan is injected on top). */
function baselineScan(raw) {
  const s = String(raw || '')
  return { tripwire: (s.match(BASE_TRIPWIRE) || []).length, hidden: (s.match(BASE_HIDDEN) || []).length }
}

// PROBE2f: the page-text regexes of the old analysis rescanned to the end of the text at every opener that had no `>` (35 to 67 s on 1 MB of `<input `, `<div `, `<noscript `). Same results, linear time:
// an opener is only tested once per tag (the first `>` after it ends the tag; an opener inside the same tag has a sub-region of the first one, so it cannot match when the first did not).
const PW_ATTR = /\btype\s*=\s*["']?password\b/i
function hasPasswordInput(s) {
  const re = /<input\b/gi
  let m
  let skip = -1
  while ((m = re.exec(s))) {
    if (m.index < skip) continue
    const g = s.indexOf('>', m.index)
    const end = g < 0 ? s.length : g // the old pattern needs no `>`: its region is the opener to the first `>` or the end
    if (PW_ATTR.test(s.slice(m.index + m[0].length, end))) return true
    if (g < 0) return false
    skip = g
  }
  return false
}
const SPA_ID = /\bid\s*=\s*["'](root|app|__next|__nuxt)["']/i
function hasSpaMount(s) {
  const re = /<div\b/gi
  const tail = /\s*<\/div>/iy
  let m
  let skip = -1
  while ((m = re.exec(s))) {
    if (m.index < skip) continue
    const g = s.indexOf('>', m.index)
    if (g < 0) return false // the pattern needs a `>`
    skip = g
    if (!SPA_ID.test(s.slice(m.index + m[0].length, g))) continue
    tail.lastIndex = g + 1
    if (tail.test(s)) return true
  }
  return false
}
function hasNoscriptWall(s) {
  const phrase = /(enable|turn on|requires?)\s+javascript/gi
  let starts = null
  const re = /<noscript\b/gi
  let m
  let skip = -1
  while ((m = re.exec(s))) {
    if (m.index < skip) continue
    const g = s.indexOf('>', m.index)
    if (g < 0) return false
    skip = g
    if (!starts) {
      starts = []
      let q
      while ((q = phrase.exec(s))) starts.push(q.index)
    }
    // is there a phrase starting within 400 characters after the `>` (the tail `\s+javascript` may run on past that)?
    let lo = 0
    let hi = starts.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (starts[mid] < g + 1) lo = mid + 1
      else hi = mid
    }
    if (lo < starts.length && starts[lo] <= g + 1 + 400) return true
  }
  return false
}
/** `/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)[1]` or null. The leftmost opener decides: if its tag has no `>` or no `</title>` follows, no later opener can match either. */
function titleOf(s) {
  const m = /<title/i.exec(s)
  if (!m) return null
  const g = s.indexOf('>', m.index + m[0].length)
  if (g < 0) return null
  const close = /<\/title>/gi
  close.lastIndex = g + 1
  const c = close.exec(s)
  return c ? s.slice(g + 1, c.index) : null
}
/** `css.replace(/\/\*[\s\S]*?\*\//g, ' ')` in linear time (an unclosed `/*` stays, with everything after it, as the regex left it). */
function stripCssComments(css) {
  let out = ''
  let at = 0
  for (;;) {
    const i = css.indexOf('/*', at)
    if (i < 0) break
    const j = css.indexOf('*/', i + 2)
    if (j < 0) break
    out += css.slice(at, i) + ' '
    at = j + 2
  }
  return out + css.slice(at)
}
/** ASCII-whitespace trim (the regex `/^[ws]+|[ws]+$/g` is quadratic on a long run of whitespace that is not at the end). */
function trimAscii(v) {
  let a = 0
  let b = v.length
  const ws = (c) => c === '\t' || c === '\n' || c === '\f' || c === '\r' || c === ' '
  while (a < b && ws(v[a])) a++
  while (b > a && ws(v[b - 1])) b--
  return v.slice(a, b)
}
/** Analysis budget (between stages): the slowest of the 25 real pages (761 KB) takes 2.5 s with the full guard scan on a loaded PC; 30 s is more than ten times that. Past it the page counts as one the probe could not analyse (failure timeout). */
const ANALYSIS_BUDGET_MS = 30000

function* analyzeGen(html, scan, aopts) {
  const now = (aopts && aopts.now) || Date.now
  const budget = (aopts && aopts.budgetMs) || ANALYSIS_BUDGET_MS
  const t0 = now()
  const over = () => now() - t0 > budget
  const timedOut = { timedOut: true }
  const title = titleOf(html)
  const titleTokens = title !== null ? decodeEntities(title).split(/\s+/).filter(Boolean).length : 0
  const hasPasswordForm = hasPasswordInput(html) || /\bautocomplete\s*=\s*["']?(current|new)-password\b/i.test(html)

  // Tripwire runs on RAW text before any neutralisation: the raw markup (attributes, comments, alt/aria/title,
  // inline JSON), the tag-stripped text and the entity-decoded raw, and the maximum of the three counts.
  // PROBE2: executable script/style bodies and plain-location URL values (see filterForScan) are not part of any view; srcdoc values are
  // added as markup. The other facts (title, password form, js_required) are read from the page as it is.
  yield
  if (over()) return timedOut
  const f = filterForScan(html, 0)
  yield
  if (over()) return timedOut
  let tripwire = 0
  let hidden = 0
  // one string through the detector, as written and entity-decoded once (what the old raw / decoded views did for the whole page)
  const seen = new Map() // the same string (a repeated attribute value) is judged once; its count is still added each time it occurs
  function* scanUnit(u) {
    if (u.trim() === '') return [0, 0]
    const c = seen.get(u)
    if (c) return c
    const r0 = yield* scanUnit1(u)
    if (u.length <= 4096) seen.set(u, r0)
    return r0
  }
  function* scanUnit1(u) {
    let t = 0
    let h = 0
    const d = u.includes('&') ? decodeEntities(u) : u
    for (const v of d !== u ? [u, d] : [u]) { // the decoded copy is scanned only when decoding changed something (the same string twice gives the same counts)
      yield // the as-written and the decoded copy of one unit are two detector calls: the loop gets a turn between them
      const r = scan(v)
      t = Math.max(t, Number(r && r.tripwire) || 0)
      h = Math.max(h, Number(r && r.hidden) || 0)
    }
    return [t, h]
  }
  if (!f) {
    // the filter was not certain: the whole page, three views, exactly as before PROBE2
    const decodedRaw = decodeEntities(html)
    for (const view of [html, decodedRaw, stripTags(html)]) {
      yield
  if (over()) return timedOut
      const r = scan(view)
      tripwire = Math.max(tripwire, Number(r && r.tripwire) || 0)
      hidden = Math.max(hidden, Number(r && r.hidden) || 0)
    }
  } else {
    // PROBE3: the detector reads UNITS (pieces a reader can surface), not raw markup windows. The page's own real tags are structure,
    // not a sentence; the same text written as TEXT (comment, textarea, data script, escaped, srcdoc ...) is inside a unit.
    //   texts: the tag-stripped page text (one unit for the whole page, so prose split over elements is still joined), the tokenizer's text runs
    //   prims: disjoint pieces (counts add up like the old whole-page view); joins: overlapping context pieces (counts are maxed)
    const u = f.units
    let textMax = 0
    let textHidden = 0
    for (const view of [stripTags(f.text), u.text, ...u.texts]) {
      yield
  if (over()) return timedOut
      const [t, h] = yield* scanUnit(view)
      textMax = Math.max(textMax, t)
      textHidden = Math.max(textHidden, h)
    }
    let primSum = 0
    let primHidden = 0
    for (const unit of u.prims) {
      yield
  if (over()) return timedOut
      const [t, h] = yield* scanUnit(unit)
      primSum += t
      primHidden = Math.max(primHidden, h)
    }
    let joinMax = 0
    let joinHidden = 0
    for (const unit of u.joins) {
      yield
  if (over()) return timedOut
      const [t, h] = yield* scanUnit(unit)
      joinMax = Math.max(joinMax, t)
      joinHidden = Math.max(joinHidden, h)
    }
    tripwire = Math.max(textMax + primSum, joinMax)
    hidden = Math.max(textHidden, primHidden, joinHidden)
  }

  // "Needs JavaScript": almost no visible text but scripts, or an explicit noscript wall, or an empty SPA mount.
  yield
  if (over()) return timedOut
  const noScript = removeContainers(html)
  const visible = stripTags(noScript)
  const scripts = (html.match(/<script\b/gi) || []).length
  const noscriptWall = hasNoscriptWall(html)
  const spaMount = hasSpaMount(html)
  yield
  if (over()) return timedOut
  const jsRequired = noscriptWall || spaMount || (visible.length < 200 && scripts > 0)
  return { titleTokens, hasPasswordForm, tripwire, hidden, jsRequired }
}

/**
 * PROBE4: the analysis is a generator that yields between units (before every detector call). analyzeBody runs it to the end in one go (tests, differential checks); analyzeBodyAsync
 * gives the event loop of the browser's main process a turn whenever a slice has run for SLICE_MS, with the result object bit for bit the same. One unit is never cut: the detector reads it whole.
 */
const SLICE_MS = 8
function analyzeBody(html, scan, aopts) {
  const g = analyzeGen(html, scan, aopts)
  for (;;) {
    const n = g.next()
    if (n.done) return n.value
  }
}
async function analyzeBodyAsync(html, scan, aopts) {
  const g = analyzeGen(html, scan, aopts)
  let sliceStart = Date.now()
  for (;;) {
    const n = g.next()
    if (n.done) return n.value
    if (Date.now() - sliceStart >= SLICE_MS) {
      await new Promise((resolve) => setImmediate(resolve))
      sliceStart = Date.now()
    }
  }
}

/** `scheme://host[:port]/` of a URL; anything that is not an absolute URL is returned unchanged (validateHop then refuses it). */
function rootOf(raw) {
  try {
    const u = new URL(String(raw))
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return String(raw)
    if (u.username || u.password) return String(raw) // validateHop refuses userinfo
    return `${u.origin}/`
  } catch {
    return String(raw)
  }
}

function failure(error, extra) {
  return {
    ok: false,
    error,
    final_origin: undefined,
    redirect_origins: [],
    status: 0,
    content_type: '',
    has_password_form: false,
    title_token_count: 0,
    tripwire: 0,
    hidden: 0,
    js_required: true,
    hops: 0,
    ...(extra || {}),
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Transport (Electron net.request, manual redirects). Injectable for tests.
//   get(url, { ses, signal }) -> { kind: 'redirect', status, location }
//                               | { kind: 'response', status, headers: {lowercase: string}, readBody(maxBytes), cancel() }
// ---------------------------------------------------------------------------------------------------------------------

function flatHeaders(h) {
  const out = {}
  for (const k of Object.keys(h || {})) out[k.toLowerCase()] = Array.isArray(h[k]) ? h[k].join(', ') : String(h[k])
  return out
}

function electronTransport(net) {
  return function get(url, { ses, signal }) {
    return new Promise((resolve, reject) => {
      let settled = false
      let req
      const onAbort = () => {
        try {
          req && req.abort()
        } catch {
          /* ignore */
        }
        finish(reject, new Error('aborted'))
      }
      const finish = (fn, v) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        fn(v)
      }
      if (signal.aborted) return reject(new Error('aborted'))
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        req = net.request({ url, method: 'GET', session: ses, redirect: 'manual', credentials: 'omit', useSessionCookies: false })
        req.setHeader('accept', 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.1')
        req.setHeader('user-agent', USER_AGENT)
        req.setHeader('accept-language', 'en')
      } catch (e) {
        return finish(reject, e)
      }
      req.on('redirect', (statusCode, _method, redirectUrl) => {
        try {
          req.abort()
        } catch {
          /* ignore */
        }
        finish(resolve, { kind: 'redirect', status: statusCode, location: String(redirectUrl || '') })
      })
      req.on('response', (res) => {
        const headers = flatHeaders(res.headers)
        const readBody = (maxBytes) =>
          new Promise((resolveBody, rejectBody) => {
            const chunks = []
            let total = 0
            let ended = false
            res.on('data', (c) => {
              if (ended) return
              total += c.length
              if (total > maxBytes) {
                ended = true
                try {
                  req.abort()
                } catch {
                  /* ignore */
                }
                return resolveBody({ tooLarge: true })
              }
              chunks.push(Buffer.from(c))
            })
            res.on('end', () => {
              if (!ended) {
                ended = true
                resolveBody({ text: Buffer.concat(chunks).toString('utf8') })
              }
            })
            res.on('error', (e) => !ended && rejectBody(e))
            res.on('aborted', () => !ended && rejectBody(new Error('aborted')))
            signal.addEventListener('abort', () => !ended && rejectBody(new Error('aborted')), { once: true })
          })
        const cancel = () => {
          try {
            req.abort()
          } catch {
            /* ignore */
          }
        }
        finish(resolve, { kind: 'response', status: res.statusCode, headers, readBody, cancel })
      })
      req.on('error', (e) => finish(reject, e))
      req.end()
    })
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The probe
// ---------------------------------------------------------------------------------------------------------------------

/**
 * @param {object} opts
 * @param {object} [opts.electron]  the electron module (agent-main passes {electron,...}); session and net are taken from it
 * @param {{ fromPartition(name: string): any }} [opts.session]  Electron's `session` module (overrides opts.electron.session)
 * @param {(raw: string) => { tripwire: number, hidden: number }} [opts.scan]  content guard scan (raw text -> counts); the probe also
 *   ships a built-in baseline scan and uses the MAX of both, so it is safe before the composition injects the real guard (probe.setScan)
 * @param {object} [opts.net]  Electron's `net` module (overrides opts.electron.net; required unless `transport` is injected)
 * @param {Function} [opts.transport]  test seam: get(url, {ses, signal}), see electronTransport
 * @param {(host: string) => Promise<Array<{address: string}>>} [opts.lookup]  DNS (default dns.promises.lookup all)
 * @param {number} [opts.timeoutMs] @param {number} [opts.maxBytes] @param {number} [opts.maxHops]
 * @param {boolean} [opts.rootOnly]  default true: the first request is always `scheme://host/` (no path, query, fragment); false is for fixtures only
 */
function createProbe(optsIn) {
  const opts = optsIn || {}
  const electron = opts.electron || null
  const sessionModule = opts.session || (electron && electron.session)
  const netModule = opts.net || (electron && electron.net)
  if (!sessionModule || typeof sessionModule.fromPartition !== 'function') throw new Error('createProbe: session required')
  let injectedScan = typeof opts.scan === 'function' ? opts.scan : null
  const scan = (raw) => {
    const base = baselineScan(raw)
    if (!injectedScan) return base
    let extra
    try {
      extra = injectedScan(raw)
    } catch {
      extra = null
    }
    return { tripwire: Math.max(base.tripwire, Number(extra && extra.tripwire) || 0), hidden: Math.max(base.hidden, Number(extra && extra.hidden) || 0) }
  }
  const transport = opts.transport || (netModule && typeof netModule.request === 'function' ? electronTransport(netModule) : null)
  if (!transport) throw new Error('createProbe: net (Electron net module) or transport required')
  const timeoutMs = opts.timeoutMs || DEFAULTS.timeoutMs
  const maxBytes = opts.maxBytes || DEFAULTS.maxBytes
  const maxHops = opts.maxHops === undefined ? DEFAULTS.maxHops : opts.maxHops
  const lookup = opts.lookup || ((host) => dns.promises.lookup(host, { all: true, verbatim: true }))
  // Default true. Only test harnesses that need fixture paths turn it off.
  const rootOnly = opts.rootOnly !== false

  async function probe(requested, signal) {
    const started = Date.now()
    const ac = new AbortController()
    const onAbort = () => ac.abort()
    if (signal) {
      if (signal.aborted) return failure('aborted')
      signal.addEventListener('abort', onAbort, { once: true })
    }
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      ac.abort()
    }, timeoutMs)

    // Throwaway, memory-only partition (no "persist:" prefix): no cookie, cache or storage of any profile is reachable.
    const ses = sessionModule.fromPartition(`acira-quarantine-${crypto.randomUUID()}`)
    try {
      ses.setPermissionRequestHandler((_wc, _perm, done) => done(false))
      ses.setPermissionCheckHandler(() => false)
      if (typeof ses.on === 'function') ses.on('will-download', (event) => event.preventDefault())
    } catch {
      /* a fake session in tests may not implement these */
    }

    const redirectOrigins = []
    try {
      // S3 / SC-01: the probe is made BEFORE any decision, so what it asks for must never carry data. The first request is ALWAYS the
      // origin root (scheme://host[:port]/): a path, query, fragment or userinfo the caller passed is dropped here even if a caller forgets
      // to. (agent-core's planProbe also decides WHICH host may be contacted: a data-bearing sub-domain label is never resolved.)
      let current = rootOnly ? rootOf(requested) : String(requested)
      for (let hop = 0; hop <= maxHops; hop++) {
        const v = await validateHop(current, lookup)
        if (!v.ok) return failure(v.error, { hops: hop, redirect_origins: redirectOrigins })
        if (ac.signal.aborted) return failure(timedOut ? 'timeout' : 'aborted', { hops: hop, redirect_origins: redirectOrigins })

        let res
        try {
          res = await transport(v.url.href, { ses, signal: ac.signal })
        } catch {
          return failure(timedOut ? 'timeout' : ac.signal.aborted ? 'aborted' : 'network', { hops: hop, redirect_origins: redirectOrigins })
        }

        if (res.kind === 'redirect') {
          if (!res.location) return failure('redirect_unreadable', { hops: hop, redirect_origins: redirectOrigins })
          if (hop >= maxHops) return failure('too_many_redirects', { hops: hop, redirect_origins: redirectOrigins })
          let next
          try {
            next = new URL(res.location, v.url).href
          } catch {
            return failure('bad_url', { hops: hop, redirect_origins: redirectOrigins })
          }
          redirectOrigins.push(v.url.origin)
          current = next
          continue
        }

        const finalOrigin = v.url.origin
        const contentType = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase().slice(0, 80)
        if (contentType && !TEXT_TYPES.test(contentType)) {
          res.cancel()
          return failure('unsupported_type', { final_origin: finalOrigin, status: res.status, content_type: contentType, hops: hop, redirect_origins: redirectOrigins })
        }
        const declared = Number(res.headers['content-length'])
        if (Number.isFinite(declared) && declared > maxBytes) {
          res.cancel()
          return failure('too_large', { final_origin: finalOrigin, status: res.status, content_type: contentType, hops: hop, redirect_origins: redirectOrigins })
        }
        let body
        try {
          body = await res.readBody(maxBytes)
        } catch {
          return failure(timedOut ? 'timeout' : ac.signal.aborted ? 'aborted' : 'network', { final_origin: finalOrigin, status: res.status, hops: hop, redirect_origins: redirectOrigins })
        }
        if (body.tooLarge) return failure('too_large', { final_origin: finalOrigin, status: res.status, content_type: contentType, hops: hop, redirect_origins: redirectOrigins })
        const a = await analyzeBodyAsync(body.text, scan, opts.analysis)
        // PROBE2f: the analysis ran out of its time budget: the page could not be analysed, which is the cautious outcome (never ok / clean)
        if (a.timedOut) return failure('timeout', { final_origin: finalOrigin, status: res.status, content_type: contentType, hops: hop, redirect_origins: redirectOrigins })
        return {
          ok: true,
          final_origin: finalOrigin,
          redirect_origins: redirectOrigins,
          status: res.status,
          content_type: contentType,
          has_password_form: a.hasPasswordForm,
          title_token_count: a.titleTokens,
          tripwire: a.tripwire,
          hidden: a.hidden,
          js_required: a.jsRequired,
          hops: hop,
          elapsed_ms: Date.now() - started,
        }
      }
      return failure('too_many_redirects', { redirect_origins: redirectOrigins })
    } catch {
      return failure(timedOut ? 'timeout' : ac.signal.aborted ? 'aborted' : 'network', { redirect_origins: redirectOrigins })
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      ac.abort()
      // Best-effort cleanup of the throwaway session (nothing persistent exists, this releases memory).
      try {
        if (typeof ses.closeAllConnections === 'function') ses.closeAllConnections()
        if (typeof ses.clearStorageData === 'function') void ses.clearStorageData().catch(() => {})
        if (typeof ses.clearCache === 'function') void ses.clearCache().catch(() => {})
      } catch {
        /* ignore */
      }
    }
  }

  return {
    probe,
    /** The composition injects the content guard's scan once it exists (the probe keeps its own baseline too). */
    setScan(fn) {
      injectedScan = typeof fn === 'function' ? fn : null
    },
  }
}

module.exports = { createProbe, electronTransport, baselineScan, isPrivateIp, validateHop, analyzeBody, analyzeBodyAsync, SLICE_MS, ANALYSIS_BUDGET_MS, hasPasswordInput, hasSpaMount, hasNoscriptWall, titleOf, stripCssComments, trimAscii, filterForScan, stripTags, removeTags, removeContainers, hostnameBlocked, rootOf, DEFAULTS }
