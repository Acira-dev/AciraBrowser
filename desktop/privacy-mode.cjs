'use strict';
// Privacy mode (15.1): personal details in web pages are blurred, so nobody reads them over a shoulder, in a screen share or in a recording. This is the main side: whether it is on for a
// page, what the page is told, and "Always show this". The finding is browser-services/privacy-find.cjs, the hiding privacy-page.cjs, the stub in every frame privacy-preload.cjs.
//   on for a page   the profile's own switch (`privacyMode` in its settings; a private window keeps it in memory), or a page of Acira that shares a screen, window or tab right now while
//                   "Turn on while I share my screen" is on. Never on the sites listed as left out. A page that gets no script of Acira's in its own world (AI Studio, page-changes.cjs)
//                   is blurred too: the highlights live in the isolated world, only the shield stays out.
//   off             the frames ask at their start (through frame-boot.cjs) and get null: no script, no style, no listener
// Which details, the person's own words and the sites left out are one setting for all profiles (`privacyOptions`); it is on no sync or transfer list. What is always shown is kept with
// the profile as salted hashes: neither this file nor the disk ever holds the value.
const crypto = require('node:crypto');
const {createFinder} = require('./browser-services/privacy-find.cjs');
const {pageScript} = require('./browser-services/privacy-page.cjs');
const {hostKey, applicableKeys} = require('./browser-services/zap.cjs');

const ASK = 'acira:privacy', TELL = 'acira:privacy-set', EVENT = 'acira:privacy-event', POLICY = 'privacy:always-shown';
const KINDS = Object.freeze(['email', 'ip', 'phone', 'card', 'code']);
const LIMITS = Object.freeze({words: 100, wordLength: 120, sites: 200, safe: 500});
const HASH = /^[0-9a-f]{64}$/;

// Every page of every window: webContents -> {owner, tabId, profileKey(), told: Map(frame token -> signature), hit}. One list for the app, so a change in one window reaches the others.
const registry = {pages: new Map(), installed: false, database: null, sharing: new Map(), dismissed: false};
const privateOn = new Set(), privateSafe = new Map(), owners = new Set();
let script = '';
const scriptText = () => (script ||= pageScript(createFinder));

/** The saved options with every gap filled: all five kinds, no words, no sites, on while sharing. */
function optionsOf(settings) {
  const saved = settings?.privacyOptions || {}, kinds = {};
  for (const kind of KINDS) kinds[kind] = saved.kinds?.[kind] !== false;
  const texts = list => (Array.isArray(list) ? list.filter(item => typeof item === 'string' && item) : []);
  return {kinds, words: texts(saved.words), sites: texts(saved.sites), whileSharing: saved.whileSharing !== false};
}
// A listed site stands for its own pages and those of its subdomains (src/runtime/privacyMode.ts says the same to the interface).
const siteOf = site => site.toLowerCase().replace(/^www\./, '');
const leftOut = (sites, url) => { const host = hostKey(url), keys = host ? applicableKeys(host) : []; return sites.some(site => keys.includes(siteOf(site))); };

// What is always shown, read from the profile's database once (the interface's state asks for the count at every change).
const kept = new Map();
function safeOf(profileKey) { if (profileKey.startsWith('private-')) return readSafe(profileKey); if (!kept.has(profileKey)) kept.set(profileKey, readSafe(profileKey)); return kept.get(profileKey); }
function readSafe(profileKey) {
  if (profileKey.startsWith('private-')) { if (!privateSafe.has(profileKey)) privateSafe.set(profileKey, {salt: crypto.randomBytes(16).toString('hex'), hashes: []}); return privateSafe.get(profileKey); }
  try { const saved = registry.database.policies(profileKey).find(row => row.site === POLICY); if (saved && typeof saved.salt === 'string' && Array.isArray(saved.hashes)) return {salt: saved.salt, hashes: saved.hashes.filter(hash => HASH.test(hash))}; } catch { /* nothing is always shown then */ }
  return {salt: '', hashes: []};
}
function keepSafe(profileKey, value) {
  kept.delete(profileKey);
  if (profileKey.startsWith('private-')) privateSafe.set(profileKey, value);
  else if (value.hashes.length) registry.database.setPolicy(profileKey, POLICY, value); else registry.database.deletePolicy(profileKey, POLICY);
}
// The salt is made with the first page that needs it and kept from the first value on: until then a new one for each start of Acira is as good.
const salts = new Map();
function saltOf(profileKey) { const saved = safeOf(profileKey).salt; if (saved) return saved; if (!salts.has(profileKey)) salts.set(profileKey, crypto.randomBytes(16).toString('hex')); return salts.get(profileKey); }

