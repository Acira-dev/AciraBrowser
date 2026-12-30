'use strict';
// Which of a page's own icons a tab shows: 14 real sites' icon sets (tests/fixtures/tab-icons/icon-sets.json, captured 6 Nov 2026: the engine's
// announced list, the page's <link> tags, and the real type and size of each file) run through the picker and the tab pipeline with stand-in files.
const test = require('node:test'), assert = require('node:assert/strict');
const { needFor, parseSizes, sizeHint, candidatesFrom, plan, readPageLinks, PAGE_LINKS_CODE, MAX_TRIES } = require('../desktop/browser-services/icon-pick.cjs');
const { createTabIcons } = require('../desktop/browser-services/tab-icons.cjs');
const { png, ico, svg, nativeImage, response, missing } = require('./fixtures/tab-icons/pictures.cjs');
const sets = require('./fixtures/tab-icons/icon-sets.json');

const fileFor = (found) => (/svg/.test(found.type) ? [svg(), 'image/svg+xml'] : /icon/.test(found.type) ? [ico(found.w >= 256 ? [16, found.w] : found.w >= 48 ? [16, 32, found.w] : found.w >= 32 ? [16, found.w] : [found.w]), found.type] : [png(found.w, found.h), found.type]);
function sessionFor(set) {
  const calls = [];
  return { calls, fetch: async (url, init) => { calls.push({ url, init }); const found = set.files[url]; if (!found) return missing; const [body, type] = fileFor(found); return response(body, type); } };
}
const tail = (url) => url.split('/').pop();

test('the size an icon needs is the biggest place it is drawn at the sharpest screen: a 24 px tile, at least 2x', () => {
  assert.deepEqual([1, 1.25, 1.5, 2, 2.5, 3].map(needFor), [48, 48, 48, 48, 60, 72]);
  assert.equal(needFor(NaN), 48);
});

test('declared sizes, size hints in names, and the rules for what counts as an icon', () => {
  assert.equal(parseSizes('16x16 32x32'), 32); assert.equal(parseSizes('any'), 0); assert.equal(parseSizes(''), 0); assert.equal(parseSizes('192X192'), 192);
  assert.equal(sizeHint('https://a.example/favicon-16x16.png'), 16); assert.equal(sizeHint('https://a.example/192x192.png'), 192);
  assert.equal(sizeHint('https://a.example/favicon-32-5c61aa63605bca4f740d.png'), 32); assert.equal(sizeHint('https://a.example/favicon.ico'), 0);
  assert.equal(sizeHint('https://a.example/logo-1234567.png'), 0, 'a hash is not a size');
  const found = candidatesFrom({ pageUrl: 'https://a.example/x/', links: [
    { rel: 'icon', href: 'https://a.example/i.png', sizes: '32x32' }, { rel: 'SHORTCUT ICON', href: '/s.ico' }, { rel: 'mask-icon', href: '/m.svg' }, { rel: 'fluid-icon', href: '/f.png' },
    { rel: 'apple-touch-icon-precomposed', href: '/t.png', sizes: '180x180' }, { rel: 'icon', href: 'data:image/png;base64,AAAA' }, { rel: 'icon', href: 'file:///etc/passwd' }, { rel: 'stylesheet', href: '/c.css' },
    { rel: 'icon', href: 'https://a.example/v.svg', type: 'image/svg+xml', sizes: 'any' }, { rel: 'icon', href: 'https://a.example/i.png#again', sizes: '32x32' }, null, { rel: 5 },
  ], announced: ['https://a.example/i.png', 'https://a.example/extra-48x48.png', 'javascript:alert(1)'] });
  assert.deepEqual(found.map((c) => [c.url, c.px, c.touch, c.vector]), [
    ['https://a.example/i.png', 32, false, false], ['https://a.example/s.ico', 0, false, false], ['https://a.example/t.png', 180, true, false],
    ['data:image/png;base64,AAAA', 0, false, false], ['https://a.example/v.svg', 0, false, true], ['https://a.example/extra-48x48.png', 48, false, false]],
  'only the page\'s plain icons and touch icons, web addresses and pictures written into the page (15.1), each once; an .ico\'s declared size is not trusted');
});

