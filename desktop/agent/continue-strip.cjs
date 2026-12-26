'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// DI-3 (UX-7, 90-target-design §12) + audit 99 §26.3 / NTF-3: what the browser knows about the person's chats, built from what the agent already has
// (chats.list of the window's profile). Pure and read-only: titles, states and times only; no message text, no model call, nothing written.
// One payload feeds every door the browser draws itself: the Chats section of the sidebar, the Acira toolbar button's menu and the done / needs-you notices. R101 UI-12 (S21, founder ruling G1): the New Tab
// has NO chats under its box in any state (its Continue strip, its rows and its "All chats" link are gone, and so is what only they read: the strip's rows, the next-schedule line and the schedules read).
// The name `continueStrip` stays only because the IPC channel and the bridge method carry it.
//   continueStrip(chats, {now, profileId, marks}) ->
//     { chats: [{chatId, title, kind, at, pinned?, forkOf?}],  every chat (pinned first inside a kind's group, newest first), archived ones left out (forkOf: the parent chat's id, only on a fork)
//       counts: {needs, running} }               how many chats need the person / work right now
// kind: 'needs' | 'running' | 'done' | 'stopped' | 'error' | 'interrupted'. `marks` is {pinned:[ids], archived:[ids]} (the All chats view writes it as the
// agent setting "chats.marks"); a missing or malformed one means no marks.

/** Every timing and count of the chat doors in one place (audit 99 §26.7 "easy to change"). */
const CHAT_DOORS = Object.freeze({
  /** The toolbar menu and the sidebar section list this many recent chats under the live ones (the sidebar's own setting may say 3, 5 or 10). */
  recentDefault: 5,
  /** How many chats the payload carries at most (the menu and the sidebar need a dozen; the All chats view reads the full list itself). */
  chatsMax: 60,
});