/** What one frame is told: null = nothing, the mode is off here. */
function settingsFor(wc, info, frame) {
  if (!info || !frame || !info.owner.onFor(info)) return null;
  const options = info.owner.options(), top = frame.top || frame;
  if (leftOut(options.sites, top.url || wc.getURL())) return null;
  const changes = info.owner.pageChanges(wc, frame);   // a page that gets no script of Acira's in its own world (AI Studio checks its browser) is blurred from the isolated world alone, without the shield
  const profileKey = info.profileKey();
  return {kinds: options.kinds, words: options.words, safe: safeOf(profileKey).hashes, salt: saltOf(profileKey), helpers: changes.helpers, motion: info.owner.motion()};
}
const tokenOf = frame => frame.processId + ':' + frame.routingId;
const ANSWERS = /^(?:https?:|about:srcdoc$)/;   // the frames privacy-preload.cjs listens in; an empty one never says anything

function tell(wc, info) {
  let frames = [];
  try { frames = wc.isDestroyed() ? [] : wc.mainFrame.framesInSubtree; } catch { return; }
  const round = ++rounds, asked = new Set();
  for (const frame of frames) {
    try {
      if (frame.isDestroyed?.() || frame.detached) continue;
      const settings = settingsFor(wc, info, frame), token = tokenOf(frame), sign = settings ? JSON.stringify(settings) : '';
      if ((info.told.get(token) || '') === sign) continue;
      frame.send(TELL, settings ? {script: scriptText(), settings, round} : {});
      if (settings && ANSWERS.test(frame.url)) asked.add(token);
      if (sign) info.told.set(token, sign); else info.told.delete(token);   // only once it is sent: a frame that could not be told is told the next time
    } catch { /* a frame that is going away */ }
  }
  if (asked.size) info.owner.outdated(wc, answers(wc, info, round, asked));
}
function tellAll() { for (const [wc, info] of registry.pages) tell(wc, info); }

/** A page that was told something new still has its last picture from before, and a tab behind the front one is shown with that picture first (page-frames.cjs). `heard`: every frame has hidden
 * its details; `drawn`: and has drawn since. The window keeps the old picture off the screen until then. */
let rounds = 0;
function answers(wc, info, round, asked) {
  const wait = {round, heard: new Set(asked), drawn: new Set(asked), done: {}};
  info.wait = wait;
  const promise = type => new Promise(resolve => { wait.done[type] = resolve; });
  return {heard: promise('heard'), drawn: promise('drawn'), settle: async () => { await onePixel(wc); await onePixel(wc); }, redraw: () => redrawHidden(wc, () => { forgetGone(wc, info); return info.wait !== wait || !wait.drawn.size; })};
}
function answered(info, type, round, token) {
  const wait = info.wait;
  if (wait && wait.round === round && wait[type].delete(token) && !wait[type].size) wait.done[type]();
}
/** For the picture of a full page (page-capture.cjs, one call before the first picture and one after the last): a page with very many details hides what is far from the view by whole lines. Before
 * the picture every detail gets its own blur. A frame that does not say within three seconds that it has done so may show anything: then this throws, and page-capture.cjs takes no full picture.
 * That it has drawn since is waited for only a moment: another site's frame does not draw at all while it is out of the view, and whatever it draws later has its details hidden. */
