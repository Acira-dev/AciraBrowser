// SPDX-License-Identifier: AGPL-3.0-only
// Agent review round 2 (19 Dec 2026, area review): ordinary public pages the agent must be able to load, read and take links from, in a REAL headless Chromium with local pages
// that have the shapes of the sites named in the founder's task (Reddit-like feeds, a long article with a comment form, a page that clears its own "Just a moment" check, a page that
// fills in late). No request leaves the machine (test/cdp/hunt-host.ts).
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { setSearchFetch, setSearchKeylessProviders } from '../../src/tools/search'
import type { ToolContext } from '../../src/contracts'
import { makeCtx } from '../tools/fakes'
import { call } from './hunt-common'
import { huntBrowser, huntServer, page, type HuntBrowser, type HuntHost, type HuntServer } from './hunt-host'

let b: HuntBrowser | undefined
let srv: HuntServer
const hosts: HuntHost[] = []

const lorem = (n: number): string => Array.from({ length: n }, (_, i) => `Paragraph ${i + 1}: agent browsers read the page, plan the work and ask before anything is sent.`).join('</p><p>')

beforeAll(async () => {
  b = await huntBrowser()
  srv = await huntServer({
    // a long article with a comment form that carries a visible reCAPTCHA v2 checkbox (a WordPress-style blog, a news site's comment box)
    '/article-recaptcha': page(`<article><h1>Agent browsers, one year on</h1><p>${lorem(40)}</p></article>
      <form id="comment" action="/post-comment" method="post"><h2>Leave a comment</h2><textarea name="c"></textarea>
      <div class="g-recaptcha" data-sitekey="k" style="width:304px;height:78px;border:1px solid #ccc">I'm not a robot</div><button type="submit">Post comment</button></form>`, 'Agent browsers, one year on'),
    // the same widget as a hCaptcha / Turnstile newsletter box under a long page
    '/article-turnstile': page(`<article><h1>Weekly digest</h1><p>${lorem(40)}</p></article>
      <form action="/subscribe" method="post"><input type="email" name="e"><div class="cf-turnstile" style="width:300px;height:65px;border:1px solid #ccc"></div><button>Subscribe</button></form>`, 'Weekly digest'),
    '/article-hcaptcha': page(`<article><h1>Release notes</h1><p>${lorem(40)}</p></article>
      <form action="/contact" method="post"><input name="n"><div class="h-captcha" style="width:300px;height:78px;border:1px solid #ccc"></div><button>Send</button></form>`, 'Release notes'),
    // a real wall: a short page whose only content is the checkbox
    '/wall-recaptcha': page('<h1>Before you continue</h1><div class="g-recaptcha" data-sitekey="k" style="width:304px;height:78px;border:1px solid #ccc">I\'m not a robot</div>', 'Before you continue'),
    // a real wall on a long page: a fixed modal over the content
    '/modal-turnstile': page(`<article><h1>Long page</h1><p>${lorem(40)}</p></article>
      <div style="position:fixed;inset:20% 20%;background:#fff;border:2px solid #333;z-index:99" role="dialog"><p>Please complete the check to continue.</p><div class="cf-turnstile" style="width:300px;height:65px;border:1px solid #ccc"></div></div>`, 'Long page'),
    // "Just a moment..." that the page clears by itself after about two seconds (a non-interactive JavaScript check)
    '/cf-self': (req, res) => {
      const ok = /(^|;\s*)cf_ok=1/.test(String(req.headers.cookie ?? ''))
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(
        ok
          ? page(`<h1>Recent posts about agent browsers</h1><p>${lorem(12)}</p><a href="/r/agentbrowsers/comments/abc/first_post/">First post</a>`, 'Recent posts')
          : page('<h1>Checking your browser before accessing the site.</h1><p>This process is automatic. Your browser will redirect shortly.</p><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=1"></script>', 'Just a moment...'),
      )
    },
    '/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1': (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-store' })
      res.end('setTimeout(function(){document.cookie="cf_ok=1; path=/";location.reload()},2000)')
    },
    // "Just a moment..." that never clears and shows no box
    '/cf-stuck': page('<h1>Checking your browser before accessing the site.</h1><p>This process is automatic.</p><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v3?ray=3"></script>', 'Just a moment...'),
    '/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v3': (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/javascript' })
      res.end('/* never finishes */')
    },
    // "Just a moment..." that needs a person (a visible Turnstile checkbox) and never clears
    '/cf-manual': page('<h1>Verify you are human</h1><p>Please verify you are human by completing the action below.</p><div class="cf-turnstile" style="width:300px;height:65px;border:1px solid #ccc"></div><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v2?ray=2"></script>', 'Just a moment...'),
    '/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v2': (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/javascript' })
      res.end('/* waits for a person */')
    },
    // a feed that fills in late: a skeleton first, the posts 4 seconds later (a script that fetches them)
    '/late-feed': page(`<div id="app"><p>Loading…</p></div><script>setTimeout(function(){fetch('/api/posts').then(function(r){return r.json()}).then(function(d){document.getElementById('app').innerHTML='<h1>Posts about agent browsers</h1>'+d.map(function(p){return '<div class="post"><a href="'+p.href+'">'+p.title+'</a><span> '+p.author+'</span></div>'}).join('')})},4000)</script>`, 'Feed'),
    '/api/posts': (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify([1, 2, 3, 4, 5].map((i) => ({ href: `/r/agentbrowsers/comments/p${i}/post_${i}/`, title: `Post number ${i} about agent browsers`, author: `u/author${i}` }))))
    },
    // a Reddit-like feed whose rows are custom elements with open shadow roots: the title link lives inside the shadow tree of each row
    '/shadow-feed': page(`<h1>Search results</h1><div id="feed"></div><script>
      class Row extends HTMLElement{connectedCallback(){var r=this.attachShadow({mode:'open'});r.innerHTML='<div><a href="'+this.getAttribute('href')+'">'+this.getAttribute('title')+'</a> <span>'+this.getAttribute('meta')+'</span></div>'}}
      customElements.define('post-row',Row);
      for(var i=1;i<=6;i++){var e=document.createElement('post-row');e.setAttribute('href','/r/agentbrowsers/comments/s'+i+'/shadow_post_'+i+'/');e.setAttribute('title','Shadow post '+i);e.setAttribute('meta','r/agentbrowsers');document.getElementById('feed').appendChild(e)}
    </script>`, 'Shadow feed'),
    // a Reddit-like search results page: each post is a custom element (open shadow root) whose title link is slotted from the light DOM, with a comments link, a subreddit link and a thumbnail link to the same thread
    '/reddit-like/search': page(`<h1>Search results for agent browsers</h1><div id="results"></div><script>
      class Post extends HTMLElement{connectedCallback(){var r=this.attachShadow({mode:'open'});r.innerHTML='<article><slot name="title"></slot><slot name="meta"></slot><a class="cmt" href="'+this.getAttribute('permalink')+'">'+this.getAttribute('comments')+' comments</a></article>'}}
      customElements.define('shreddit-post',Post);
      var data=[['agentbrowsers','Which agent browsers actually work in 2026?','ab1',142],['LocalLLaMA','Built my own agent browser with a local model','ab2',87],['webdev','Agent browsers keep asking me to solve captchas','ab3',33],['selfhosted','Open source agent browser, AGPL, sandboxed','ab4',58]];
      data.forEach(function(d){var e=document.createElement('shreddit-post');var pl='/r/'+d[0]+'/comments/'+d[2]+'/'+d[1].toLowerCase().replace(/[^a-z0-9]+/g,'_')+'/';e.setAttribute('permalink',pl);e.setAttribute('comments',d[3]);
        e.innerHTML='<a slot="title" href="'+pl+'">'+d[1]+'</a><span slot="meta"><a href="/r/'+d[0]+'/">r/'+d[0]+'</a> 3 days ago</span>';document.getElementById('results').appendChild(e)});
    </script>`, 'agent browsers - Reddit'),
    // short pages that move on by themselves (a link shortener, a "taking you to the post" page): a script, a meta refresh, and one that only says please wait
    '/js-redirect': page('<p>Redirecting…</p><script>setTimeout(function(){location.replace("/redir-final")},900)</script>', 'Redirecting'),
    '/meta-redirect': page('<p>Taking you to the post…</p>', 'Redirecting', '<meta http-equiv="refresh" content="2;url=/redir-final">'),
    '/js-redirect-other': (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(page(`<p>Redirecting…</p><script>setTimeout(function(){location.replace(${JSON.stringify(srv.other('/redir-final'))})},1800)</script>`, 'Redirecting'))
    },
    '/please-wait': page('<p>Please wait while we load your page.</p>', 'One moment'),
    '/plain-short': page('<h1>Hello</h1><p>A short page.</p>', 'Short'),
    '/redir-final': page('<h1>The real post</h1><p>Body of the post about agent browsers.</p>', 'Final'),
    // a feed where each post has several links to the same page (title, comments, thumbnail), as Reddit and Hacker News have
    '/dup-feed': page(
      `<h1>Feed</h1>${[1, 2, 3].map((i) => `<div><a href="/r/x/comments/d${i}/t${i}/"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a><a href="/r/x/comments/d${i}/t${i}/">Duplicate post ${i}</a><a href="/r/x/comments/d${i}/t${i}/">${i * 10} comments</a><a href="#">share</a><a href="javascript:void(0)">menu</a></div>`).join('')}`,
      'Dup feed',
    ),
  })
}, 60_000)
afterAll(async () => {
  setSearchFetch(undefined)
  setSearchKeylessProviders(undefined)
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function open(path: string, opts: { armLoad?: boolean } = { armLoad: true }) {
  const host = await b!.host(opts)
  hosts.push(host)
  const id = await host.add(srv.url('/blank-start'))
  const ctx = makeCtx(host, [id]) as ToolContext
  return { host, id, ctx, url: srv.url(path) }
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('H1: a robot check that is a form field on an ordinary page is not a wall', () => {
  for (const [path, label] of [['/article-recaptcha', 'reCAPTCHA checkbox in a comment form'], ['/article-turnstile', 'Turnstile box in a newsletter form'], ['/article-hcaptcha', 'hCaptcha box in a contact form']] as const) {
    run(`${label}: navigate reads the article and says nothing is blocking`, async () => {
      const { ctx, id, url } = await open(path)
      const r = await call(ctx, 'navigate', { tab: id, url })
      expect(r.ok).toBe(true)
      expect(r.data.humanCheck).toBeUndefined()
      expect(String(r.data.text)).toMatch(/Agent browsers|Weekly digest|Release notes/)
    })
  }
  run('a short page that is only the checkbox is still a wall', async () => {
    const { ctx, id, url } = await open('/wall-recaptcha')
    const r = await call(ctx, 'navigate', { tab: id, url })
    expect(r.ok).toBe(true)
    expect(r.data.humanCheck?.blocking).toBe(true)
  })
  run('a modal challenge over a long page is still a wall', async () => {
    const { ctx, id, url } = await open('/modal-turnstile')
    const r = await call(ctx, 'navigate', { tab: id, url })
    expect(r.ok).toBe(true)
    expect(r.data.humanCheck?.blocking).toBe(true)
  })
})

describe('H2: a "Just a moment" check the page clears by itself', () => {
  run('navigate waits for it and returns the real page, not a hand-back', async () => {
    const { ctx, id, url } = await open('/cf-self')
    const r = await call(ctx, 'navigate', { tab: id, url })
    expect(r.ok).toBe(true)
    expect(r.data.humanCheck).toBeUndefined()
    expect(String(r.data.text)).toContain('Recent posts about agent browsers')
  }, 90_000)
  run('tabs open waits for it too', async () => {
    const { ctx, url } = await open('/cf-self')
    const r = await call(ctx, 'tabs', { action: 'open', url })
    expect(r.ok).toBe(true)
    expect(r.data.humanCheck).toBeUndefined()
    expect(String(r.data.text)).toContain('Recent posts about agent browsers')
  }, 90_000)
  run('a check that never clears (no box to act on) is waited for a bounded time, then handed back', async () => {
    const { ctx, id, url } = await open('/cf-stuck')
    const t0 = Date.now()
    const r = await call(ctx, 'navigate', { tab: id, url })
    expect(r.ok).toBe(true)
    expect(r.data.humanCheck?.blocking).toBe(true)
    expect(Date.now() - t0).toBeLessThan(16_000)
  }, 90_000)
  run('a check that needs a person (a visible checkbox) is handed back at once, without a long wait', async () => {
    const { ctx, id, url } = await open('/cf-manual')
    const t0 = Date.now()
    const r = await call(ctx, 'navigate', { tab: id, url })
    expect(r.ok).toBe(true)
    expect(r.data.humanCheck?.blocking).toBe(true)
    expect(Date.now() - t0).toBeLessThan(9_000)
  }, 90_000)
})

describe('H6: a short page that moves on by itself', () => {
  for (const [path, label] of [['/js-redirect', 'a script redirect after 0.9 s'], ['/meta-redirect', 'a meta refresh after 2 s']] as const) {
    run(`${label}: navigate returns the page it moved on to`, async () => {
      const { ctx, id } = await open(path)
      const r = await call(ctx, 'navigate', { tab: id, url: srv.url(path) })
      expect(r.ok).toBe(true)
      expect(String(r.data.url)).toContain('/redir-final')
      expect(String(r.data.text)).toContain('The real post')
    })
  }
  run('a move to ANOTHER site is not read in the step: the result says where the tab went and how to look, and holds none of that page', async () => {
    const { ctx, id } = await open('/js-redirect-other')
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/js-redirect-other') })
    expect(r.ok).toBe(true)
    expect(String(r.data.text)).toMatch(/This page sent the tab on to localhost\. That page was not read in this step: take a snapshot/)
    expect(String(r.data.text)).not.toContain('The real post')
    // the model's next look is an ordinary snapshot of that page
    const snap = await call(ctx, 'snapshot', { tab: id })
    expect(String(snap.data.text)).toContain('The real post')
  })
  run('tabs open: the same (another site is not read in the step)', async () => {
    const { ctx } = await open('/js-redirect-other')
    const r = await call(ctx, 'tabs', { action: 'open', url: srv.url('/js-redirect-other') })
    expect(r.ok).toBe(true)
    expect(String(r.data.text)).toMatch(/sent the tab on to localhost/)
    expect(String(r.data.text)).not.toContain('The real post')
  })
  run('a short page that says please wait but stays is returned after a short bounded wait', async () => {
    const { ctx, id } = await open('/please-wait')
    const t0 = Date.now()
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/please-wait') })
    expect(r.ok).toBe(true)
    expect(String(r.data.text)).toContain('Please wait while we load your page.')
    expect(Date.now() - t0).toBeLessThan(9_000)
  })
  run('a plain short page costs no wait', async () => {
    const { ctx, id } = await open('/plain-short')
    const t0 = Date.now()
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/plain-short') })
    expect(r.ok).toBe(true)
    expect(String(r.data.text)).toContain('A short page.')
    expect(Date.now() - t0).toBeLessThan(4_000)
  })
})

describe('H3: a feed that fills in late (the page says it is still filling in)', () => {
  run('the page says what it shows; wait for text, then read, returns the posts', async () => {
    const { ctx, id, url } = await open('/late-feed')
    const nav = await call(ctx, 'navigate', { tab: id, url })
    expect(nav.ok).toBe(true)
    expect(String(nav.data.text)).toContain('probably still filling in')
    const w = await call(ctx, 'wait', { tab: id, for: 'text', value: 'Post number 1 about agent browsers', timeout: 15_000 })
    expect(w.data.matched).toBe(true)
    const r = await call(ctx, 'read', { tab: id })
    expect(String(r.data.text)).toMatch(/Post number 5 about agent browsers/)
    const links = await call(ctx, 'read', { tab: id, format: 'links' })
    expect(String(links.data.text)).toContain('/r/agentbrowsers/comments/p3/post_3/')
  }, 90_000)
})

describe('H3b: the note only comes for a page that is nothing but a loading message', () => {
  run('a real short page, and a page with content, do not carry it', async () => {
    const a = await open('/plain-short')
    const r1 = await call(a.ctx, 'navigate', { tab: a.id, url: srv.url('/plain-short') })
    expect(String(r1.data.text)).not.toContain('still filling in')
    const b2 = await open('/article-recaptcha')
    const r2 = await call(b2.ctx, 'navigate', { tab: b2.id, url: srv.url('/article-recaptcha') })
    expect(String(r2.data.text)).not.toContain('still filling in')
  })
})

describe('H4: links of a page, for "give me the links"', () => {
  run('links inside the shadow trees of custom elements are listed', async () => {
    const { ctx, id, url } = await open('/shadow-feed')
    expect((await call(ctx, 'navigate', { tab: id, url })).ok).toBe(true)
    const r = await call(ctx, 'read', { tab: id, format: 'links' })
    expect(r.ok).toBe(true)
    const text = String(r.data.text)
    for (let i = 1; i <= 6; i++) expect(text).toContain(`/r/agentbrowsers/comments/s${i}/shadow_post_${i}/`)
  })
  run('one address is listed once (the first text it came with), page jumps and script links are left out', async () => {
    const { ctx, id, url } = await open('/dup-feed')
    expect((await call(ctx, 'navigate', { tab: id, url })).ok).toBe(true)
    const r = await call(ctx, 'read', { tab: id, format: 'links' })
    const text = String(r.data.text)
    for (let i = 1; i <= 3; i++) expect(text.split(`/r/x/comments/d${i}/t${i}/`).length - 1).toBe(1)
    expect(text).toContain('Duplicate post 1')
    expect(text).not.toMatch(/javascript:/)
    expect(text).not.toMatch(/\]\([^)]*#\)/)
  })
})

describe('E2E: "find recent posts on reddit about agent browsers and give me links" (tool chain, real Chromium, no network)', () => {
  const ddg = (rows: Array<[string, string, string]>): string => `<html><body>${rows.map(([title, url, snip], i) => `<div class="result results_links web-result"><h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(url)}&amp;rut=x${i}">${title}</a></h2><a class="result__snippet" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(url)}">${snip}</a></div>`).join('')}</body></html>`
  run('search returns the posts, navigate + read give the page, links come back clean and complete', async () => {
    const { ctx, id } = await open('/reddit-like/search')
    setSearchKeylessProviders(['DuckDuckGo'])
    setSearchFetch(async () => ({
      ok: true,
      status: 200,
      text: async () => ddg([['Reddit - agent browsers', srv.url('/reddit-like/search'), 'Posts about agent browsers']]),
      json: async () => ({}),
    }))
    const found = await call(ctx, 'search', { query: 'reddit agent browsers' })
    expect(found.ok).toBe(true)
    expect(String(found.data.text)).toContain(srv.url('/reddit-like/search'))
    const link = /(http:\/\/127\.0\.0\.1:\d+\/reddit-like\/search)/.exec(String(found.data.text))![1]!
    const nav = await call(ctx, 'navigate', { tab: id, url: link })
    expect(nav.ok).toBe(true)
    expect(nav.data.humanCheck).toBeUndefined()
    expect(String(nav.data.text)).toContain('Which agent browsers actually work in 2026?')
    const rd = await call(ctx, 'read', { tab: id })
    expect(String(rd.data.text)).toContain('Open source agent browser, AGPL, sandboxed')
    const links = await call(ctx, 'read', { tab: id, format: 'links' })
    const text = String(links.data.text)
    for (const code of ['ab1', 'ab2', 'ab3', 'ab4']) expect(text.split(`/comments/${code}/`).length - 1, code).toBe(1)
    expect(text).toMatch(/\[Which agent browsers actually work in 2026\?\]\(http:\/\/127\.0\.0\.1:\d+\/r\/agentbrowsers\/comments\/ab1\//)
  }, 90_000)
})