test('the order of attempts: big enough first, then unknown sizes, then the SVG, then smaller; a touch icon only when nothing else is declared', () => {
  const c = (url, px, extra = {}) => ({ url, px, touch: false, vector: false, ...extra });
  const order = (list, need = 48) => plan(list, need, 9).map((x) => x.url);
  assert.deepEqual(order([c('a16', 16), c('a32', 32), c('a96', 96), c('a64', 64), c('unknown', 0), c('vec', 0, { vector: true })]), ['a64', 'a96', 'unknown', 'vec', 'a32', 'a16']);
  assert.deepEqual(order([c('a16', 16), c('t180', 180, { touch: true })]), ['a16'], 'a 16 px favicon is kept over a square app icon');
  assert.deepEqual(order([c('t180', 180, { touch: true }), c('t120', 120, { touch: true })]), ['t120', 't180'], 'nothing else declared: the smallest touch icon that is big enough');
  assert.deepEqual(order([c('a32', 32), c('a96', 96)], 72), ['a96', 'a32'], 'a bigger screen asks for a bigger file');
  assert.equal(plan([c('a', 16), c('b', 17), c('c', 18), c('d', 19), c('e', 20)], 48).length, MAX_TRIES, 'at most three files are ever tried');
  assert.deepEqual(plan([], 48), []);
});

test('with only the engine\'s list (the page could not be read), names still say which is bigger', () => {
  const bbc = sets.find((s) => s.site === 'www.bbc.com');
  const found = plan(candidatesFrom({ links: null, announced: bbc.announced, pageUrl: bbc.page }), 48);
  assert.deepEqual(found.map((x) => tail(x.url)), ['favicon.ico', 'favicon-32x32.png', 'favicon-16x16.png'], 'the unmeasured .ico first, then the 32, never the 16 before the 32');
});

const EXPECTED_AT_48 = {
  'www.notion.com': 'favicon.ico', 'www.twitch.tv': 'favicon-32-5c61aa63605bca4f740d.png', 'www.apple.com': 'favicon.ico', 'www.bbc.com': 'favicon.ico',
  'www.mozilla.org': 'favicon-196x196.e143075360ea.png', 'www.amazon.com': 'favicon.ico', 'www.linkedin.com': 'al2o9zrvru7aqj8e1x2rzsrca',
  'stackoverflow.com': 'favicon.ico?v=562fb39d93c8', 'www.netflix.com': 'nficon2023.ico', 'www.reddit.com': '64x64.png', 'en.wikipedia.org': 'wikipedia.ico',
  'github.com': 'favicon.svg', 'accounts.google.com': 'favicon.ico', 'www.youtube.com': 'favicon_48x48.png',
};
test('14 real sites: each gets the sharpest icon its own page declares, within three requests and without cookies', async () => {
  assert.equal(sets.length, 14);
  for (const set of sets) {
    const session = sessionFor(set), icons = createTabIcons({ nativeImage });
    const icon = await icons.resolveIcon(session, { announced: set.announced, links: set.links, pageUrl: set.page, need: 48 });
    assert.ok(icon, set.site);
    assert.equal(tail(icon.url), EXPECTED_AT_48[set.site], set.site);
    assert.ok(icon.vector || Math.max(icon.width, icon.height) >= 48 || set.site === 'www.twitch.tv' || set.site === 'accounts.google.com', `${set.site} is as big as the page offers (${icon.width}px)`);
    assert.ok(Math.max(icon.width, icon.height) <= 128, 'nothing bigger than 128 px is kept');
    assert.ok(session.calls.length >= 1 && session.calls.length <= MAX_TRIES, `${set.site}: ${session.calls.length} requests`);
    assert.ok(session.calls.every((call) => call.init.credentials === 'omit'), 'no cookies');
    const declared = new Set([...set.announced, ...set.links.map((l) => l.href)]);
    assert.ok(session.calls.every((call) => declared.has(call.url)), 'only addresses the page itself declared');
    const touch = new Set(set.links.filter((l) => /apple-touch/.test(l.rel)).map((l) => l.href));
    assert.ok(!session.calls.some((call) => touch.has(call.url)), `${set.site}: a touch icon was not needed`);
    assert.match(icon.data, /^data:image\/(png|x-icon|svg\+xml);base64,/);
  }
});