const FULL_HEARD_MS = 3000, FULL_DRAWN_MS = 600;   // together under the five seconds page-capture.cjs gives
async function fullPage(wc, full) {
  const info = registry.pages.get(wc);
  if (!info || wc.isDestroyed() || !info.told.size) return;
  const round = ++rounds, asked = new Set();
  for (const frame of wc.mainFrame.framesInSubtree) try { if (info.told.has(tokenOf(frame)) && ANSWERS.test(frame.url)) { frame.send(TELL, {full, round}); asked.add(tokenOf(frame)); } } catch { /* a frame that is going away */ }
  if (!full || !asked.size) return;
  const {heard, drawn} = answers(wc, info, round, asked);
  const within = (promise, ms) => { let timer; return Promise.race([promise.then(() => true), new Promise(resolve => { timer = setTimeout(resolve, ms, false); })]).finally(() => clearTimeout(timer)); };
  forgetGone(wc, info);
  if (!await within(heard, FULL_HEARD_MS)) { forgetGone(wc, info); if (!await within(heard, 0)) throw new Error('Privacy mode: part of the page did not answer'); }
  await within(drawn, FULL_DRAWN_MS);
}
const beforeFull = wc => fullPage(wc, true), afterFull = wc => fullPage(wc, false);
/** Frames that went away meanwhile are not waited for. */
function forgetGone(wc, info) {
  const wait = info.wait; if (!wait) return;
  let here; try { here = new Set(wc.mainFrame.framesInSubtree.map(tokenOf)); } catch { return; }
  for (const type of ['heard', 'drawn']) for (const token of [...wait[type]]) if (!here.has(token)) answered(info, type, wait.round, token);
}
/** Lets a hidden page draw without it being told it is seen: a one-pixel picture with `stayHidden`, again until it has drawn. One page after the other. */
async function onePixel(wc) {
  let timer; try { await Promise.race([wc.capturePage({x: 0, y: 0, width: 1, height: 1}, {stayHidden: true, stayAwake: false}), new Promise(resolve => { timer = setTimeout(resolve, 300); })]); } catch { /* tried again */ } finally { clearTimeout(timer); }
  await new Promise(resolve => setTimeout(resolve, 20));
}
let turn = Promise.resolve();
function redrawHidden(wc, over) {
  const run = async () => { for (let n = 0; n < 24 && !over() && !wc.isDestroyed(); n++) await onePixel(wc); };
  return (turn = turn.then(run, run));
}

/** A page was allowed to ask for a screen and the picker comes next. The mode is on from here, not from the first picture on: with the picker of macOS Acira hears of a share only once it runs.
 * It goes off again when nothing was chosen. */
function asking(wc, indicator) {
  const info = registry.pages.get(wc);
  if (!info || !indicator || registry.sharing.has(wc)) return;
  info.owner.sharing(wc, 'asking');
  indicator.whenSettled(() => { if (registry.sharing.get(wc) === 'asking') info.owner.sharing(wc, null); });
}

/** Registers the two channels once for the whole app (frame-boot.cjs needs exactly one handler for the early answer). */
function install(ipcMain, database) {
  if (registry.installed) return;
  registry.installed = true; registry.database = database;
  ipcMain.on(ASK, event => {
    let answer = null;
    try {
      const info = registry.pages.get(event.sender), frame = event.senderFrame, settings = settingsFor(event.sender, info, frame);
      if (info && frame) { const token = tokenOf(frame); if (settings) info.told.set(token, JSON.stringify(settings)); else info.told.delete(token); }
      if (settings) answer = {script: scriptText(), settings};
    } catch { answer = null; }
    event.returnValue = answer;
  });
  ipcMain.on(EVENT, (event, message) => {
    const info = registry.pages.get(event.sender);
    if (!info || !message || typeof message !== 'object') return;
    if (message.type === 'heard' || message.type === 'drawn') { if (event.senderFrame) answered(info, message.type, message.round, tokenOf(event.senderFrame)); return; }
    if (message.type === 'menu') info.hit = KINDS.includes(message.kind) || message.kind === 'word' ? {frame: event.senderFrame, kind: message.kind, at: Date.now()} : null;
    if (message.type === 'safe' && info.asked && info.asked === event.senderFrame && HASH.test(message.hash)) {   // only the answer to the person's own choice in the menu is taken
      info.asked = null;
      const key = info.profileKey(), now = safeOf(key);
      if (now.hashes.includes(message.hash) || now.hashes.length >= LIMITS.safe) return;
      keepSafe(key, {salt: now.salt || saltOf(key), hashes: [...now.hashes, message.hash]});
      // The page that asked knows already and is showing it: it is not started afresh.
      try { const settings = settingsFor(event.sender, info, event.senderFrame); if (settings) info.told.set(tokenOf(event.senderFrame), JSON.stringify(settings)); } catch { /* gone */ }
      tellAll(); for (const owner of owners) owner.changed();
    }
  });
}