// ---- an address in a title: only the site stays (agent review round 2, review + security review) ------------------------------------------------------------------------------------------------
// A tab's name is made from the person's first message and reaches the tab list other runs read, the window title and history, so an address in it is cut to its site: no user name or password, no port, path, query
// or fragment, no token in a sub-domain label. An e-mail address stays as it is. Shapes: with a scheme or without one, a domain, an IPv4 or a bracketed IPv6 address, and an address a line break cut in two.
const { registrableDomain } = require('./site-identity.cjs');
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const NAME_HOST = '(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}';
const IPV4_HOST = '(?:\\d{1,3}\\.){3}\\d{1,3}';
const IPV6_HOST = '\\[[0-9a-fA-F:.]+\\]';
const SCHEME = '(?:https?|ftps?|wss?)';
/** A label that looks like a key, not a name: ten or more letters, digits or hyphens holding a digit, or sixteen or more of them. */
const tokenLabel = (label) => /^[a-z0-9-]{10,}$/i.test(label) && (/\d/.test(label) || label.length >= 16);
/** The site of a host: the registrable domain (sub-domain labels dropped), an IP as it is. `always` false (a bare name with no path): the sub-domain labels go only when one of them looks like a token. */
function siteOfHostText(host, always) {
  if (host.startsWith('[') || IPV4_RE.test(host)) return host;
  const bare = host.replace(/^www\./i, ''), site = registrableDomain(bare) || bare;
  if (always) return site;
  const labels = bare.split('.'), kept = site.split('.').length;
  return labels.slice(0, Math.max(0, labels.length - kept)).some(tokenLabel) ? site : bare;
}
/** Joins an address a line break cut in two ("...?to\nken=Zx9" is one address): an address-shaped run, one line break, a run with no space in it. */
const BROKEN_ADDRESS = new RegExp(`(?<![^\\s])((?:${SCHEME}:\\/\\/|www\\.|(?:[a-z0-9-]+\\.)+[a-z]{2,}[/?#:]|${IPV4_HOST}[/?#:]|${IPV6_HOST})\\S*)\\r?\\n(?=\\S)(\\S+)`, 'gi');
const SCHEME_ADDRESS = new RegExp(`\\b${SCHEME}:\\/\\/(?:[^\\s/@?#]*@)?(${IPV6_HOST}|[^\\s/:?#@]+)(?::\\d+)?[^\\s]*`, 'gi');
const USER_PASS = new RegExp(`(?<![\\w@.:/-])(?!(?:mailto|tel|sms|xmpp):)[^\\s/@:?#]+:[^\\s/@:?#]+@(?=${NAME_HOST}|${IPV4_HOST}|${IPV6_HOST})`, 'gi');
const IPV6_ADDRESS = new RegExp(`(?<![\\w@:])(${IPV6_HOST})(?::\\d+)?([/?#][^\\s]*)?`, 'g');
const IPV4_ADDRESS = new RegExp(`(?<![\\w.@:/-])(${IPV4_HOST})(?::\\d+)?([/?#][^\\s]*)?`, 'g');
const NAME_ADDRESS = new RegExp(`(?<![\\w@.:/-])(?:www\\.)?(${NAME_HOST})(?![\\w.-]*@)(:\\d+)?([/?#][^\\s]*)?`, 'gi'); // (a name followed by @ is the first part of an e-mail address: left alone)
function cutAddresses(value) {
  let text = String(value == null ? '' : value);
  for (let i = 0; i < 4; i++) { const joined = text.replace(BROKEN_ADDRESS, '$1$2'); if (joined === text) break; text = joined; }
  text = text.replace(SCHEME_ADDRESS, (_all, host) => { const dots = /\.*$/.exec(host)[0]; return siteOfHostText(dots ? host.slice(0, -dots.length) : host, true) + dots; }); // (the dots a sentence or a cut mark leaves after the host stay: the panel's own title rule keeps them too)
  text = text.replace(USER_PASS, ''); // x:y@ in front of a host goes whatever the password looks like (an e-mail address has no colon; mailto: and tel: are left out by the pattern)
  text = text.replace(IPV6_ADDRESS, (all, ip, tail) => (all.length > ip.length || tail ? ip : all));
  text = text.replace(IPV4_ADDRESS, (all, ip) => (all.length > ip.length ? ip : all));
  text = text.replace(NAME_ADDRESS, (all, host, port, tail) => siteOfHostText(host, Boolean(port || tail)));
  return text;
}

