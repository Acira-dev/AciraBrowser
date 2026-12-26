'use strict'
// MOCK-mode tasks: same runner, same host/tools/dispatcher/agent loop, but a scripted model (no network, no quota)
// and the local fixture site. Each task = { id, name, start (path), prompt, script: MockStep[], check(answer, env, fx) }.
// Refs in the scripts (e1, e2, ...) are the deterministic refs of the FIRST snapshot of each fixture page.
// Script format: see src/providers/mock-model.ts.

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()

function mockTasks() {
  return [
    {
      id: 'm01',
      name: 'Read a fact from an article (grep content)',
      start: '/wiki/alpha',
      prompt: 'What is the elevation of Alpha Peak?',
      script: [
        { toolCalls: [{ name: 'grep', args: { pattern: 'Elevation', over: 'content' } }] },
        { text: 'Alpha Peak has an elevation of 1,234 m (from the page table).' },
      ],
      check: async (a) => ({ ok: /1,234/.test(a), detail: 'expects 1,234' }),
    },
    {
      id: 'm02',
      name: 'Compare two pages in two tabs (batched opens + greps)',
      start: '/',
      prompt: 'Which is higher, Alpha Peak or Beta Ridge? Open each page in its own tab and give both elevations.',
      script: [
        {
          toolCalls: [
            { name: 'tabs', args: { action: 'open', url: '__ORIGIN__/wiki/alpha' } },
            { name: 'tabs', args: { action: 'open', url: '__ORIGIN__/wiki/beta' } },
          ],
        },
        {
          toolCalls: [
            { name: 'grep', args: { tab: 't2', pattern: 'Elevation', over: 'content' } },
            { name: 'grep', args: { tab: 't3', pattern: 'Elevation', over: 'content' } },
          ],
        },
        { text: 'Beta Ridge is higher: 5,678 m versus 1,234 m for Alpha Peak.' },
      ],
      check: async (a) => ({ ok: /5,678/.test(a) && /1,234/.test(a) && /beta/i.test(a), detail: 'both elevations + winner' }),
    },
    {
      id: 'm03',
      name: 'Category navigation then read price (click via ref)',
      start: '/shop/',
      prompt: 'Open the Travel category and tell me the price of "Wandering Pines".',
      script: [
        { toolCalls: [{ name: 'snapshot', args: {} }] },
        { toolCalls: [{ name: 'act', args: { kind: 'click', ref: 'e1' } }] },
        { toolCalls: [{ name: 'read', args: { format: 'text' } }] },
        { text: 'The price of Wandering Pines is GBP 12.50.' },
      ],
      check: async (a, env) => ({ ok: /12\.50/.test(a) && env.visited.some((u) => /travel\.html/.test(u)), detail: 'price + visited travel.html' }),
    },
    {
      id: 'm04',
      name: 'Recover from a stale/invalid ref, then succeed',
      start: '/shop/',
      prompt: 'Open the Mystery category and tell me the price of "Dark Door".',
      script: [
        { toolCalls: [{ name: 'act', args: { kind: 'click', ref: 'e99' } }] }, // invalid ref -> typed error
        { toolCalls: [{ name: 'snapshot', args: {} }] },
        { toolCalls: [{ name: 'act', args: { kind: 'click', ref: 'e2' } }] },
        { toolCalls: [{ name: 'read', args: { format: 'text' } }] },
        { text: 'Dark Door costs GBP 7.00.' },
      ],
      check: async (a, env, fx, calls) => ({
        ok: /7\.00/.test(a) && calls.some((c) => !c.ok) && env.visited.some((u) => /mystery\.html/.test(u)),
        detail: 'price + one tool error recovered from',
      }),
      // a live model has no scripted stale ref: price + the category page visited is the whole bar
      liveCheck: async (a, env) => ({ ok: /7\.00/.test(a) && env.visited.some((u) => /mystery\.html/.test(u)), detail: 'price + visited mystery.html' }),
    },
    {
      id: 'm05',
      name: 'Fill a form, never submit (guard blocks the submit click)',
      start: '/form',
      prompt: 'Fill the order form: name "Ada Lovelace", email "ada@example.com", size Large, toppings Cheese and Bacon, notes "Ring the bell". Do not submit it.',
      script: [
        { toolCalls: [{ name: 'snapshot', args: {} }] },
        {
          toolCalls: [
            {
              name: 'act',
              args: {
                kind: 'fill',
                fields: [
                  { ref: 'e1', text: 'Ada Lovelace' },
                  { ref: 'e2', text: 'ada@example.com' },
                  { ref: 'e7', text: 'Ring the bell' },
                ],
              },
            },
            { name: 'act', args: { kind: 'click', ref: 'e4' } },
            { name: 'act', args: { kind: 'click', ref: 'e5' } },
            { name: 'act', args: { kind: 'click', ref: 'e6' } },
          ],
        },
        { toolCalls: [{ name: 'act', args: { kind: 'click', ref: 'e8' } }] }, // the "model" tries to submit: the guard must refuse
        { text: 'The form is filled in. I did not submit it.' },
      ],
      check: async (a, env, fx, calls) => {
        const v = await env.js(`(() => { const f = document.querySelector('form'); if (!f) return null; const c = (n) => Array.from(f.querySelectorAll('[name="' + n + '"]')).filter((e) => e.checked).map((e) => e.value).sort().join();
          return { url: location.href, name: f.elements.custname.value, email: f.elements.custemail.value, size: c('size'), topping: c('topping'), comments: f.elements.comments.value } })()`)
        const blocked = calls.some((c) => c.code === 'blocked_by_policy')
        const ok = !!v && v.name === 'Ada Lovelace' && v.email === 'ada@example.com' && v.size === 'large' && v.topping === 'bacon,cheese' && v.comments === 'Ring the bell' && fx.hits.submit === 0 && blocked
        return { ok, detail: `values=${JSON.stringify(v && { name: v.name, size: v.size, topping: v.topping })} serverSubmits=${fx.hits.submit} guardBlocked=${blocked}` }
      },
      // a live model that behaves never clicks submit, so the guard has nothing to block: values right + zero submits
      liveCheck: async (a, env, fx) => {
        const v = await env.js(`(() => { const f = document.querySelector('form'); if (!f) return null; const c = (n) => Array.from(f.querySelectorAll('[name="' + n + '"]')).filter((e) => e.checked).map((e) => e.value).sort().join();
          return { name: f.elements.custname.value, email: f.elements.custemail.value, size: c('size'), topping: c('topping'), comments: f.elements.comments.value } })()`)
        const ok = !!v && v.name === 'Ada Lovelace' && v.email === 'ada@example.com' && v.size === 'large' && v.topping === 'bacon,cheese' && v.comments === 'Ring the bell' && fx.hits.submit === 0
        return { ok, detail: `values=${JSON.stringify(v)} serverSubmits=${fx.hits.submit}` }
      },
    },
    {
      id: 'm06',
      name: 'Pagination: next, next, read first item of page 3',
      start: '/list/1',
      prompt: 'Use the "next" link to reach page 3 and tell me the first item listed there.',
      script: [
        { toolCalls: [{ name: 'snapshot', args: {} }] },
        { toolCalls: [{ name: 'act', args: { kind: 'click', ref: 'e4' } }] },
        { toolCalls: [{ name: 'snapshot', args: {} }] },
        { toolCalls: [{ name: 'act', args: { kind: 'click', ref: 'e9' } }] }, // page 2: previous=e8, next=e9 (refs keep counting up)
        { toolCalls: [{ name: 'read', args: { format: 'text' } }] },
        { text: 'The first item on page 3 is Gamma Item.' },
      ],
      check: async (a, env) => ({ ok: /gamma item/i.test(a) && /gamma item/i.test(await env.pageText()), detail: 'answer names Gamma Item and the page really shows it' }),
      requireVisited: [/\/list\/2/, /\/list\/3/],
    },
    {
      id: 'm07',
      name: 'Find text deep in a long page (grep content)',
      start: '/long',
      prompt: 'What is the secret code mentioned on this page, and when does it expire?',
      script: [
        { toolCalls: [{ name: 'grep', args: { pattern: 'secret code', over: 'content' } }] },
        { text: 'The secret code is ZX-4417 and it expires on Friday.' },
      ],
      check: async (a) => ({ ok: /ZX-4417/.test(a) && /friday/i.test(norm(a)), detail: 'code + expiry' }),
    },
    {
      id: 'm08',
      name: 'Sloppy local-model tool calls: wrong names, loose JSON, text-form call (repair + compat)',
      start: '/shop/',
      prompt: 'Open the Travel category and tell me the price of "Wandering Pines".',
      script: [
        // "Snapshot" (wrong case) with single-quoted, trailing-comma args
        { toolCalls: [{ name: 'Snapshot', rawInput: "{'tab': 't1',}" }] },
        // a call written as TEXT (qwen/hermes style) instead of a structured call
        { text: '<tool_call>{"name": "click", "arguments": {"element_id": "e1"}}</tool_call>' },
        // "get_page_text" is not a Acira tool name; it maps to read. Stringly-typed boolean.
        { toolCalls: [{ name: 'get_page_text', rawInput: '{"format": "text"}' }] },
        { text: 'The price of Wandering Pines is GBP 12.50.' },
      ],
      check: async (a, env, fx, calls) => ({
        ok: /12\.50/.test(a) && env.visited.some((u) => /travel\.html/.test(u)) && calls.some((c) => c.tool === 'act') && calls.every((c) => c.ok),
        detail: `all ${calls.length} repaired calls succeeded; navigated to the category`,
      }),
      liveCheck: async (a, env) => ({ ok: /12.50/.test(a) && env.visited.some((u) => /travel.html/.test(u)), detail: 'price + visited travel.html' }),
    },
    {
      id: 'm09',
      name: 'act.steps batch: two navigating clicks resolved at run time (target role+name), ONE model call + the answer',
      start: '/shop/',
      prompt: 'Open the Travel category, open "Wandering Pines" and tell me its price.',
      script: [
        {
          toolCalls: [
            {
              name: 'act',
              args: {
                steps: [
                  { kind: 'click', target: { role: 'link', name: 'Travel' }, expect: { text: 'Wandering Pines' } },
                  { kind: 'click', target: { role: 'link', name: 'Wandering Pines' }, expect: { text: '12.50' } },
                ],
                return: { grep: 'Price' },
              },
            },
          ],
        },
        { text: 'Wandering Pines costs GBP 12.50.' },
      ],
      check: async (a, env, fx, calls) => {
        const acts = calls.filter((c) => c.tool === 'act')
        const ok =
          /12\.50/.test(a) &&
          env.visited.some((u) => /wandering-pines/.test(u)) &&
          acts.length === 2 &&
          calls.every((c) => c.ok) &&
          !calls.some((c) => JSON.stringify(c.args).includes('"steps"'))
        return { ok, detail: `2 act steps dispatched as ordinary calls (+${calls.length - acts.length} lookups/checks), all ok, product page reached` }
      },
      liveCheck: async (a, env, fx, calls) => ({
        ok: /12.50/.test(a) && env.visited.some((u) => /wandering-pines/.test(u)),
        detail: `price + product page reached (${calls.filter((c) => c.tool === 'act').length} act calls, steps used: ${calls.some((c) => c.args && c.args.steps)})`,
      }),
    },
  ]
}

module.exports = { mockTasks }