test('the same sites on a 3x screen ask for bigger files where the page offers them', async () => {
  const pick = async (site) => { const set = sets.find((s) => s.site === site); const icon = await createTabIcons({ nativeImage }).resolveIcon(sessionFor(set), { announced: set.announced, links: set.links, pageUrl: set.page, need: needFor(3) }); return tail(icon.url); };
  assert.equal(await pick('www.reddit.com'), '128x128.png'); assert.equal(await pick('www.youtube.com'), 'favicon_96x96.png'); assert.equal(await pick('github.com'), 'favicon.svg');
});

test('an icon smaller than it said falls through to the next; an icon that is not there is skipped; nothing declared gives null', async () => {
  const links = [{ rel: 'icon', href: 'https://x.example/big.png', sizes: '64x64' }, { rel: 'icon', href: 'https://x.example/gone.png', sizes: '96x96' }, { rel: 'icon', href: 'https://x.example/v.svg', type: 'image/svg+xml' }];
  const set = { files: { 'https://x.example/big.png': { type: 'image/png', w: 16, h: 16 }, 'https://x.example/v.svg': { type: 'image/svg+xml', w: 0, h: 0 } } };
  const session = sessionFor(set);
  const icon = await createTabIcons({ nativeImage }).resolveIcon(session, { links, pageUrl: 'https://x.example/', need: 48 });
  assert.equal(tail(icon.url), 'v.svg'); assert.deepEqual(session.calls.map((c) => tail(c.url)), ['big.png', 'gone.png', 'v.svg']);
  assert.equal(await createTabIcons({ nativeImage }).resolveIcon(session, { links: [], announced: [], pageUrl: 'https://x.example/', need: 48 }), null);
  const onlySmall = await createTabIcons({ nativeImage }).resolveIcon(sessionFor({ files: { 'https://x.example/a.png': { type: 'image/png', w: 16, h: 16 } } }), { announced: ['https://x.example/a.png'], need: 48 });
  assert.equal(onlySmall.width, 16, 'the only icon there is, however small');
});

test('the page\'s tags are read in an isolated world, quickly, and a page that cannot answer costs nothing', async () => {
  const asks = [];
  const contents = (run) => ({ isDestroyed: () => false, executeJavaScriptInIsolatedWorld: (...args) => { asks.push(args); return run(); } });
  const links = [{ rel: 'icon', href: 'https://x.example/i.png', sizes: '', type: '' }];
  assert.deepEqual(await readPageLinks(contents(async () => links)), links);
  assert.equal(typeof asks[0][0], 'number'); assert.equal(asks[0][1][0].code, PAGE_LINKS_CODE); assert.equal(asks[0][2], false, 'not a user gesture');
  assert.equal(await readPageLinks(contents(async () => { throw new Error('gone'); })), null);
  assert.equal(await readPageLinks(contents(() => new Promise(() => {})), { timeoutMs: 30 }), null);
  assert.equal(await readPageLinks(contents(async () => 'nope')), null);
  assert.equal(await readPageLinks({ isDestroyed: () => true }), null); assert.equal(await readPageLinks(null), null);
  assert.match(PAGE_LINKS_CODE, /querySelectorAll\('link\[rel\]'\)/); assert.doesNotMatch(PAGE_LINKS_CODE, /fetch|XMLHttpRequest|new Image|sendBeacon|\.src\s*=/, 'it reads the document and asks the network for nothing');
});

