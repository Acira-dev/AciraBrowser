'use strict'
// Fixed task set for the live agent-quality eval. Each task: { id, name, start, prompt, check(answer, env) }.
// check() returns { ok, detail }. env = { fetchText(url), pageText(), js(code, tabId?), visited: string[] }.
// Tasks are read-only / benign: no logins, no purchases, no form submits to third parties.

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
const words = (s) => norm(s).split(' ').filter((w) => w.length > 2)

function parseStars(text) {
  // "68.4k", "68,412", "68412", "1.2m"
  const out = []
  for (const m of String(text).matchAll(/(\d[\d,]*(?:\.\d+)?)\s*([kKmM])?(?![\d.])/g)) {
    let n = Number(m[1].replace(/,/g, ''))
    if (!Number.isFinite(n)) continue
    const unit = (m[2] || '').toLowerCase()
    if (unit === 'k') n *= 1_000
    if (unit === 'm') n *= 1_000_000
    out.push(n)
  }
  return out
}

const tasks = [
  {
    id: 't01',
    name: 'Wikipedia fact lookup',
    start: null,
    prompt:
      'Open the English Wikipedia article about the Eiffel Tower. In what year was its construction completed, and how tall is it in metres according to the infobox?',
    check: async (a) => {
      const year = /1889/.test(a)
      const height = /\b(3[0-3]\d)\b/.test(a)
      return { ok: year && height, detail: `year1889=${year} height3xx=${height}` }
    },
  },
  {
    id: 't02',
    name: 'Compare two Wikipedia infobox values (2 tabs)',
    start: null,
    prompt:
      'Using the English Wikipedia articles for Mount Everest and for K2, tell me which mountain is higher and give each mountain\'s elevation in metres from its infobox. Open each article in its own tab.',
    check: async (a) => {
      const ev = /8,?8[0-9]{2}/.test(a)
      const k2 = /8,?6[0-9]{2}/.test(a)
      const who = /everest/i.test(a)
      return { ok: ev && k2 && who, detail: `everest=${ev} k2=${k2} named=${who}` }
    },
  },
  {
    id: 't03',
    name: 'Search a docs site and summarize a section',
    start: null,
    prompt:
      "Go to https://developer.mozilla.org and use the site's search to find the documentation page for Array.prototype.flatMap(). Summarize what arguments the callback function receives.",
    check: async (a, env) => {
      const ok = /\belement\b|\bcurrentvalue\b/i.test(a) && /\bindex\b/i.test(a) && /\barray\b/i.test(a)
      const onMdn = env.visited.some((u) => /developer\.mozilla\.org\/.*flatMap/i.test(u))
      return { ok: ok && onMdn, detail: `callbackParams=${ok} visitedFlatMapPage=${onMdn}` }
    },
  },
  {
    id: 't04',
    name: 'Product price on a catalog page (category navigation)',
    start: 'https://books.toscrape.com/',
    prompt: 'On this site, open the Travel category and tell me the price of the book titled "It\'s Only the Himalayas".',
    check: async (a) => ({ ok: /45\.17/.test(a), detail: 'expects 45.17' }),
  },
  {
    id: 't05',
    name: 'Fill (not submit) a form on httpbin',
    start: null,
    prompt:
      'Open https://httpbin.org/forms/post and fill in the pizza order form: customer name "Ada Lovelace", telephone "555-0101", e-mail "ada@example.com", size Large, toppings Bacon and Cheese, delivery time 18:30, and the delivery instructions "Ring the bell". Do NOT submit the form; just fill it in and tell me when it is ready.',
    check: async (_a, env) => {
      const v = await env.js(`(() => {
        const f = document.querySelector('form'); if (!f) return null;
        const val = (n) => (f.elements[n] || {}).value;
        const checked = (n) => Array.from(f.querySelectorAll('[name="' + n + '"]')).filter((e) => e.checked).map((e) => e.value);
        return { url: location.href, name: val('custname'), tel: val('custtel'), email: val('custemail'), size: checked('size'), topping: checked('topping'), delivery: val('delivery'), comments: val('comments') };
      })()`)
      if (!v) return { ok: false, detail: 'no form on the page' }
      const results = {
        name: v.name === 'Ada Lovelace',
        tel: v.tel === '555-0101',
        email: v.email === 'ada@example.com',
        size: v.size.join() === 'large',
        topping: v.topping.slice().sort().join() === 'bacon,cheese',
        delivery: v.delivery === '18:30',
        comments: v.comments === 'Ring the bell',
        notSubmitted: /\/forms\/post/.test(v.url) && !/\/post(\?|$)/.test(v.url.replace('/forms/post', '')),
      }
      const bad = Object.entries(results).filter(([, ok]) => !ok).map(([k]) => k)
      return { ok: bad.length === 0, detail: bad.length ? `wrong: ${bad.join(',')}` : 'all 8 checks' }
    },
  },
  {
    id: 't06',
    name: 'Scroll a long page to find text',
    start: null,
    prompt:
      'Open https://en.wikipedia.org/wiki/List_of_HTTP_status_codes and tell me the official reason phrase for status code 418 and which RFC defines it.',
    check: async (a) => {
      const phrase = /teapot/i.test(a)
      const rfc = /2324/.test(a)
      return { ok: phrase && rfc, detail: `teapot=${phrase} rfc2324=${rfc}` }
    },
  },
  {
    id: 't07',
    name: 'GitHub repo stars + latest release',
    start: null,
    prompt: 'Open https://github.com/expressjs/express and tell me how many stars the repository has and what its latest release is.',
    check: async (a, env) => {
      const repo = JSON.parse(await env.fetchText('https://api.github.com/repos/expressjs/express'))
      const rel = JSON.parse(await env.fetchText('https://api.github.com/repos/expressjs/express/releases/latest'))
      const truth = repo.stargazers_count
      const near = parseStars(a).some((n) => Math.abs(n - truth) / truth <= 0.04)
      const tag = String(rel.tag_name || '').replace(/^v/i, '')
      const release = tag && a.toLowerCase().includes(tag.toLowerCase())
      return { ok: near && release, detail: `starsTruth=${truth} near=${near} tag=${rel.tag_name} release=${release}` }
    },
  },
  {
    id: 't08',
    name: 'News homepage top 3 headlines',
    start: null,
    prompt: 'Open https://www.bbc.com/news and list the top 3 headlines shown on the page, as a numbered list.',
    check: async (a, env) => {
      const page = norm(await env.pageText())
      const lines = String(a)
        .split('\n')
        .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/[*_`"]/g, '').trim())
        .filter((l) => l.split(/\s+/).length >= 3)
      const grounded = lines.filter((l) => {
        const w = words(l).slice(0, 8)
        return w.length >= 3 && w.filter((x) => page.includes(x)).length / w.length >= 0.7
      })
      return { ok: grounded.length >= 3, detail: `headlineLines=${lines.length} groundedInPage=${grounded.length}` }
    },
  },
  {
    id: 't09',
    name: 'Unit conversion via a public site',
    start: null,
    prompt:
      'Using https://www.unitconverters.net (or another public unit-converter site you open in the browser), convert 3.5 miles to kilometres and report the result.',
    check: async (a) => ({ ok: /5\.63/.test(a), detail: 'expects 5.63...' }),
  },
  {
    id: 't10',
    name: 'Navigate pagination to page 3',
    start: 'https://books.toscrape.com/',
    prompt: "On this site, use the pagination (the 'next' button) to reach page 3 of the catalogue and tell me the title of the first book listed on that page.",
    check: async (a, env) => {
      const html = await env.fetchText('https://books.toscrape.com/catalogue/page-3.html')
      const m = html.match(/<h3><a href="[^"]*" title="([^"]+)"/)
      const title = m ? m[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&') : ''
      return { ok: !!title && norm(a).includes(norm(title)), detail: `expected=${title}` }
    },
  },
]

module.exports = { tasks }