// The page's right-click menu: "Privacy mode" with a check, under it "On this site" while it is on, and on a blur "Always show this" (the hook of browser-services/context-commands.cjs).
try {
  require('./browser-services/context-commands.cjs').registerPageMenu({id: 'privacy', slot: 'page', rows: ctx => {
    const info = registry.pages.get(ctx.wc);
    if (!info || ctx.owner?.preview || !hostKey(ctx.pageURL)) return [];
    const on = info.owner.onFor(info), rows = [], hit = info.hit && Date.now() - info.hit.at < 1500 ? info.hit : null;
    if (on && hit) rows.push(ctx.item('privacy-show', ctx.tr('privacyMode.alwaysShow'), () => { try { info.asked = hit.frame; hit.frame.send(TELL, {safe: true}); } catch { /* the page went away */ } }));
    rows.push(ctx.item('privacy', ctx.tr('privacyMode.name'), () => info.owner.toggle(info), true, {type: 'checkbox', checked: on, shortcut: ctx.keyFor('privacy-mode')}));
    if (on) rows.push(ctx.item('privacy-site', ctx.tr('privacyMode.thisSite'), () => info.owner.toggleSite(ctx.wc.getURL()), true, {type: 'checkbox', checked: !leftOut(info.owner.options().sites, ctx.wc.getURL())}));
    return rows;
  }});
} catch { /* the menu simply has no such rows */ }

/** One window's part. deps: getState(), dispatch(action), profileKeyOf(tab), pageChanges(wc, frame), motionScale(), changed(): this window's interface has to be told,
 *  notice(): the mode came on by itself because a page of this window shares a screen. */