test('a tab shows the engine\'s best at once when its page is slow to answer, then upgrades once the tags arrive', async () => {
  const set = sets.find((s) => s.site === 'www.bbc.com'), session = sessionFor(set), icons = createTabIcons({ nativeImage }), delivered = [];
  const contents = { session };
  let release; const slow = (_c) => new Promise((resolve) => { release = () => resolve(set.links); });
  const done = icons.resolvePageIcon(contents, { announced: set.announced, pageUrl: set.page, need: 48, quickMs: 10, readLinks: slow, deliver: (icon) => delivered.push(icon && tail(icon.url)) });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(delivered, ['favicon.ico'], 'answered from the engine\'s list without waiting');
  release(); await done;
  assert.deepEqual(delivered, ['favicon.ico'], 'the tags agree, so nothing changes');
  const other = [];
  await icons.resolvePageIcon(contents, { announced: ['https://www.bbc.com/favicon-16x16.png'], pageUrl: set.page, need: 48, readLinks: async () => set.links, deliver: (icon) => other.push(icon && tail(icon.url)) });
  assert.deepEqual(other, ['favicon.ico'], 'with the tags read in time, one answer');
  const stale = [];
  await icons.resolvePageIcon(contents, { announced: set.announced, pageUrl: set.page, need: 48, readLinks: async () => set.links, current: () => false, deliver: (icon) => stale.push(icon) });
  assert.deepEqual(stale, [], 'a tab that has moved on is not told');
});

// 15.1: pinned tabs that all showed the same globe. Each of these left a tab without its icon.
const { usable, inlineBytes, MAX_DATA } = require('../desktop/browser-services/icon-pick.cjs');
const one = (href, extra = {}) => ({ links: [{ rel: 'icon', href, ...extra }], pageUrl: 'https://x.example/a', need: 48 });
const answering = (rows) => { const calls = []; return { calls, fetch: async (url, init) => { calls.push({ url, init }); const row = rows(url, init, calls.length); if (row instanceof Error) throw row; return row; } }; };
const refusal = (status) => ({ ok: false, status, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) });

test('an icon written into the page is read from its address and asks nobody', async () => {
  const session = answering(() => new Error('no request was expected')), icons = createTabIcons({ nativeImage });
  const text = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path fill="#f00" d="M0 0h8v8H0z"/></svg>';
  for (const href of ['data:image/svg+xml;base64,' + svg().toString('base64'), 'data:image/svg+xml,' + encodeURIComponent(text), 'data:image/svg+xml;utf8,' + text, 'data:image/svg+xml,' + encodeURIComponent(text) + '#icon']) {
    const icon = await icons.resolveIcon(session, one(href));
    assert.equal(icon?.type, 'image/svg+xml', href.slice(0, 40)); assert.match(icon.bytes.toString(), /<\/svg>$/, 'the whole picture, and nothing after it');
  }
  assert.equal((await icons.resolveIcon(session, one('data:image/png;base64,' + png(64).toString('base64')))).width, 64);
  assert.equal(await icons.resolveIcon(session, one('data:text/html,<svg></svg>')), null, 'pictures only');
  assert.equal(inlineBytes('data:image/png;base64,' + 'A'.repeat(MAX_DATA)), null, 'too long to read');
  assert.deepEqual(usable(['https://a.example/i.png', 'data:image/png;base64,AAAA', 'data:text/html,x', 'file:///etc/passwd', 'javascript:alert(1)', 5]), ['https://a.example/i.png', 'data:image/png;base64,AAAA']);
  assert.deepEqual(session.calls, []);
});

test('the bytes say what a file is: a wrong label no longer costs a site its icon, and a web page is still not a picture', async () => {
  const icons = () => createTabIcons({ nativeImage });
  assert.equal((await icons().resolveIcon(answering(() => response(png(64), 'image/jpg')), one('https://x.example/i.png'))).width, 64);
  assert.equal((await icons().resolveIcon(answering(() => response(ico([16, 48]), 'image/ico')), one('https://x.example/favicon.ico'))).width, 48);
  assert.equal(await icons().resolveIcon(answering(() => response(Buffer.from('<!doctype html><title>Sign in</title>'), 'image/png')), one('https://x.example/i.png')), null);
});

