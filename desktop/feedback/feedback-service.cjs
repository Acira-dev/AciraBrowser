'use strict';
// Beta 14 section E, browser side: one service for the whole app. It owns, per profile, the contributor key (contributor-key.cjs) and the local copy of
// points, rank, marks, notes and sent reports (contributor-store.cjs), and answers the interface's `feedback.*` requests (desktop/preload.cjs ->
// 'acira:feedback'). Rules it keeps, each tested in tests/feedback-service.test.cjs:
//  - A private profile, a private window and a Tor window have no contributor: nothing is made, shown or sent for them.
//  - Nothing leaves the device until the person reports or connects something (`engaged`); before that the key only exists on disk.
//  - The server's answer wins over the local copy; the local copy is shown instantly and offline.
//  - Standing requests (the refresh) run at launch (after a quiet delay), once a day, and when the profile viewer or the report pop-up opens; never
//    after a quit has begun, never without the profile's own proxy ready, and a failed one changes nothing.
//  - The off switch hides points, rank, ring, aura and notes; report status still works; points keep counting on the server's side.
//  - "Delete my contributor data" removes the server's record first (and keeps everything when that fails, so the record is never orphaned),
//    then the key and the copy on this device; the Early Member mark, the switch and the auras already shown are kept.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createContributorKeys } = require('./contributor-key.cjs');
const { createContributorStore, blank } = require('./contributor-store.cjs');
const model = require('./contributor-model.cjs');
const { markRelease, releaseOf } = model;
const media = require('./feedback-media.cjs');
const { buildReport, KINDS, CATEGORIES } = require('./feedback-report.cjs');
const { createFeedbackClient, endpoints: defaultEndpoints } = require('./feedback-client.cjs');
const { createInsiderService } = require('../insider/insider-service.cjs');
const { insiderConfig } = require('../insider/insider-config.cjs');
const { createAccountService } = require('../account/account-service.cjs');
const { accountConfig } = require('../account/account-config.cjs');
const { createSyncService } = require('../sync/sync-service.cjs');
const { syncEnabled } = require('../sync/sync-config.cjs');
const { electronSyncSend } = require('../sync/sync-client.cjs');
const { certificateTier } = require('../insider/membership-tier.cjs');
const { fromB64u, keyPairFromSeed } = require('../insider/acira-signing.cjs');

// NEWTAB_REFRESH_GAP (14.9, founder 8 Dec: an accepted report shows "by itself when the person opens a new tab or opens the browser"): a new tab asks the server at most this often per profile, so the server's 60 a day per key is never near.
const NEWTAB_REFRESH_GAP = 30 * 60 * 1000;
/** How long the answer to a sign-in waits for what the account brings (its pass, card, points, name and picture). */
const AFTER_SIGN_IN_MS = 8000;
const OPEN_REFRESH_GAP = 15000, DAY = 24 * 60 * 60 * 1000, LAUNCH_DELAY = 30000, TICK = 60 * 60 * 1000, DRAFT_IDLE = 30 * 60 * 1000, MAX_DRAFTS = 8;
const fail = (message) => { throw new Error(message); };
const str = (value, label, max) => { if (typeof value !== 'string' || value.length > max) fail(`${label} must be text of at most ${max} characters.`); return value; };
/** Whether a version is before 1.0: the Early Member mark is open until then. */
const beforeOne = (version) => { const major = Number.parseInt(String(version).replace(/^v/, ''), 10); return Number.isFinite(major) && major < 1; };