// 98 D45: the quarantine trial is the agent working (the toolbar and the tabs already say so); it needs the person only once it escalates to an approval (`needsYou` / awaiting_approval)
const NEEDS = new Set(['awaiting_approval', 'awaiting_rules', 'user_control']);
const RUNNING = new Set(['planning', 'running', 'stopping', 'quarantined']);
// UX pass FA (U3-28, U1-35): a chat the core titled with a cut ("Press the Go button on http://qua-fx.tes…", "...eggs, spinach and …") reads as the phrase that is whole: the core's cut mark goes with the half-cut
// word or address, and the title never ends on a word that needs another one (the panel's humanTitle does the same, apps/agent-panel/src/chats/humanTitle.ts; new chats are titled that way by the core).
const OPEN_ENDING = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'nor', 'of', 'on', 'in', 'at', 'to', 'for', 'from', 'with', 'by', 'about', 'as', 'into', 'onto', 'over', 'under', 'than', 'then', 'if', 'so', 'is', 'are', 'was', 'were', 'be', 'that', 'this', 'these', 'those', 'my', 'your', 'our', 'their', 'its', 'his', 'her', 'via', 'per', 'whether', 'while', 'when']);
const TRAILING_MARKS = /[\s,;:.\-–—(\[{"'“‘/\\]+$/;
function closeTitle(text) {
  let out = text.replace(TRAILING_MARKS, '');
  for (;;) {
    const words = out.split(' '), last = words[words.length - 1].toLowerCase().replace(/[^a-z']/g, '');
    if (words.length < 3 || !OPEN_ENDING.has(last)) break;
    out = words.slice(0, -1).join(' ').replace(TRAILING_MARKS, '');
  }
  return out;
}
const title = (value) => {
  let text = String(value || '').replace(/\s+/g, ' ').trim();
  const cut = text.length >= 30 ? /(\s*)(?:…|\.{3})$/.exec(text) : null;
  if (cut) {
    const head = text.slice(0, cut.index), noAddress = head.replace(/\s*\bhttps?:\/\/\S*$/i, '');
    text = closeTitle(noAddress !== head ? noAddress : cut[1] === '' && /\s\S+$/.test(head) ? head.replace(/\s+\S+$/, '') : head);
  }
  text = cutAddresses(text).replace(/\s+/g, ' ').trim();
  return text.length > 80 ? text.slice(0, 79) + '…' : text || 'Untitled chat';
};
/** The tab's name at the moment a question is typed in a New Tab (before the core has titled the chat): the same title the core will give it (packages/agent-core/src/runtime/chat-title.ts). */
function handOffTitle(text, max = 56) {
  const clean = cutAddresses(String(text || '')).replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max + 1), space = cut.lastIndexOf(' ');
  const head = space >= Math.floor(max / 2) ? cut.slice(0, space) : clean.slice(0, max);
  return closeTitle(head) || clean.slice(0, max);
}
const ids = (value) => new Set((Array.isArray(value) ? value : []).filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 200));

/** The one word a chat's state maps to. A chat that never ran (state missing / idle) reads as done: nothing is going on, nothing went wrong. */
function kindOf(chat, taken) {
  if (taken) return taken;
  if (chat.needsYou === true || NEEDS.has(chat.state)) return 'needs';
  if (RUNNING.has(chat.state)) return 'running';
  if (chat.ended === 'needs_you' || chat.ended === 'limit' || chat.ended === 'away') return 'interrupted'; // RULED 25 Dec 2026 (R3; 'away': review round, finding 11): it stopped at a step that needs the person or could not be checked, or at a limit: not done, and nobody pressed Stop
  if (chat.state === 'stopped') return 'stopped';
  if (chat.state === 'error') return 'error';
  if (chat.state === 'interrupted') return 'interrupted';
  return 'done';
}
const LIVE = new Set(['needs', 'running']);

function continueStrip(chats, { marks } = {}) {
  const pinned = ids(marks && marks.pinned), archived = ids(marks && marks.archived);
  const list = (Array.isArray(chats) ? chats : []).filter((chat) => chat && typeof chat.id === 'string' && !chat.readOnly && !chat.aiHistoryImport)
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  // R101 UI-6 (N3): a fork says whose it is (`forkOf` = the parent chat's id, which may be gone: the doors tolerate a parent they do not list); the tab groups and the lists read it
  const row = (chat, kind) => ({ chatId: chat.id, title: title(chat.title), kind, at: Number(chat.updatedAt) || 0, ...(typeof chat.forkOf === 'string' && chat.forkOf ? { forkOf: chat.forkOf } : {}) });
  const all = list.map((chat) => row(chat, kindOf(chat)));
  // a chat that is live is never hidden by an archive mark: a task that needs the person must stay reachable
  const shown = all.filter((r) => LIVE.has(r.kind) || !archived.has(r.chatId));
  const needs = shown.filter((r) => r.kind === 'needs'), running = shown.filter((r) => r.kind === 'running');
  // the lists keep needs-you first, then running, then the rest with pinned chats ahead of newer ones
  const rank = (r) => (r.kind === 'needs' ? 0 : r.kind === 'running' ? 1 : pinned.has(r.chatId) ? 2 : 3);
  const chatsOut = shown.map((r, order) => ({ ...r, ...(pinned.has(r.chatId) ? { pinned: true } : {}), order }))
    .sort((a, b) => rank(a) - rank(b) || a.order - b.order).slice(0, CHAT_DOORS.chatsMax).map(({ order, ...r }) => r);
  return { chats: chatsOut, counts: { needs: needs.length, running: running.length } };
}

module.exports = { continueStrip, CHAT_DOORS, handOffTitle };