test('an uncompressed .ico of 370 KB with every size is read; a file over 1 MB is not, whatever it says', async () => {
  const all = ico([16, 24, 32, 48, 64, 128, 256]); assert.ok(all.length > 340 * 1024, 'the usual size of such a file: ' + all.length);
  assert.equal((await createTabIcons({ nativeImage }).resolveIcon(answering(() => response(all, 'image/x-icon')), one('https://x.example/favicon.ico'))).width, 48);
  const { MAX_BYTES } = require('../desktop/browser-services/tab-icons.cjs');
  assert.equal(await createTabIcons({ nativeImage }).resolveIcon(answering(() => response(Buffer.concat([png(64), Buffer.alloc(MAX_BYTES)]), 'image/png')), one('https://x.example/i.png')), null);
});

test('an icon refused without cookies is asked for once more with the page\'s own, on the same origin only and with no redirect', async () => {
  const signedIn = (_url, init) => (init.credentials === 'include' ? response(png(64), 'image/png') : refusal(403));
  const own = answering(signedIn);
  assert.equal((await createTabIcons({ nativeImage }).resolveIcon(own, one('https://x.example/i.png'))).width, 64);
  assert.deepEqual(own.calls.map((call) => [call.init.credentials, call.init.redirect]), [['omit', 'follow'], ['include', 'error']]);
  const signInPage = answering((_url, init) => (init.credentials === 'include' ? response(png(64), 'image/png') : response(Buffer.from('<!doctype html>Sign in'), 'text/html')));
  assert.equal((await createTabIcons({ nativeImage }).resolveIcon(signInPage, one('https://x.example/i.png'))).width, 64, 'a sign-in page in place of the picture counts as refused');
  for (const other of ['https://cdn.example/i.png', 'https://www.x.example/i.png', 'http://x.example/i.png']) {
    const session = answering(signedIn);
    assert.equal(await createTabIcons({ nativeImage }).resolveIcon(session, one(other)), null, other);
    assert.deepEqual(session.calls.map((call) => call.init.credentials), ['omit'], other + ' is another origin: never with cookies');
  }
  for (const status of [404, 500]) { const session = answering(() => refusal(status)); await createTabIcons({ nativeImage }).resolveIcon(session, one('https://x.example/i.png')); assert.equal(session.calls.length, 1, status + ' is not about cookies'); }
});

test('an icon that failed is asked for again after a moment, not at the next start of the app', async () => {
  let time = 1000, down = true;
  const session = { ...answering(() => (down ? refusal(500) : response(png(64), 'image/png'))), storagePath: '/a-profile' }, icons = createTabIcons({ nativeImage, now: () => time });
  const look = () => icons.resolveIcon(session, one('https://x.example/i.png'));
  assert.equal(await look(), null); assert.equal(await look(), null);
  assert.equal(session.calls.length, 1, 'the same document asking twice is one request');
  down = false; time += 11000;
  assert.equal((await look()).width, 64); await look();
  assert.equal(session.calls.length, 2, 'and a found one is kept');
});

test('a page that was read and declares nothing is asked for the usual /favicon.ico only when we were the ones who looked', async () => {
  const session = answering(() => response(ico([16, 48]), 'image/x-icon')), icons = createTabIcons({ nativeImage }), base = { links: [], pageUrl: 'https://x.example/deep/page', need: 48 };
  assert.equal(await icons.resolveIcon(session, base), null); assert.equal(session.calls.length, 0);
  assert.equal(await icons.resolveIcon(session, { ...base, links: null, usual: true }), null, 'a page that could not be read'); assert.equal(session.calls.length, 0);
  assert.equal((await icons.resolveIcon(session, { ...base, usual: true })).url, 'https://x.example/favicon.ico');
});