function createFeedbackService({
  directory, keys = null, appVersion, platform = process.platform, channel = 'beta', profiles = () => [], getSession = () => null, routeReady = () => true,
  facts = () => ({}), send, endpoints = defaultEndpoints(), emit = () => {}, openFilePicker = null, now = Date.now, random = crypto.randomBytes,
  fileSystem = fs, setTimer = setTimeout, clearTimer = clearTimeout, onWarning = () => {},
  /** Beta 14 AH: the Insider programme's settings (insider-config.cjs), where its small files live, and where an event goes (usage-hooks names; nothing personal, never for a private or Tor window). */
  insider: insiderOptions = {}, note = () => {},
  /** Launch plan, optional accounts (desktop/account/): `config` (account-config.cjs) and its own folder; a test hands both. The account service shares this service's key, Insider certificate, session and transport. */
  account: accountOptions = {},
  /** Launch plan, sync (desktop/sync/): `enabled` (a test hands it; else sync-config.cjs decides), `sections` (a function giving the section adapters, built by main over the transfer feature's own pieces: not made until the first round), its own folder,
   * and `send` (a transport that reads answers of several MB; the account's reads only 64 KB). With sync off nothing in it ever runs. */
  sync: syncOptions = {},
}) {
  const keyring = createContributorKeys({ dir: directory, keys, random, now, fileSystem });
  const store = createContributorStore({ dir: directory, fileSystem, warn: onWarning });
  /** The one way anything here signs with a profile's key: never with one that is nobody's (`whose` below). */
  const signing = { ...keyring, sign: (profileId, request) => (nobodys(profileId) ? null : keyring.sign(profileId, request)) };
  /** The points, marks and notes to show for a profile: none while the identity they belong to is nobody's. */
  const localOf = (profileId) => (nobodys(profileId) ? blank() : store.read(profileId));
  const client = createFeedbackClient({ endpoints, keys: signing, send, now });
  const drafts = new Map(); // windowId -> {items: [{id, record, bytes}], touched}
  const busy = new Set();   // profile ids with a standing request in flight
  const generation = new Map(); // profile id -> counter, raised when its data is deleted: an answer that was already on its way is then ignored
  const generationOf = (profileId) => generation.get(profileId) || 0;
  const lastOpened = new Map(); // profile id -> time of the last refresh the viewer or pop-up opening asked for
  const sending = new Set();    // profile ids with a report on its way: a second Send waits for it
  let stopped = false, launchTimer = null, tickTimer = null;
  const available = () => client.available();
  const ordinary = (profileId) => profiles().some((profile) => profile.id === profileId && !profile.private);
  /** A context counts as a contributor's only in an ordinary profile outside a private or Tor window. */
  const eligible = (ctx) => Boolean(ctx.profileId) && !ctx.private && !ctx.tor && ordinary(ctx.profileId);
  const sessionFor = (ctx) => ctx.session ?? getSession(ctx.profileId);
  const routed = (session) => { try { return Boolean(session) && routeReady(session) !== false; } catch { return false; } };
  const tell = (profileId) => { try { emit(profileId); } catch { /* a closed window */ } };
  /** Founder decision (16 Nov 21:40): every profile with a VALID Insider certificate (the private link, or the automatic enrollment that issues the same certificate) shows the Founding Contributor
   * rank, seal, ring and aura, and the Founding card; it never shows the Early Member mark or plays its aura. Without a certificate nothing here changes (an 'insider' rank from the points copy still shows as Trusted). */
  // Public 14.4 (24 Nov): the certificate's NUMBER decides which of the two it is: 1 to 100 the Founding Contributor (rank 'founding'), 101 and up an Insider (rank 'insider'), the same line the server draws (membership-tier.cjs).
  // Nothing changes for a number up to 100, and never the certificate's `by` field. A certificate whose number cannot be read counts as Founding, as every certificate did before.
  const certifiedRankOf = (number) => certificateTier(number) ?? 'founding';
  const certifiedAuraOf = (number) => `rank:${certifiedRankOf(number)}`;
  /** The number of the certificate this profile shows (its own, else the install's numbered profile's), or null. */
  const certifiedNumber = (profileId) => { try { return insider.shownMember(profileId)?.number ?? null; } catch { return null; } };
  const insider = createInsiderService({
    directory: insiderOptions.directory || path.join(directory, 'insider'), keyring: signing, config: insiderOptions.config || insiderConfig(), send, ordinary, eligible, sessionFor, routed, profiles, tell, note,
    // a profile signed in to an Acira account shows no other profile's Insider badge (`accounts` is made just below)
    hasAccount: (profileId) => { try { return accounts.signedIn(profileId); } catch { return false; } }, withheld: (profileId) => nobodys(profileId),
    onChannelChange: insiderOptions.onChannelChange, describeProfile: insiderOptions.profile || (() => null), wait: insiderOptions.wait, random: insiderOptions.random,
    // Automatic enrollment only when the app that made this service allows it (main.cjs: insider.enroll), so a service made anywhere else (tests, tools) never sends on its own.
    allowEnroll: insiderOptions.enroll === true, allowPoints: insiderOptions.points === true, ...(insiderOptions.enrollDelay !== undefined ? { enrollDelay: insiderOptions.enrollDelay } : {}),
    // An activation or a code makes the key the way every profile's is (the Early Member mark with it), and a profile made an Insider has its "new rank" aura marked played (the sheet's or the reveal's seal is its moment).
    ensureProfile: (profileId) => ensureProfile(profileId),
    // Beta 14.5: a member who opens the invites screen or makes a code has joined the invite programme, so their profile asks the server for its record from then on (a friend who joins adds points that it tells
    // about); nothing is asked before that, as for everyone else. The deliberate act is the engagement, as sending a report is.
    onInvites: (profileId) => { if (certificateTier(certifiedNumber(profileId)) !== 'founding' && !store.read(profileId).engaged) store.update(profileId, (current) => { current.engaged = true; return current; }); },
    onActivated: (profileId) => { const certifiedAura = certifiedAuraOf(certifiedNumber(profileId)); store.update(profileId, (current) => { if (!current.aura.played.includes(certifiedAura)) current.aura.played.push(certifiedAura); if (current.aura.pending && current.aura.pending !== 'earlyMember') current.aura.pending = null; return current; }); },
    now, fileSystem, onWarning,
  });
  // Launch plan, optional accounts: `account.*` requests (desktop/account/account-service.cjs). It shares this service's rules (an ordinary profile outside a private or Tor window), its transport and proxy check,
  // the profile's own key (the account-signup call is SIGNED with it and carries the Insider certificate, exactly like the Insider calls) and its Insider certificate. A change to the view is announced
  // through `emit(profileId, 'account')` like every other one: the interface asks `account.state` again.
  const accounts = createAccountService({
    // `accountOptions.keys` is the account's own, stricter protected storage (account/account-storage.cjs: no protection, or on Linux the basic_text / unknown backend, is no account); without it the shared keys are used.
    directory: accountOptions.directory || path.join(directory, 'account'), keys: accountOptions.keys === undefined ? keys : accountOptions.keys, config: accountOptions.config === undefined ? accountConfig() : accountOptions.config, send: accountOptions.send || send,
    sign: (profileId, request) => signing.sign(profileId, { ...request, cert: insider.certificateOf(profileId) }), holdsCertificate: (profileId) => insider.isInsider(profileId),
    // An identity that came with a sign-in is that account's: it counts for nobody else, and leaves with the sign-out once the account is seen to hold it (`identity` below).
    identityOwner: (profileId) => identity.owner(profileId), confirmIdentity: (profileId, session) => syncEngine.confirmIdentity(profileId, session), identityLeaves: (profileId, options) => identity.leave(profileId, options), identityStays: (profileId) => identity.disown(profileId), identityAway: (profileId) => identity.putAway(profileId), identityAwaySeen: (profileId) => identity.putAwaySeen(profileId),
    signedOut: (profileId) => syncEngine.forget(profileId),
    eligible, sessionFor, routed, tell: (profileId) => { try { emit(profileId, 'account'); } catch { /* a closed window */ } }, now, random, fileSystem, onWarning, setTimer, clearTimer,
    // Round 4 (account security): the two switches are account-config.cjs's own (off in a shipped build); a test may pass its own, and this computer's name and system for "Your computers".
    ...(accountOptions.openOn ? { openOn: accountOptions.openOn } : {}), ...(accountOptions.computersOn ? { computersOn: accountOptions.computersOn } : {}), ...(accountOptions.securityOn ? { securityOn: accountOptions.securityOn } : {}),
    ...(accountOptions.providers ? { providers: accountOptions.providers } : {}), aiAccount: accountOptions.aiAccount === true,
    // Signed in: the account's identity package is read once (sync-service.cjs pullIdentity), and the answer waits up to 8 s for it, so the pass, card, points, name and picture are there when the sheet closes. What takes longer goes on.
    afterSignIn: async (profileId, { person = null, still = () => true } = {}, ctx = {}) => { let timer; identity.putAwaySeen(profileId, accounts.userIdOf(profileId)); /* it is signed in again: nothing to tell */ try { ensureProfile(profileId); } catch { /* no readable key: the read finds that out */ } const read = accounts.keyless(profileId) ? Promise.resolve() : syncEngine.pullIdentity(profileId).catch(() => {}); try { await Promise.race([read, new Promise((resolve) => { timer = setTimeout(resolve, AFTER_SIGN_IN_MS); timer.unref?.(); })]); } finally { clearTimeout(timer); }
      // a provider keeps a picture of the person: for a profile that still has none it is fetched once, and nobody waits for it
      if (person?.avatarUrl && typeof ctx.wearPicture === 'function') void Promise.resolve(ctx.wearPicture(profileId, person.avatarUrl, still)).catch(() => {}); },
    ...(accountOptions.deviceName ? { deviceName: accountOptions.deviceName } : {}), ...(accountOptions.platform ? { platform: accountOptions.platform } : {}),
  });
  // Launch plan, sync: the engine (desktop/sync/sync-service.cjs). It lives only while the switch is on (sync-config.cjs: shipped ON from Beta 14.10, password sync still off; a test profile follows only ACIRA_SYNC_ENABLED=1) and accounts hand it a session:
  // `accounts.sessionFor(profileId)` is the account side's own function (account-service.cjs sessionOf: {url, key, userId, keyCheck, dataKey copy, accessToken()} or null); looked up at each call, so a test may replace it. `sync.*` requests share the path of `account.*`.
  const syncOn = () => (syncOptions.enabled === undefined ? syncEnabled() : syncOptions.enabled === true);
  const syncEngine = createSyncService({
    directory: syncOptions.directory || path.join(directory, 'sync'), enabled: syncOn,
    accounts: { sessionFor: (profileId) => accounts.sessionFor(profileId), identitySessionFor: (profileId) => accounts.identitySessionFor(profileId), entitled: (profileId) => accounts.entitled(profileId), keyless: (profileId) => accounts.keyless(profileId), userIdOf: (profileId) => accounts.userIdOf(profileId), signInOf: (profileId) => accounts.signInOf(profileId), signedIn: (profileId) => accounts.signedIn(profileId), /* Round 4: the account side's cached "two-step sign-in is on" (another piece builds it); a missing function is false */ twoStepOn: (profileId) => (typeof accounts.twoStepOn === 'function' ? accounts.twoStepOn(profileId) === true : false) },
    sections: () => (typeof syncOptions.sections === 'function' ? syncOptions.sections() : []), send: syncOptions.send || send, profiles, getSession, routeReady, emit: (profileId) => { try { emit(profileId, 'account'); } catch { /* a closed window */ } }, // the sync rows live inside the Account page: its view is asked for again
    now, random, fileSystem, onWarning, setTimer, clearTimer, applyAtLaunch: syncOptions.applyAtLaunch === true,
  });
  /** The higher of two ranks (either may be null). */
  const higherRank = (a, b) => (model.rankIndex(a) >= model.rankIndex(b) ? a : b);
  /** Beta 14.4's points bubble ('points:25') is retired in 14.9 (see pendingTotal); an id of its shape that a 14.8 window still holds is closed as before (auraDone), never owed again. */
  const POINTS_ID = /^points:[1-9]\d{0,6}$/;
  /** Beta 14.5: the bubble for friends who joined with the member's invite code ('invite:25'); after the points bubble of reports, null when nothing is owed. */
  const inviteAuraOf = (n) => (Number.isInteger(n) && n > 0 ? `invite:${n}` : null);
  const INVITE_ID = /^invite:[1-9]\d{0,6}$/;
  /** The total-carrying bubbles (their id is 'points:<n>' or 'invite:<n>'): what kind it is, and its total. */
  const totalOf = (id) => (typeof id === 'string' && (POINTS_ID.test(id) || INVITE_ID.test(id)) ? { kind: id.slice(0, id.indexOf(':')), total: Number(id.slice(id.indexOf(':') + 1)) } : null);
  // 14.9 (founder, 8 Dec: "show 'report accepted, +X points' on the new tab"): an accepted report is announced by the new tab's banner (newtab/band/acceptedNote.ts), with its words, its points and its note. The wordless
  // points-only bubble of 14.4 is retired: over a website it was a glow with no words (the 8 Dec reproduction), and on the new tab it would say the banner's words twice. The model still counts the points per note
  // (`pointsOwed`, contributor-model.cjs); closing the banner takes the note's points off that count (noteSeen). A friend's bubble (invite) stays as it was.
  const pendingTotal = (local) => inviteAuraOf(local.inviteOwed);   // the id comes from the interface: only a whole, positive total of at most seven digits
  /** The points an accepted note carried come off what the model counted as owed, once the person has seen its banner. */
  const pointsTold = (current, id) => { const note = (current.server?.notes || []).find((item) => item.id === id && item.kind === 'accepted'); if (note && Number.isInteger(note.points) && current.pointsOwed > 0) current.pointsOwed = Math.max(0, current.pointsOwed - Math.min(note.points, current.pointsOwed)); };
  /** The aura a profile is owed, for the view: a certificate holder is owed the Founding aura (once), never the Early Member one and never an Insider one. */
  const auraOwed = (local, certified, number = null) => {
    const pending = local.aura.pending;
    if (!pending) return null;
    if (!certified) return pending === 'rank:insider' ? null : pending;
    const certifiedAura = certifiedAuraOf(number);
    return pending === 'earlyMember' || local.aura.played.includes(certifiedAura) ? null : certifiedAura;
  };

  /** The profile's key and copy, made if missing (only for an ordinary profile). The Early Member mark is set when the key is made, while the version is before 1.0. */
  const diskSaid = new Set(); // profile ids whose "could not be written" was noted this run
  function ensureProfile(profileId) {
    if (!ordinary(profileId)) return null;
    if (!settleLeaving(profileId)) return { key: 'unreadable', local: blank() }; // the last account's identity, whose files the system still holds: nothing of it is used
    bringBack(profileId);
    const had = keyring.peek(profileId);
    if (had.state === 'unreadable') return { key: 'unreadable', local: store.read(profileId) };
    let local;
    try {
      if (keyring.ensure(profileId).state !== 'ready') return { key: 'unreadable', local: store.read(profileId) };
      local = store.read(profileId);
      if (had.state === 'none' || !store.exists(profileId)) {
        local = store.update(profileId, (current) => {
          if (!current.earlyMember && beforeOne(appVersion)) { current.earlyMember = true; current.earlyRelease = releaseOf(appVersion); }
          if (current.earlyMember && !current.aura.played.includes('earlyMember')) current.aura.pending = 'earlyMember';
          return current;
        });
      }
    } catch (error) { // the disk takes no writes: no ID for now, and an empty view
      if (!diskSaid.has(profileId)) { diskSaid.add(profileId); onWarning(`Contributor key: ${error.message}`); }
      return { key: 'unreadable', local: blank() };
    }
    return { key: 'ready', local };
  }

  /** The rank emblems are not shipped: until the founder's final look no build shows them. A test profile (ACIRA_BROWSER_TEST_DATA) may switch them on, by the variable or by setEmblem: `default` (or `1`, `on`) is the drawing
   * chosen as the default while the founder is away (hybrid: the Mark ladder, engraved only at Founding); `mark`, `etched` and `ring` stay selectable for the review. Anything else is off. */
  let emblemChosen = null;
  const EMBLEMS = { default: 'hybrid', 1: 'hybrid', on: 'hybrid', hybrid: 'hybrid', mark: 'mark', etched: 'etched', ring: 'ring' };
  const emblem = () => { if (!process.env.ACIRA_BROWSER_TEST_DATA) return null; const name = String(emblemChosen ?? process.env.ACIRA_RANK_EMBLEM ?? ''); return Object.hasOwn(EMBLEMS, name) ? EMBLEMS[name] : null; };

  function view(ctx) {
    // `insider` is part of every view: the interface reads view.insider.welcome on every window (WelcomeHost), and insider.view answers NONE for a context that is not eligible.
    if (!eligible(ctx)) return { ...model.viewOf(null, { available: false, privateOrTor: true, key: 'none' }), emblem: null, insider: insider.view(ctx) };
    const found = ensureProfile(ctx.profileId);
    const base = model.viewOf(found.local, { available: available(), key: found.key });
    // Beta 14 AH: an Insider by pass (a pass that verifies for this profile, insider-pass.cjs) shows at least the Insider rank; losing the pass falls back to the rank the server gave.
    // Beta 14 AH (the team, 15 Nov 19:51): the word "Insider" needs a valid certificate. A certificate shows at least the Insider rank; WITHOUT one, an 'insider' rank from the points copy (unsigned, kept on this
    // computer) is shown as Trusted Contributor, the highest rank points alone give here, so no local copy or file edit can show the Insider rank.
    // One person = one number (17 Nov): a profile without a certificate of its own shows the install's numbered profile's Founding rank, with no aura of its own (no second reveal).
    const ownCert = insider.isInsider(ctx.profileId), lent = !ownCert && insider.showsCertified(ctx.profileId);
    if (!base.off && !base.privateOrTor && (ownCert || lent)) { const number = certifiedNumber(ctx.profileId), rank = certifiedRankOf(number); if (rank !== base.rank) { base.rank = rank; base.next = null; } base.mark = null; base.aura = ownCert ? auraOwed(found.local, true, number) : null; }
    else { if (base.rank === 'insider') { base.rank = 'trusted'; base.next = null; } if (base.aura) base.aura = auraOwed(found.local, false); }
    // The bubble for points only (never for a private window or the switch off); a rank's or the mark's aura goes first, this one follows when that has been shown.
    if (!base.aura && !base.off && !base.privateOrTor) base.aura = pendingTotal(found.local);
    // A note's "You are now a ..." line is the server's own rank event. It is told only when that rank is the one the profile shows now or one above the last it showed: never the Insider rank (150 points: this build never
    // shows it, Trusted above) and never a rank BELOW the shown one (a Founding Contributor, by certificate or by hand, is not told "You are now a Trusted Contributor"). The note keeps its other lines.
    const shownIndex = model.rankIndex(base.rank);
    // 14.9 (founder, 8 Dec): the Insider line comes back once the profile SHOWS the Insider rank, which only its own signed certificate gives (an Insider by points takes it without a code: maybeGrant below).
    base.notes = base.notes.map((note) => (note.rank && ((note.rank === 'insider' && base.rank !== 'insider') || model.rankIndex(note.rank) < shownIndex) ? { ...note, rank: null } : note));
    return { ...base, inviteUrl: endpoints.discordInvite || '', emblem: emblem(), insider: insider.view(ctx) };
  }

  /** Applies a server answer's `state` to the profile's copy. {ok:false} when it is not a well-formed answer (nothing changes), else {ok:true, gained} (the rank just reached, or null). */
  function apply(profileId, answerState) {
    const server = model.normalizeServer(answerState, { now });
    if (!server) return { ok: false, gained: null };
    let gained = null;
    store.update(profileId, (current) => { const result = model.applyServer(current, server, { certified: insider.showsCertified(profileId) }); gained = result.newRank; return result.local; });
    tell(profileId);
    return { ok: true, gained };
  }

  /** 14.9 (founder, 8 Dec: "150 points makes a profile an Insider, automatically"): the server's answer says this profile reached Insider by its points (`insiderGrant`). A profile that has no certificate of its own and
   * shows none of the install's asks the Insider server for its own, once (insider-service.cjs pointsGrant: a grant for this one profile; automatic enrollment stays off). The word Insider still comes only from that
   * signed certificate, never from this flag or the points. Never for the switch off (the person chose not to take part) or a context that is not a contributor's. */
  function maybeGrant(profileId, session) {
    try {
      const local = store.read(profileId);
      if (stopped || local.off || local.server?.insiderGrant !== true || !ordinary(profileId) || insider.showsCertified(profileId)) return;
      void insider.pointsGrant(profileId, session).catch(() => {});
    } catch { /* asked again at the next answer */ }
  }

  /** The standing request. Only for an engaged profile, only when the endpoints are set, the proxy is ready and no quit has begun. Resolves true when the answer was applied. */
  async function refresh(profileId, session) {
    if (stopped || !available() || busy.has(profileId) || !ordinary(profileId) || nobodys(profileId)) return false;
    const local = store.read(profileId);
    if (!local.engaged || !routed(session)) return false;
    busy.add(profileId);
    const mine = generationOf(profileId);
    try {
      const answer = await client.status(profileId, { marks: local.earlyMember ? ['earlyMember'] : [], appVersion }, session);
      if (stopped || !answer.ok || generationOf(profileId) !== mine) return false;
      const applied = apply(profileId, answer.json.state).ok;
      if (applied) maybeGrant(profileId, session);
      return applied;
    } catch { return false; } finally { busy.delete(profileId); }
  }

  const draftOf = (windowId) => {
    for (const [id, draft] of drafts) if (now() - draft.touched > DRAFT_IDLE) drafts.delete(id);
    if (!drafts.has(windowId)) { if (drafts.size >= MAX_DRAFTS) drafts.delete(drafts.keys().next().value); drafts.set(windowId, { items: [], touched: now() }); }
    const draft = drafts.get(windowId); draft.touched = now(); return draft;
  };
  const counts = (draft) => ({ images: draft.items.filter((item) => item.record.kind === 'image').length, videos: draft.items.filter((item) => item.record.kind === 'video').length });
  const listDraft = (draft) => draft.items.map((item) => ({ id: item.id, ...item.record, bytes: undefined, size: item.record.bytes }));
  const filesOf = (draft) => [...draft.items.filter((item) => item.record.kind === 'image'), ...draft.items.filter((item) => item.record.kind === 'video')];

  function attach(ctx, input) {
    const draft = draftOf(ctx.windowId);
    const checked = media.inspect(Buffer.isBuffer(input) ? input : Buffer.from(input));
    if (!checked.ok) return { ok: false, reason: checked.reason, files: listDraft(draft) };
    if (!media.fits(checked.record, counts(draft))) return { ok: false, reason: 'count', files: listDraft(draft) };
    draft.items.push({ id: random(8).toString('hex'), record: checked.record, bytes: checked.bytes });
    return { ok: true, files: listDraft(draft) };
  }

  function payloadOf(ctx, request, { draft = false } = {}) {
    const items = filesOf(draftOf(ctx.windowId));
    return buildReport({ kind: request.kind, category: request.category ?? null, text: request.text ?? '', details: request.details === true, facts: request.details === true ? (typeof ctx.facts === 'function' ? ctx.facts : facts)() : null, files: items.map((item) => item.record), appVersion, channel, platform }, { draft });
  }

  const handlers = {
    state: (ctx) => ({ view: view(ctx) }),
    /** What each ordinary profile's picture wears, from the local copies only: the rank ring (Contributor and up) or nothing, and the mark. Nothing for a private context. */
    rings: (ctx) => {
      if (ctx.private || ctx.tor) return { rings: {} };
      api.ensureAll(); // a profile made since the start gets its key here, the first time anything asks about profiles
      const rings = {};
      for (const profile of profiles()) {
        if (profile.private) continue;
        const local = localOf(profile.id), shown = !local.off;
        const certified = insider.showsCertified(profile.id); // own certificate or the install's numbered profile's (one person = one number)
        const ring = shown && certified ? certifiedRankOf(certifiedNumber(profile.id)) : local.ringRank === 'insider' ? 'trusted' : local.ringRank; // a certificate holder wears the Founding ring and no Early Member mark; without one an Insider ring is Trusted
        // `points` is what the profile menu's row shows beside its rank token (B2, 17 Nov): the local copy's figure, null where nothing is shown (the switch is off, or the key cannot be read).
        rings[profile.id] = { rank: shown ? ring : null, mark: shown && !certified && local.earlyMember ? 'earlyMember' : null, dot: shown && local.dot, points: shown && keyring.peek(profile.id).state === 'ready' ? (local.server?.points ?? 0) : null };
      }
      return { rings, emblem: emblem() };
    },
    /** The viewer or the pop-up opened: the quiet dot goes, and an engaged profile asks the server for its record (the local copy is shown at once, the answer follows as an event). */
    opened: async (ctx) => {
      if (!eligible(ctx)) return { view: view(ctx) };
      ensureProfile(ctx.profileId);
      if (store.read(ctx.profileId).dot) { store.update(ctx.profileId, (current) => { current.dot = false; return current; }); tell(ctx.profileId); }
      const first = view(ctx);
      if (store.read(ctx.profileId).engaged && now() - (lastOpened.get(ctx.profileId) || 0) > OPEN_REFRESH_GAP) { lastOpened.set(ctx.profileId, now()); void refresh(ctx.profileId, sessionFor(ctx)); }
      return { view: first };
    },
    refresh: async (ctx) => { if (eligible(ctx)) await refresh(ctx.profileId, sessionFor(ctx)); return { view: view(ctx) }; },
    /** 14.9: a new tab page opened (newtab/band/acceptedNote.ts): an engaged profile asks for its record at most every NEWTAB_REFRESH_GAP, so an accepted report shows on the next new tab without opening the profile menu.
     * The local copy is answered at once; the server's answer follows as an event. The quiet dot is left as it is (nothing was opened). */
    newtab: (ctx) => {
      if (!eligible(ctx)) return { view: view(ctx) };
      const local = store.read(ctx.profileId);
      if (local.engaged && !local.off && now() - Math.max(lastOpened.get(ctx.profileId) || 0, local.server?.fetchedAt || 0) > NEWTAB_REFRESH_GAP) { lastOpened.set(ctx.profileId, now()); void refresh(ctx.profileId, sessionFor(ctx)); }
      return { view: view(ctx) };
    },
    preview: (ctx, request) => {
      if (!eligible(ctx)) return { available: false, reason: 'private' };
      if (!available()) return { available: false, reason: 'unavailable' };
      try { return { available: true, payload: payloadOf(ctx, request, { draft: true }), files: listDraft(draftOf(ctx.windowId)) }; } catch (error) { return { available: true, payload: null, error: error.message, files: listDraft(draftOf(ctx.windowId)) }; }
    },
    attach: (ctx, request) => (eligible(ctx) ? attach(ctx, Buffer.from(request.data)) : { ok: false, reason: 'private', files: [] }),
    /** The system file chooser (production only; QA never reaches it). Each chosen file goes through the same checks as a dropped one. */
    pick: async (ctx) => {
      if (!eligible(ctx) || typeof openFilePicker !== 'function') return { ok: false, reason: 'unavailable', files: listDraft(draftOf(ctx.windowId)), results: [] };
      const chosen = await openFilePicker(ctx);
      const results = [];
      for (const file of chosen || []) { const added = attach(ctx, file); results.push(added.ok ? { ok: true } : { ok: false, reason: added.reason }); }
      return { ok: results.some((item) => item.ok), files: listDraft(draftOf(ctx.windowId)), results };
    },
    draftFile: (ctx, request) => { const item = draftOf(ctx.windowId).items.find((entry) => entry.id === request.id); return item ? { ok: true, record: item.record, data: new Uint8Array(item.bytes) } : { ok: false }; },
    draftRemove: (ctx, request) => { const draft = draftOf(ctx.windowId); draft.items = draft.items.filter((item) => item.id !== request.id); return { ok: true, files: listDraft(draft) }; },
    draftClear: (ctx) => { drafts.delete(ctx.windowId); return { ok: true, files: [] }; },
    send: async (ctx, request) => {
      if (!eligible(ctx)) return { sent: false, failure: 'private' };
      if (!available()) return { sent: false, failure: 'unavailable' };
      const found = ensureProfile(ctx.profileId);
      if (found.key !== 'ready') return { sent: false, failure: 'nokey' };
      const session = sessionFor(ctx);
      if (!routed(session)) return { sent: false, failure: 'offline' };
      let payload;
      try { payload = payloadOf(ctx, request); } catch (error) { return { sent: false, failure: 'invalid', message: error.message }; }
      if (sending.has(ctx.profileId)) return { sent: false, failure: 'later' };
      sending.add(ctx.profileId);
      const mine = generationOf(ctx.profileId); // the ID that sends: what comes back is its record, not the record of one that took its place meanwhile (a sign-in or a sign-out)
      try {
        const draft = draftOf(ctx.windowId), files = filesOf(draft);
        const result = await client.report(ctx.profileId, payload, files.map((item) => ({ ...item.record, bytes: item.bytes })), session);
        if (!result.sent) return { sent: false, failure: result.failure };
        // The report is out: whatever happens to the bookkeeping, it is never told as "not sent" (a resend would duplicate it).
        if (generationOf(ctx.profileId) === mine) try {
          store.update(ctx.profileId, (current) => {
            current.engaged = true;
            current.sent.push({ id: result.id, kind: payload.kind, snippet: model.plain(payload.text, 80), at: new Date(now()).toISOString(), files: payload.attachments.length });
            return current;
          });
          if (result.state && apply(ctx.profileId, result.state).ok) maybeGrant(ctx.profileId, session);
        } catch (error) { onWarning(`Feedback: the report went out but could not be noted on this computer: ${error.message}`); }
        drafts.delete(ctx.windowId);
        tell(ctx.profileId);
        let after; try { after = view(ctx); } catch { after = undefined; }
        return { sent: true, attachmentsFailed: result.attachmentsFailed, ...(after ? { view: after } : {}) };
      } finally { sending.delete(ctx.profileId); }
    },
    /** A note's name answer ("Want to be thanked in the release notes?"): the name, or null for no. */
    thanks: async (ctx, request) => {
      if (!eligible(ctx)) return { ok: false };
      const name = request.name === null ? null : model.plain(str(request.name, 'Name', 80), 40) || null;
      const session = sessionFor(ctx);
      if (!available() || !routed(session)) return { ok: false, failure: 'offline', view: view(ctx) };
      const mine = generationOf(ctx.profileId), answer = await client.thanks(ctx.profileId, { noteId: str(request.noteId, 'Note', 64), name }, session);
      if (answer.ok && generationOf(ctx.profileId) !== mine) return { ok: true, view: view(ctx) }; // told, but this is another ID now: nothing of it is noted here
      if (!answer.ok) return { ok: false, failure: answer.failure, view: view(ctx) };
      store.update(ctx.profileId, (current) => { current.thanks = name ? { name } : null; if (!current.notesSeen.includes(request.noteId)) { current.notesSeen.push(request.noteId); pointsTold(current, request.noteId); } return current; });
      if (answer.json.state && apply(ctx.profileId, answer.json.state).ok) maybeGrant(ctx.profileId, session);
      tell(ctx.profileId);
      return { ok: true, view: view(ctx) };
    },
    /** A note the person has read and closed: it stops showing here and (best effort) stops being sent. */
    /** The new-tab page's aura tip (founder's notes 17 Nov, A4) was shown and closed: the aura it stood for is done, as the layer's own end marks it (the ring, then the quiet dot). Only the aura this profile owes counts. */
    auraTip: (ctx, request) => {
      str(request.id, 'Id', 40);
      if (!eligible(ctx)) return { done: false };
      const owed = api.auraPending(ctx.profileId);
      const owedTotal = totalOf(owed);
      if (!owed || (owed !== request.id && !(owedTotal && totalOf(request.id)?.kind === owedTotal.kind))) return { done: false };   // a total that grew while the bubble was up is still the same kind of bubble
      api.auraDone(ctx.profileId, owedTotal ? request.id : owed);
      return { done: true };
    },
    noteSeen: async (ctx, request) => {
      if (!eligible(ctx)) return { ok: false };
      const id = str(request.id, 'Note', 64);
      store.update(ctx.profileId, (current) => { if (!current.notesSeen.includes(id)) { current.notesSeen.push(id); pointsTold(current, id); } return current; });
      const session = sessionFor(ctx);
      if (available() && store.read(ctx.profileId).engaged && routed(session) && !stopped) void client.seen(ctx.profileId, [id], session);
      tell(ctx.profileId);
      return { ok: true, view: view(ctx) };
    },
    setOff: (ctx, request) => {
      if (!eligible(ctx)) return { ok: false };
      ensureProfile(ctx.profileId);
      store.update(ctx.profileId, (current) => { current.off = request.off === true; if (current.off) current.dot = false; return current; });
      tell(ctx.profileId);
      return { ok: true, view: view(ctx) };
    },
    /** "Delete my contributor data" (Beta 14, co-founder B5, 17 Nov): the points, the rank, the report list and the record on our side go; the KEY AND THE INSIDER CERTIFICATE STAY, because the key is also the profile's Insider ID
     * (one key pair per profile): deleting it took the Insider number with it, unannounced. Only a key that cannot be read has no ID to keep, so that one is still replaced (it is how a person gets out of an unreadable key). */
    deleteData: async (ctx) => {
      if (!eligible(ctx)) return { ok: false };
      const local = store.read(ctx.profileId);
      const keyReadable = keyring.peek(ctx.profileId).state === 'ready';
      if (local.engaged && keyReadable) {
        const session = sessionFor(ctx);
        if (!available() || !routed(session)) return { ok: false, failure: 'offline', view: view(ctx) };
        const mine = generationOf(ctx.profileId), answer = await client.deleteData(ctx.profileId, session);
        if (answer.ok && generationOf(ctx.profileId) !== mine) return { ok: true, view: view(ctx) }; // deleted there; the ID here is another one by now and keeps what it has
        if (!answer.ok) return { ok: false, failure: answer.failure, view: view(ctx) };
      }
      generation.set(ctx.profileId, generationOf(ctx.profileId) + 1);
      const keep = { earlyMember: local.earlyMember, earlyRelease: local.earlyRelease, off: local.off, played: local.aura.played };
      if (keyReadable) store.remove(ctx.profileId); // the key and the certificate stay: the Insider number is kept
      else { keyring.remove(ctx.profileId); store.remove(ctx.profileId); insider.forget(ctx.profileId); ensureProfile(ctx.profileId); } // a pass is tied to the key that is gone
      store.update(ctx.profileId, (current) => { current.earlyMember = keep.earlyMember; current.earlyRelease = keep.earlyRelease; current.off = keep.off; current.aura = { played: keep.played, pending: null }; return current; });
      tell(ctx.profileId);
      return { ok: true, view: view(ctx) };
    },
  };
  const WRITES = new Set(['thanks', 'noteSeen', 'setOff', 'deleteData', 'auraTip']); // what changes the profile's own record
  const ROUTES = {
    'feedback.state': 'state', 'feedback.rings': 'rings', 'feedback.opened': 'opened', 'feedback.refresh': 'refresh', 'feedback.preview': 'preview', 'feedback.attach': 'attach', 'feedback.pick': 'pick',
    'feedback.draft-file': 'draftFile', 'feedback.draft-remove': 'draftRemove', 'feedback.draft-clear': 'draftClear', 'feedback.send': 'send', 'feedback.thanks': 'thanks',
    'feedback.note-seen': 'noteSeen', 'feedback.set-off': 'setOff', 'feedback.delete-data': 'deleteData', 'feedback.aura-tip': 'auraTip', 'feedback.newtab': 'newtab',
  };
  /** Beta 14 AH: the Insider programme's requests (insider/insider-service.cjs handlers). Answers go back under `insider`, not `feedback`. */
  const INSIDER_ROUTES = {
    'insider.state': 'state', 'insider.opened': 'opened', 'insider.redeem': 'redeem', 'insider.invite': 'invite', 'insider.invites': 'invites', 'insider.channel': 'channel',
    'insider.offer': 'offer', 'insider.activate': 'activate', 'insider.decline': 'decline', 'insider.move-code': 'moveCode',
    'insider.reveal-seen': 'revealSeen', 'insider.welcome-claim': 'welcomeClaim', 'insider.welcome-step': 'welcomeStep', 'insider.welcome-done': 'welcomeDone', 'insider.reveal-claim': 'revealClaim', 'insider.reveal-release': 'revealRelease', 'insider.flow-set': 'flowSet', 'insider.flow-take': 'flowTake',
    'insider.onboard-claim': 'onboardClaim', 'insider.onboard-done': 'onboardDone',
  };
  // The activation sheet's requests carry NO token (main keeps it with the window's question, insider-service.cjs offer): the interface can only say Activate or Not now.
  const INSIDER_FIELDS = { state: [], opened: [], redeem: ['code'], invite: [], invites: [], channel: ['on'], offer: [], activate: [], decline: [], moveCode: [], revealSeen: [], welcomeClaim: [], welcomeStep: ['step'], welcomeDone: [], revealClaim: [], revealRelease: [], flowSet: ['flow'], flowTake: [], onboardClaim: [], onboardDone: [] };
  const FIELDS = {
    state: [], rings: [], opened: [], refresh: [], preview: ['kind', 'category', 'text', 'details'], attach: ['data'], pick: [], draftFile: ['id'], draftRemove: ['id'], draftClear: [],
    send: ['kind', 'category', 'text', 'details'], thanks: ['noteId', 'name'], noteSeen: ['id'], setOff: ['off'], deleteData: [], auraTip: ['id'], newtab: [],
  };
  async function handleInsider(route, request, ctx) {
    for (const key of Object.keys(request)) if (key !== 'type' && !INSIDER_FIELDS[route].includes(key)) fail('Unexpected feedback request field.');
    if (route === 'redeem') str(request.code, 'Code', 400);
    if (route === 'channel' && typeof request.on !== 'boolean') fail('Choose on or off.');
    if (route === 'welcomeStep') str(request.step, 'Step', 20);
    if (route === 'flowSet') str(request.flow, 'Flow', 20);
    const answer = await insider.handlers[route](ctx, request);
    // A new Insider by code or by the link's sheet: the reveal is its moment, so the "new rank" aura is not owed on top of it. The welcome's seal step is the Early Member mark's moment: its aura is not owed either.
    const played = (route === 'redeem' || route === 'activate') && answer?.result === 'ok' ? certifiedAuraOf(certifiedNumber(ctx.profileId)) : route === 'welcomeStep' && request.step === 'seal' ? 'earlyMember' : null;
    if (played && ctx.profileId && eligible(ctx)) { try { store.update(ctx.profileId, (current) => { if (!current.aura.played.includes(played)) current.aura.played.push(played); if (current.aura.pending === played) current.aura.pending = null; return current; }); } catch { /* the aura just plays */ } }
    return answer;
  }

  /** The interface's entry point. `ctx`: {profileId, private, tor, windowId, session}. Unknown types and extra fields are refused. */
  async function handle(request, ctx) {
    if (!request || typeof request !== 'object' || Array.isArray(request) || typeof request.type !== 'string') fail('Invalid feedback request.');
    // Automatic enrollment (first Insider build): the profile's first request of this run from an ordinary window asks for its number, quietly and without waiting for it.
    if (!stopped && ctx && eligible(ctx)) void insider.autoEnroll(ctx); // asks nothing unless main allowed it (allowEnroll) and the build has autoEnroll on
    if (request.type.startsWith('account.')) {
      const answer = await accounts.handle(request, ctx || {});
      // Signing out and deleting the account both end this profile's sync (the account service says `signedOut`): its timer, its switches and its local copies (base files) go with the session; the account's copies on the server are the account's.
      return { account: answer };
    }
    // Launch plan, sync: the same path as `account.*`; with sync off every answer is {available: false}, and the profile-id rule (the window's active profile) is the service's.
    if (request.type.startsWith('sync.')) return { sync: await syncEngine.handle(request, ctx || {}) };
    if (Object.hasOwn(INSIDER_ROUTES, request.type)) return { insider: await handleInsider(INSIDER_ROUTES[request.type], request, ctx || {}) };
    const route = Object.hasOwn(ROUTES, request.type) ? ROUTES[request.type] : null;
    if (!route) fail('Unknown feedback request.');
    for (const key of Object.keys(request)) if (key !== 'type' && !FIELDS[route].includes(key)) fail('Unexpected feedback request field.');
    if (route === 'preview' || route === 'send') {
      if (!KINDS.includes(request.kind)) fail('Choose a bug or an idea.');
      if (request.category !== undefined && request.category !== null && !CATEGORIES.includes(request.category)) fail('Unknown category.');
      if (request.text !== undefined) str(request.text, 'Text', 20000);
    }
    if (route === 'attach' && !(request.data instanceof ArrayBuffer || ArrayBuffer.isView(request.data))) fail('A file must be bytes.');
    if (route === 'thanks' && request.name !== null) str(request.name, 'Name', 80);
    if (route === 'setOff' && typeof request.off !== 'boolean') fail('Choose on or off.');
    if (WRITES.has(route) && eligible(ctx || {}) && !settleLeaving(ctx.profileId)) return { feedback: { ok: false, done: false, failure: 'nokey', view: view(ctx) } }; // what is here is the last account's and waits to go: nothing of it is changed, here or on the server
    return { feedback: await handlers[route](ctx || {}, request) };
  }

  /**
   * Beta 14 E2 + AH rule 9 + AM rule 4: the profile's ID (its key pair) and Insider certificate for the profile copy ("Move or copy this profile to another computer") and, later,
   * any sync. The copy carries the KEY ITSELF, re-encrypted inside its own end-to-end encryption; the operating system's protected file is never copied (it opens only here).
   */
  const IDENTITY_FORMAT = 'acira-identity', IDENTITY_MAX = 16 * 1024, ENCRYPTED = ['code', 'locked-file', 'account' /* round 4: the account's sync package, sealed end to end with the account's data key */], ASIDE_MAX = 4;
  /**
   * WHOSE THE IDENTITY ON A PROFILE IS, and the order its files are written in. Everything here asks `whose`.
   *   K <profile>.key.json          the identity on the profile IS this key, and the file says whose it is: `brought`, the account it came with, or nothing: the profile's own (contributor-key.cjs)
   *   S aside/<profile>.json        what is set aside, sealed: an item with a `userId` waits for that account (`over`: the key its person chose instead); one marked `own` is the profile's own and comes back when what took its place is gone
   *   A the account file            who is signed in (account-store.cjs)
   * 'none' no K | 'unreadable' K does not open | 'own' K, brought by nobody | 'account' K, and A is the account that brought it | 'nobody' K, and A is not that account: it has to go, and until it has it signs nothing, shows nothing and is
   * copied nowhere | 'unknown' K came with an account, and the system will not show just now who is signed in: nobody's too, until it does.
   * A K that is damaged for good (contributor-key.cjs `damaged`) makes room when something can take its place: the signed-in account's, or the profile's own from S. It is renamed, never deleted. With nothing to take its place it stays
   * 'unreadable', as ever, and the person decides ("Delete my contributor data").
   * COMING IN: finish a leaving first or refuse; then S (what is worth keeping), K, the certificate, the recognition. K and whose it is are one file, written in one step.
   * LEAVING: A, then S (unless the account is seen to hold it), certificate, recognition, K. Then the profile's own comes back from S; until that has worked the next use tries again (bringBack).
   * A cut anywhere may leave a spare copy or a 'nobody', never a brought identity as the profile's own, and never one that is in no file.
   */
  /** What a small JSON file holds: null when there is none (or it is damaged). A file the system will not show for a moment throws {code}: it is there, and what it says is not known. */
  const readSmall = (file) => { let text; try { text = fileSystem.readFileSync(file, 'utf8'); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; } try { return JSON.parse(text); } catch { return null; } };
  /** {kind, publicKey?, brought: the account that brought it or null}. */
  function whose(profileId) {
    const key = keyring.peek(profileId);
    if (key.state !== 'ready') return { kind: key.state === 'none' ? 'none' : 'unreadable', brought: null };
    const { publicKey, brought = null } = key;
    if (!brought) return { kind: 'own', publicKey, brought };
    const holder = accounts.holderOf(profileId);
    return { kind: holder.state === 'busy' ? 'unknown' : holder.state === 'ready' && holder.userId === brought ? 'account' : 'nobody', publicKey, brought };
  }
  /** Is what is here nobody's? It is used for nothing then. */
  const nobodys = (profileId) => ['nobody', 'unknown'].includes(whose(profileId).kind);
  /** Finishes a leaving that could not be finished: set aside for its own account first, then gone. True when nothing nobody's is on the profile (any more). Never throws. */
  function settleLeaving(profileId) {
    const { kind } = whose(profileId);
    if (kind === 'unknown') return false;
    try { return kind !== 'nobody' || identity.leave(profileId, { keep: true }); } catch { return false; }
  }
  /** Takes the identity's files away, the key last: true when all are gone. */
  function dropIdentity(profileId) {
    generation.set(profileId, generationOf(profileId) + 1);
    insider.forget(profileId); store.remove(profileId);
    if (insider.exists(profileId) || store.exists(profileId)) return false;
    keyring.remove(profileId);
    return keyring.peek(profileId).state === 'none';
  }
  const writeSmall = (file, value) => { fileSystem.mkdirSync(path.dirname(file), { recursive: true }); require('../atomic-file.cjs').writeFileAtomic(file, JSON.stringify(value), { mode: 0o600, fileSystem }); };
  /** Deletes a small file, tried a few times while the system holds it. True when it is gone. */
  const gone = (file) => { for (let tries = 0; tries < 3; tries++) { try { fileSystem.rmSync(file, { force: true, maxRetries: 2, retryDelay: 10 }); return true; } catch { /* once more */ } } return false; };
  const asideFile = (profileId) => { if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(String(profileId))) throw new Error('Unknown profile.'); return path.join(directory, 'aside', `${profileId}.json`); };
  /** The set-aside items. Throws when the system will not show the file for a moment: nothing may be written over it, and nobody told that nothing is there. */
  const asideItems = (profileId) => { const raw = readSmall(asideFile(profileId)); return raw && raw.v === 1 && Array.isArray(raw.items) ? raw.items.filter((item) => item && typeof item.sealed === 'string') : []; };
  const leftBy = new Map(); // profile id -> why its account left, until that is noted with what was set aside
  const writeAside = (profileId, items) => writeSmall(asideFile(profileId), { v: 1, items });
  const accountKeys = () => (accountOptions.keys === undefined ? keys : accountOptions.keys); // the account's own, stricter protected storage (no Linux basic_text / unknown backend)
  /** Puts an identity that was set aside back on the profile: the newest that `match`es and opens; the item then leaves the file. */
  function takeBack(profileId, match, account = null) {
    const items = asideItems(profileId);
    for (let at = items.length - 1; at >= 0; at--) {
      if (!match(items[at])) continue;
      let bytes = null;
      try { bytes = Buffer.from(accountKeys().unwrap(Buffer.from(items[at].sealed, 'base64'))); if (identity.import(profileId, bytes, { mode: 'new', account }).ok !== true) continue; } catch { continue; } finally { bytes?.fill(0); }
      const left = asideItems(profileId).filter((item) => !(item.publicKey === items[at].publicKey && item.userId === items[at].userId));
      try { writeAside(profileId, left); } catch { /* it is on the profile; the spare copy may stay */ }
      return true;
    }
    return false;
  }
  /** The profile's own identity comes back once the one it made room for is gone (or is made whole, when only its certificate could not be written). An ID the profile was given meanwhile and never used makes room again; when both were used, the
   *  one that is here stays and the other remains set aside. Whatever fails is tried again at the next use. */
  function bringBack(profileId) {
    try {
      if (keyring.peek(profileId).damaged && asideItems(profileId).some((item) => item.own === true)) replaceDamaged(profileId);
      const { kind, publicKey } = whose(profileId);
      if (kind !== 'none' && kind !== 'own') return;
      const lacksCard = kind === 'own' && !insider.storedCertificateOf(profileId), takes = kind === 'none' || !identity.facts(profileId).used;
      takeBack(profileId, (item) => item.own === true && (item.publicKey === publicKey ? lacksCard && item.hasCard === true : takes));
    } catch { /* the next use */ }
  }
  /** A damaged key file is put aside; what was kept here about its key (the certificate, the points) says nothing any more. False when it is still in the way. */
  function replaceDamaged(profileId) {
    if (!keyring.peek(profileId).damaged) return true;
    if (!keyring.putDamagedAside(profileId)) return false;
    onWarning('Contributor key: a damaged key file was put aside.');
    generation.set(profileId, generationOf(profileId) + 1);
    try { insider.keyChanged(profileId); oldKeysGone(profileId); } catch { /* the certificate names a key that is not here; the points come anew from the server */ }
    return true;
  }
  /** The points, reports and notes kept here are about the key that was here before: they go. */
  const oldKeysGone = (profileId) => store.update(profileId, (current) => Object.assign(blank(), { earlyMember: current.earlyMember, earlyRelease: current.earlyRelease, off: current.off, dot: current.dot, ringRank: current.ringRank, aura: current.aura }));
  /** A profile that is gone: all of its identity goes. */
  const identityGone = (profileId) => { dropIdentity(profileId); keyring.forgetDamaged(profileId); gone(asideFile(profileId)); };
  /** The profiles that have a file in the aside folder. */
  const asideOf = () => { try { return fileSystem.readdirSync(path.join(directory, 'aside')).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length)); } catch { return []; } };
  const identity = {
    /**
     * The bytes to put INSIDE the copy's encryption: UTF-8 JSON {format, v:1, key (the 32-byte seed, base64url), publicKey, createdAt, cert|null, recognition}. They hold the private
     * key. `destination` must be 'code' (the relay's end-to-end payload) or 'locked-file' (a password-locked profile file): anything else throws (code 'identity-needs-encryption'),
     * so the key never goes into a file without a password. null: a private profile, or no readable key (nothing to move).
     */
    export(profileId, { destination } = {}) {
      if (!ENCRYPTED.includes(destination)) throw Object.assign(new Error('The profile\'s ID key only travels inside an encrypted copy: by code, or in a password-locked file.'), { code: 'identity-needs-encryption' });
      if (!ordinary(profileId)) return null;
      const { kind } = whose(profileId);
      if (kind === 'unknown' || (kind === 'nobody' && destination !== 'account')) return null; // 'account': only to set it aside for its own (leave)
      const seed = keyring.exportSeed(profileId);
      if (!seed) return null;
      const local = store.read(profileId);
      return Buffer.from(JSON.stringify({
        format: IDENTITY_FORMAT, v: 1, key: seed.seed, publicKey: seed.publicKey, createdAt: seed.createdAt, cert: insider.storedCertificateOf(profileId) || null,
        recognition: { earlyMember: local.earlyMember, earlyRelease: local.earlyRelease, engaged: local.engaged, off: local.off, ringRank: local.ringRank, auraPlayed: [...local.aura.played], welcomeSeen: insider.welcomeSeen(profileId), insiderOnboardSeen: insider.onboardSeen(profileId) },
      }), 'utf8');
    },
    /**
     * Takes an ID brought by a copy into `profileId`. mode 'new' (a profile the copy just made): always adopted. mode 'current': adopted only when this profile's own ID was never
     * used (nothing reported or connected, no certificate), else {ok:false, reason:'own'} and nothing changes. The certificate is kept only when its sub is the brought key and it
     * verifies with a shipped kid ({certDropped:true} otherwise; the key is still adopted). The seed is wrapped under THIS computer's protected storage.
     * {ok:true, adopted:true, insider, number, certDropped} | {ok:false, reason:'format'|'private'|'own'}.
     */
    import(profileId, bytes, { mode = 'current', account = null } = {}) {
      if (!ordinary(profileId)) return { ok: false, reason: 'private' };
      let blob;
      try { const buffer = Buffer.from(bytes); if (buffer.length > IDENTITY_MAX) throw new Error('large'); blob = JSON.parse(buffer.toString('utf8')); } catch { return { ok: false, reason: 'format' }; }
      if (!blob || blob.format !== IDENTITY_FORMAT || blob.v !== 1 || typeof blob.key !== 'string' || typeof blob.publicKey !== 'string') return { ok: false, reason: 'format' };
      const seed = fromB64u(blob.key, 32);
      try { if (!seed || keyPairFromSeed(seed).publicKey !== blob.publicKey) return { ok: false, reason: 'format' }; } finally { seed?.fill(0); }
      if (!settleLeaving(profileId)) return { ok: false, reason: 'own' }; // the last account's still waits to go: nothing is put over it
      const here = whose(profileId), same = here.publicKey === blob.publicKey;
      if (here.kind === 'unknown' || (account && here.kind === 'unreadable')) return { ok: false, reason: 'own' }; // the system will not show the key, or who is signed in, just now: whose it is is not known, so it is not written over
      if (mode !== 'new' && !same && (here.kind === 'unreadable' || store.read(profileId).engaged || insider.certificateOf(profileId))) return { ok: false, reason: 'own' };
      if (!same) {
        if (keyring.adopt(profileId, { seed: blob.key, publicKey: blob.publicKey, createdAt: blob.createdAt, brought: account }) !== blob.publicKey) return { ok: false, reason: 'format' }; // not written: the old key is still there, with what it says of itself
        generation.set(profileId, generationOf(profileId) + 1);
        insider.keyChanged(profileId);
        oldKeysGone(profileId); // what the new one has comes from its own package and the server
      }
      const kept = blob.cert ? insider.adoptCertificate(profileId, blob.cert, blob.publicKey) : { kept: false, member: null };
      const r = blob.recognition && typeof blob.recognition === 'object' ? blob.recognition : {};
      store.update(profileId, (current) => {
        if (r.earlyMember === true) { // the coin keeps the older of the two releases
          current.earlyRelease = Math.min(markRelease(current) ?? Infinity, markRelease(r));
          current.earlyMember = true;
        }
        if (r.engaged === true) current.engaged = true;
        if (mode === 'new' && typeof r.off === 'boolean') current.off = r.off;
        if (typeof r.ringRank === 'string') current.ringRank = higherRank(current.ringRank, r.ringRank);
        for (const id of Array.isArray(r.auraPlayed) ? r.auraPlayed : []) if (typeof id === 'string' && !current.aura.played.includes(id)) current.aura.played.push(id);
        if (current.aura.pending && current.aura.played.includes(current.aura.pending)) current.aura.pending = null;
        return current;
      });
      if (r.welcomeSeen === true) insider.markWelcomeSeen(profileId);
      if (r.insiderOnboardSeen === true) insider.markOnboardSeen(profileId);
      tell(profileId);
      const mine = insider.member(profileId);
      return { ok: true, adopted: true, insider: Boolean(mine), number: mine ? mine.number : null, certDropped: Boolean(blob.cert) && !kept.kept };
    },
    /** Undo of a copy that adopted an ID: the key, the certificate and the local recognition copy go; a fresh ID is made the next time one is needed. */
    forget(profileId) {
      dropIdentity(profileId);
      tell(profileId);
    },
    /** The account (its user id) that brought the identity this profile holds; null when it is the profile's own; '?' when that cannot be told just now (which is no account's id, so it counts for nobody). */
    owner: (profileId) => { const here = whose(profileId); return here.kind === 'unknown' ? '?' : here.brought; },
    /** An account's identity can come: nothing nobody's is on the profile (any more; the last account's clean-up is finished here when it can be), and no damaged key is in the way. */
    clear(profileId) { if (!settleLeaving(profileId) || !replaceDamaged(profileId)) return false; ensureProfile(profileId); return true; },
    /** The account that brought this profile's identity is signed in here no more: it goes, and what the profile had of its own before comes back (else a fresh ID is made when one is needed). `keep`: the account is not known to hold it, so
     *  this may be the only copy: it is set aside first, sealed and noted as that account's (takeWaiting), where the next person on this profile can neither use it, show it, copy it nor move it. True when it went. `why`: 'deleted' or 'ended', when that was not the person's own doing here: they are told (putAway). */
    leave(profileId, { keep = false, why } = {}) {
      const { publicKey, brought: userId } = whose(profileId), off = store.read(profileId).off === true;
      if (!userId) return false;
      if (why) leftBy.set(profileId, why);
      if (keep) {
        const bytes = identity.export(profileId, { destination: 'account' }), hasCard = Boolean(bytes && JSON.parse(bytes.toString('utf8')).cert), { points } = identity.facts(profileId);
        // Set aside by an earlier try already, whole and still offered. (By then the certificate and the points here may be gone: they are never written over what was kept. One that was turned down once is wanted again: it was on the profile.)
        const there = asideItems(profileId).find((item) => item.publicKey === publicKey && item.userId === userId && (item.hasCard === true || !hasCard));
        if (!(there && !there.over && (there.points || 0) >= points) && (!bytes || identity.keepAside(profileId, bytes, { points: Math.max(points, there?.points || 0), hasCard, publicKey, userId }) !== true)) return false; // nothing is taken away that could not be kept
        const said = leftBy.get(profileId); // remembered for this run, should the leaving be finished later
        if (said) { writeAside(profileId, asideItems(profileId).map((item) => (item.publicKey === publicKey && item.userId === userId ? { ...item, why: said } : item))); leftBy.delete(profileId); }
      }
      if (!dropIdentity(profileId)) { tell(profileId); return false; } // the system holds a file of it: it is nobody's, and the next use or the next start tries again
      ensureProfile(profileId); // the profile's own comes back, else a fresh one is made
      if (off) { try { store.update(profileId, (current) => { current.off = true; current.dot = false; return current; }); } catch { /* the disk takes no writes */ } } // recognition that was switched off stays off
      tell(profileId);
      return true;
    },
    /** The account is gone for good (deleted by its owner here): what it brought is this profile's own from now on. */
    disown(profileId) { const kept = keyring.keep(profileId); tell(profileId); return kept; },
    /** Why a pass with a card was put away here without its person's doing, while they have not been told: 'deleted' | 'ended' | null. Then: they have been. */
    putAway(profileId) { try { return asideItems(profileId).reverse().find((item) => item.why && item.hasCard === true)?.why ?? null; } catch { return null; } },
    putAwaySeen(profileId, userId = null) { try { const items = asideItems(profileId), about = (item) => Boolean(item.why) && (!userId || item.userId === userId); if (items.some(about)) writeAside(profileId, items.map((item) => (about(item) ? { ...item, why: undefined } : item))); } catch { /* told once more another time */ } },
    /** Is anything set aside here that this account's person may be asked about: something of the account's, or a second one of the profile's own (see `waiting`)? */
    keeps: (profileId, userId) => asideItems(profileId).some((item) => item.userId === userId || item.own === true),
    /** What an account left behind here waits, set aside, for its person: the newest such identity {blob, points, hasCard, engaged}, or null. `held`: the key the account holds now, or null. Not one the account holds itself, not one that is whole
     *  on the profile, not one with nothing in it, and not one that was turned down for a key (`over`) that is still the account's or on the profile: when that is gone, the other is offered again. Throws when the file cannot be read just now.
     *  `own: true`: the profile's own, which waits beside ANOTHER one of its own (the account that had brought that one was deleted here, or an ID was used before this one could come back). While an account's is on the profile it is not offered: it
     *  comes back by itself when that leaves. */
    waiting(profileId, userId, { held = null } = {}) {
      const { kind, publicKey = null } = whose(profileId);
      for (const item of asideItems(profileId).reverse()) {
        const own = item.own === true && kind === 'own' && item.publicKey !== publicKey;
        if ((item.userId !== userId && !own) || item.publicKey === held || (item.over && (item.over === held || item.over === publicKey))) continue;
        if (item.publicKey === publicKey && (item.hasCard !== true || insider.storedCertificateOf(profileId))) continue;
        let bytes = null;
        try {
          bytes = Buffer.from(accountKeys().unwrap(Buffer.from(item.sealed, 'base64'))); const blob = JSON.parse(bytes.toString('utf8')), points = Number.isInteger(item.points) ? item.points : 0, engaged = blob.recognition?.engaged === true;
          if (item.hasCard === true || points > 0 || engaged) return { blob, points, hasCard: item.hasCard === true, engaged, own };
        } catch { /* the next one */ } finally { bytes?.fill(0); }
      }
      return null;
    },
    /** It goes back on the profile, as that account's, or as the profile's own when that is what it is. True when it is there. */
    takeWaiting: (profileId, userId, publicKey, { own = false } = {}) => takeBack(profileId, (item) => item.publicKey === publicKey && (own ? item.own === true : item.userId === userId), own ? null : userId),
    /** The person has chosen the identity `over` instead: this one stays set aside and is not offered while that one is there. */
    turnDown(profileId, userId, publicKey, over, { own = false } = {}) {
      writeAside(profileId, asideItems(profileId).map((item) => (item.publicKey === publicKey && (own ? item.own === true : item.userId === userId) ? { ...item, over } : item)));
    },
    /**
     * Round 4, sync (desktop/sync/sections/identity.cjs): what the one-time identity choice shows and needs, no secret: {used, engaged, hasCard, points} (engaged: it sent a report). `used` = this ID was ever used (it reported or connected something, it has a
     * certificate, or it has points): a computer whose ID was never used takes the account's silently.
     */
    facts(profileId) {
      const local = store.read(profileId), mine = insider.member(profileId), points = Number.isInteger(local.server?.points) && local.server.points > 0 ? local.server.points : 0;
      return { used: Boolean(local.engaged) || Boolean(insider.certificateOf(profileId)) || points > 0, engaged: Boolean(local.engaged), hasCard: Boolean(mine), points };
    },
    /**
     * The ID that the person did NOT keep when two were in play is set aside on this computer, never deleted (a later "combine my points" can use it). `bytes` is what export() gives (it holds the private key), so it is
     * written ONLY wrapped by the operating system's protected storage: without it nothing is written and this throws {code:'storage'}. At most four of those without a card that were turned down are kept (the oldest goes). Returns true when it was written.
     */
    keepAside(profileId, bytes, meta = {}) {
      if (!ordinary(profileId)) return false;
      const protect = accountKeys();
      if (!protect || !protect.available()) throw Object.assign(new Error('Protected storage is not available.'), { code: 'storage' });
      const text = (value) => (typeof value === 'string' && value ? value : undefined), publicKey = text(meta.publicKey), userId = text(meta.userId), over = text(meta.over);
      const list = asideItems(profileId).filter((item) => !(publicKey && item.publicKey === publicKey && item.userId === userId)); // the same one for the same owner is replaced
      list.push({ at: now(), ...(meta.own === true ? { own: true } : {}), points: Number.isInteger(meta.points) ? meta.points : 0, hasCard: meta.hasCard === true, publicKey, userId, over, sealed: Buffer.from(protect.wrap(Buffer.from(bytes))).toString('base64') });
      writeAside(profileId, list.filter((item, at) => at >= list.length - ASIDE_MAX || (item.userId && !item.over) || item.own === true || item.hasCard === true)); // never pushed out: one with a card, one that waits for its account, one of the profile's own
      return true;
    },
    /** What a preview or a proof may see (no secret): {publicKey, insider, number}. */
    peek(profileId) {
      const found = keyring.peek(profileId), mine = insider.member(profileId);
      return { publicKey: found.state === 'ready' ? found.publicKey : null, insider: Boolean(mine), number: mine ? mine.number : null };
    },
  };

  const api = {
    handle, view, available, ensureProfile, refresh, insider, identity, accounts, sync: syncEngine,
    /** A test profile only: which rank emblem the pictures show (null = the dots). Ignored outside a test profile. */
    setEmblem(name) { emblemChosen = name ?? null; },
    /** Every ordinary profile has its key and copy from the Beta 14 update on (nothing is sent). */
    ensureAll() { for (const profile of profiles()) if (!profile.private) { try { ensureProfile(profile.id); } catch (error) { onWarning(`Contributor key: ${error.message}`); } } },
    /** A profile was deleted: its key and its copy go with it. */
    profileRemoved(profileId) { try { accounts.forget(profileId); syncEngine.forget(profileId); identityGone(profileId); drafts.clear(); } catch (error) { onWarning(`Contributor key: ${error.message}`); } },
    /** Keys, copies, account files and sync files whose profile no longer exists (a removal that was cut off) go at start. */
    tidy() { if (!profiles().some((profile) => !profile.private)) return; /* the profile list is not known yet: nothing may be called leftover */ const live = new Set(profiles().filter((profile) => !profile.private).map((profile) => profile.id)); for (const id of new Set([...keyring.list(), ...store.list(), ...asideOf()])) if (!live.has(id)) identityGone(id); insider.tidy(live); for (const id of accounts.list()) if (!live.has(id)) accounts.forget(id); for (const id of syncEngine.list()) if (!live.has(id)) syncEngine.forget(id); /* an identity whose account has signed out and whose files the system would not let go then */ for (const id of live) { try { accounts.holderOf(id); /* a signed-out account file that was held then goes with the look at it */ settleLeaving(id); } catch (error) { onWarning(`Contributor key: ${error.message}`); } } },
    /** The aura a profile still owes (its id: 'earlyMember' or 'rank:<rank>'), or null; and that it was shown. */
    auraPending(profileId) { try { const local = localOf(profileId); return local.off ? null : (auraOwed(local, insider.isInsider(profileId)) ?? pendingTotal(local)); } catch { return null; } }, // a certificate holder is owed the Founding aura, never the Early Member one; the Insider aura no longer exists
    /** The aura closed as a ring: the resting ring appears now, under the layer's own identical one (the layer fades a moment later). The aura itself is marked done at its end. */
    auraRing(profileId, id) {
      if (typeof id !== 'string' || !id.startsWith('rank:') || nobodys(profileId)) return;
      store.update(profileId, (current) => { current.ringRank = id.slice(5); return current; });
      tell(profileId);
    },
    auraDone(profileId, id) {
      if (nobodys(profileId)) return;
      // 14.9: notes left the profile menu; a friend who joined is told by its own bubble only, so once that bubble is done its notes are seen (here and, best effort, on the server)
      if (typeof id === 'string' && INVITE_ID.test(id)) {
        let ids = [];
        store.update(profileId, (current) => { ids = (current.server?.notes || []).filter((note) => note.kind === 'invited' && !current.notesSeen.includes(note.id)).map((note) => note.id); current.notesSeen.push(...ids); return current; });
        try { const session = getSession(profileId); if (ids.length && available() && store.read(profileId).engaged && routed(session) && !stopped) void client.seen(profileId, ids, session).catch(() => {}); } catch { /* seen here; the server stops sending it at the next seen */ }
      }
      store.update(profileId, (current) => {
        if (id.startsWith('invite:')) { if (INVITE_ID.test(id)) current.inviteOwed = Math.max(0, current.inviteOwed - Math.min(Number(id.slice(7)), current.inviteOwed)); if (!current.off) current.dot = true; return current; }   // a friend's bubble told the member; never more than what is owed
        if (id.startsWith('points:')) { if (POINTS_ID.test(id)) current.pointsOwed = Math.max(0, current.pointsOwed - Math.min(Number(id.slice(7)), current.pointsOwed)); if (!current.off) current.dot = true; return current; }   // never more than what is owed, and never an addition   // the bubble told the member what it said; points that arrived while it was up stay for the next one
        if (!current.aura.played.includes(id)) current.aura.played.push(id);
        if (current.aura.pending === id) current.aura.pending = null;
        if (id.startsWith('rank:')) current.ringRank = id.slice(5);   // the ring appears now, identical to the one the aura closed as
        if (!current.off) current.dot = true;
        return current;
      });
      tell(profileId);
    },
    /** A test profile only (ACIRA_BROWSER_TEST_DATA): owe this profile the aura `id` again, as if it had never played, with no ring yet and no quiet dot (the pictures of the aura replay it). */
    qaOweAura(profileId, id) {
      if (!process.env.ACIRA_BROWSER_TEST_DATA || typeof id !== 'string') return false;
      store.update(profileId, (current) => { current.aura.played = current.aura.played.filter((item) => item !== id); current.aura.pending = id; current.ringRank = null; current.dot = false; return current; });
      tell(profileId);
      return true;
    },
    /** What the aura draws: the mark or the rank it is for (the colour is the rank's, set in one place in the interface). */
    peek(profileId) { return store.read(profileId); },
    /** The launch refresh (after a quiet delay) and a check every hour for a profile whose copy is a day old. */
    start() {
      stopped = false;
      const run = () => { for (const profile of profiles()) if (!profile.private) { const local = store.read(profile.id); if (local.engaged && now() - (local.server?.fetchedAt || 0) > DAY) void refresh(profile.id, getSession(profile.id)).catch(() => {}); } };
      launchTimer = setTimer(() => { launchTimer = null; for (const profile of profiles()) if (!profile.private && store.read(profile.id).engaged) void refresh(profile.id, getSession(profile.id)).catch(() => {}); }, LAUNCH_DELAY);
      tickTimer = setTimer(function again() { run(); tickTimer = setTimer(again, TICK); tickTimer.unref?.(); }, TICK);
      launchTimer.unref?.(); tickTimer.unref?.();
      insider.start();
      syncEngine.start();
    },
    /** A quit has begun: nothing new starts. */
    stop() { stopped = true; clearTimer(launchTimer); clearTimer(tickTimer); insider.stop(); accounts.stop(); syncEngine.stop(); drafts.clear(); },
    get stopped() { return stopped; },
  };
  return api;
}

module.exports = { createFeedbackService, beforeOne, LAUNCH_DELAY, DAY };