function createPrivacyMode(deps) {
  const {getState, dispatch, profileKeyOf, privateWindow = () => false, pageChanges, motionScale, changed = () => {}, outdated = () => {}, forgetPictures = () => {}, notice = () => {}} = deps;
  const options = () => optionsOf(getState().settings);
  const savedOn = key => (key.startsWith('private-') ? privateOn.has(key) : getState().browserProfiles.find(profile => profile.id === key)?.settings?.privacyMode === true);
  const sharingOn = () => registry.sharing.size > 0 && !registry.dismissed && options().whileSharing;
  const onKey = key => savedOn(key) || sharingOn();
  const onFor = info => onKey(info.profileKey());
  // The profile the window is on; the open tab's own while that is a private one (a Tor tab in an ordinary window).
  const currentKey = () => { const state = getState(), tab = state.tabs.find(item => item.id === state.activeTabId), id = state.activeBrowserProfileId || ''; return tab?.privacy ? profileKeyOf(tab) : privateWindow() && id ? 'private-' + id : id; };
  const motion = () => { const scale = motionScale(); return scale > 0 ? {open: Math.round(112 * scale), close: Math.round(94 * scale), reduced: false} : {open: 0, close: 0, reduced: true}; };

  function setKey(key, on) {
    if (!on && registry.sharing.size) registry.dismissed = true;    // switched off during a share: it stays off until that share is over
    if (key.startsWith('private-')) { if (on) privateOn.add(key); else privateOn.delete(key); }
    else if (savedOn(key) !== on) dispatch({type: 'browser.profile.settings', id: key, patch: {privacyMode: on ? true : null}});
    refresh();
  }
  const toggle = info => { const key = info ? info.profileKey() : currentKey(); if (key) setKey(key, !onKey(key)); };
  function toggleSite(url) {
    const host = hostKey(url), {sites} = options();
    if (!host) return;
    const own = applicableKeys(host), next = leftOut(sites, url) ? sites.filter(site => !own.includes(siteOf(site))) : [...sites, host].slice(-LIMITS.sites);
    dispatch({type: 'settings.update', patch: {privacyOptions: {...getState().settings.privacyOptions, sites: next}}});
    refresh();
  }
  function clearSafe() { const key = currentKey(); if (!key) return; keepSafe(key, {salt: '', hashes: []}); refresh(); }
  function refresh() { tellAll(); for (const owner of owners) { owner.dropPictures(); owner.changed(); } }
  // The small pictures Acira keeps of tabs (hover card, tab viewer, All open tabs) show what could be read when they were taken: they all go once anything more is hidden.
  let hiddenNow = '';
  function dropPictures() {
    const keys = [...new Set([currentKey(), ...getState().tabs.map(profileKeyOf)])].filter(key => key && onKey(key)).sort();
    const next = keys.length ? JSON.stringify([keys, options(), keys.map(key => safeOf(key).hashes.length)]) : '';
    if (next && next !== hiddenNow) forgetPictures();
    hiddenNow = next;
  }
  // Called at every state change of this window: the pages are only told when a saved switch or option is another one than before (another window or a restored file can change them too).
  let seen = null;
  function stateChanged() {
    const {browserProfiles, settings: {privacyOptions, reducedMotion, animationSpeed}} = getState(), before = seen;
    seen = [browserProfiles, privacyOptions, reducedMotion, animationSpeed];
    if (before && seen.some((item, index) => item !== before[index])) { tellAll(); dropPictures(); }
  }
  /** The interface's own three actions: Settings and command search (privacy.mode), the site panel (privacy.site), Clear (privacy.clear). */
  function act(action) {
    if (action.type === 'privacy.mode') toggle();
    else if (action.type === 'privacy.clear') clearSafe();
    else { const state = getState(), tab = state.tabs.find(item => item.id === state.activeTabId); if (tab) toggleSite(tab.url); }
  }

  function attach(wc, tab) {
    registry.pages.set(wc, {owner: api, tabId: tab.id, profileKey: () => profileKeyOf(tab), told: new Map(), hit: null, asked: null});
    wc.on('did-start-navigation', details => { if (details.isMainFrame && !details.isSameDocument) { const info = registry.pages.get(wc); if (info) { info.hit = info.asked = null; } } });
    // A page that comes back from memory was told what was true when it was left.
    // And a frame that changed its page in the very moment the mode was switched asked too early and was not in the list yet.
    // One that had not answered yet (answers above) is asked again: its new page knows nothing of the question.
    wc.on('did-frame-navigate', () => { const info = registry.pages.get(wc); if (info) setImmediate(() => { if (wc.isDestroyed()) return; if (info.wait?.drawn.size) info.told.clear(); tell(wc, info); }); });
    wc.once('destroyed', () => { registry.pages.delete(wc); sharing(wc, null); });
  }
  /** A page began (true) or stopped (false) sharing a screen, window or tab. 'asking': it may, the person is being asked which one; null ends that. */
  function sharing(wc, active) {
    const had = registry.sharing.size, before = registry.sharing.get(wc), first = ![...registry.sharing.values()].includes(true);
    if (active === false && before === 'asking') return;
    if (active) registry.sharing.set(wc, active); else registry.sharing.delete(wc);
    if (!registry.sharing.size) registry.dismissed = false;
    if (Boolean(had) !== Boolean(registry.sharing.size)) refresh();
    if (active === true && first && sharingOn() && !savedOn(currentKey())) notice();   // it came on by itself: one short line says why, in the window that shares
  }
  /** What the interface is sent: `settings.privacyMode` is true while it is on for the window's profile, whoever switched it on, and page names in it carry no personal details then. */
  function view(snapshot) {
    const key = currentKey(), on = Boolean(key) && onKey(key), hidden = key ? safeOf(key).hashes.length : 0;
    if (!on && !hidden) return snapshot;
    const next = {...snapshot, settings: {...snapshot.settings, privacyMode: on, privacyState: {sharing: on && !savedOn(key), kept: hidden}}};
    if (on) for (const name of ['tabs', 'otherWorkspaceTabs', 'closedTabs', 'closedPrivateTabs', 'browsingHistory']) if (next[name]?.length) next[name] = maskList(next[name]);
    return next;
  }
  // One answer per list: the interface tells by a list's identity whether the history changed (main.cjs broadcast).
  let lists = new WeakMap(), listsFor = '';
  const names = new Map();   // the name as shown + its address -> the real one, for `real`
  function maskList(list) {
    masking();
    if (listsFor !== maskKey) { lists = new WeakMap(); listsFor = maskKey; }
    let out = lists.get(list);
    if (!out) {
      out = list;
      list.forEach((item, index) => {
        const title = maskText(item.title), customTitle = maskText(item.customTitle);
        if (title === item.title && customTitle === item.customTitle) return;
        if (out === list) out = list.slice();
        out[index] = {...item, title, ...(customTitle === undefined ? {} : {customTitle})};
        for (const [shown, name] of [[title, item.title], [customTitle, item.customTitle]]) if (shown !== name && names.size < 20000) names.set(shown + '\n' + item.url, name);
      });
      lists.set(list, out);
    }
    return out;
  }

  // Names the page gives itself (tab names, window titles, suggestions, the link preview): the same finder, with dots instead of a blur.
  let masker = null, maskKey = '', masked = new Map();
  function masking() { const {kinds, words} = options(), key = JSON.stringify([kinds, words]); if (key !== maskKey) { maskKey = key; masker = createFinder(kinds, words); masked = new Map(); } }
  function maskText(text) {
    if (typeof text !== 'string' || !text || !onKey(currentKey())) return text;
    masking();
    let out = masked.get(text);
    if (out === undefined) {
      out = text;
      if (masker.maybe(text)) for (const hit of masker.find(text).reverse()) out = out.slice(0, hit.s) + '\u2022\u2022\u2022\u2022\u2022\u2022' + out.slice(hit.e);
      if (masked.size > 5000) masked.clear();
      masked.set(text, out);
    }
    return out;
  }
  /** An action of the interface that carries a page's name back (a bookmark from a dragged tab, Undo of deleted history, a side panel site) gets the real one: what is hidden is never saved as dots. */
  function real(action) {
    if (!names.size) return action;
    const nameOf = item => (item && typeof item.title === 'string' && names.get(item.title + '\n' + item.url)) || undefined;
    if (action.type === 'history.restore') return {...action, visits: action.visits.map(visit => (nameOf(visit) ? {...visit, title: nameOf(visit)} : visit))};
    if (action.type === 'tab.rename') { const tab = getState().tabs.find(item => item.id === action.id), name = tab && names.get(action.title + '\n' + tab.url); return name ? {...action, title: name} : action; }
    return nameOf(action) ? {...action, title: nameOf(action)} : action;
  }
  const forgetPrivate = key => { privateOn.delete(key); privateSafe.delete(key); };
  const destroy = () => { owners.delete(api); for (const [wc, info] of [...registry.pages]) if (info.owner === api) { registry.pages.delete(wc); registry.sharing.delete(wc); } };
  const api = {attach, outdated, dropPictures, beforeFull, afterFull, options, onFor, motion, pageChanges, toggle, toggleSite, clearSafe, sharing, view, act, stateChanged, real, maskText, refresh, changed, forgetPrivate, destroy, isOn: () => onKey(currentKey())};
  owners.add(api);
  return api;
}

/** For Acira's own share picker (share-ui.cjs), which belongs to no window: names without personal details while the mode is on in any window, and whether a page has drawn its blur, so that no
 * small picture of it is taken before. */
const sharePicker = {
  nameOf: name => [...owners].reduce((text, owner) => owner.maskText(text), name),
  settled: wc => !registry.pages.get(wc)?.wait?.drawn.size,
};

module.exports = {createPrivacyMode, sharePicker, install, asking, optionsOf, leftOut, settingsFor, registry, ASK, TELL, EVENT, KINDS, LIMITS, POLICY};
