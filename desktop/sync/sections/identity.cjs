'use strict';
// Round 4, sync: the profile's identity (section `identity`): the anonymous key, the Insider certificate and the recognition (the same thing "Move with a code" carries as `payload.identity`, built and adopted by the
// feedback service: desktop/feedback/feedback-service.cjs `identity`, which the transfer feature's bridge, desktop/transfer/identity.cjs, describes). Plan 5.6. ONE item, {id: 'identity', blob, points, hasCard}: the blob
// holds the private key, so it travels only inside the section package sealed with the section key (the destination 'account' of the module's export) and is never written to a base file; the engine's identity round
// (sync-service.cjs identitySection) decides what happens:
//   * the account holds no identity yet: this computer's goes up;
//   * the same key: only the recognition and the certificate are merged (the module's own rule), nothing is chosen;
//   * another key, and this computer's was never used: the account's is adopted silently;
//   * another key, and one of the two sets has no points and never reported (14.11, dual boot): the other wins without asking, the empty one is kept aside on this computer;
//   * another key, and both have points or reports: nothing is sent until the person CHOOSES once (`sync.identity-choice {keep: 'mine'|'account'}`): the one that is not kept is set aside on this
//     computer, never deleted, and the server is never told which was chosen (it only holds the sealed package).
// THE FACE (the build after 14.11): beside the blob the item carries what the account looks like, {name, color?, avatar?, picture?}, sealed like the rest: the name and picture of the profile that last gave them. It is only ever
// WRITTEN to a profile that has no name of its own: one that still has the name Acira gave it, which is also how a profile made by a sign-in starts. It is never pushed onto a profile the person named, and two computers with different names never fight: this
// computer's face goes up when the account has none, or when the person changed it here since it was last looked at.
// READ-ONLY (sync-service.cjs pullIdentity): right after a sign-in this one package is read once, with the sync switch on or off, so the pass the account holds is there. Nothing is written in that round.
// No row and no switch: it runs whenever sync does (`hidden`). OFF behind IDENTITY_SYNC_ENABLED (sync-config.cjs; test variable ACIRA_SYNC_IDENTITY=1).
const { kindEnabled } = require('../sync-config.cjs');
const { profilePictureProblem } = require('../../profile-picture.cjs');
const { markRelease } = require('../../feedback/contributor-model.cjs');

const B64URL = /^[A-Za-z0-9_-]+$/;
/** Characters that hide in a name: control, zero-width, direction marks and isolates, separators. */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g;
/** The name a first profile has when nobody gave it one, in every language of the interface (`ntp.defaultName` of the catalogs; a test keeps the two together). The mark that a profile still wears it (`defaultName`) goes when the first setup
 *  ends, so the name itself is looked at: "Personal" from one computer must never replace a person's name on another. */
const DEFAULT_NAMES = new Set(['Personal', 'شخصي', 'Persönlich', 'Personnel', 'व्यक्तिगत', 'Personale', '個人用', '개인용', 'Pessoal', 'Личный', 'Kişisel', '个人']);
/** A face as it may be kept or shown, or null (also for a name nobody chose): a name of 1 to 40 characters; a #rrggbb colour, a one-letter avatar and a picture (a PNG, JPEG or WebP of at most 64 KB and 256 px, checked by its own header) only when they are right. */
function cleanFace(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string') return null;
  const name = [...raw.name.replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim()].slice(0, 40).join('').trim();
  if (!name || DEFAULT_NAMES.has(name)) return null;
  const avatar = typeof raw.avatar === 'string' && raw.avatar.length <= 16 && !raw.avatar.match(INVISIBLE) ? raw.avatar.trim() : '';
  return { name, ...(typeof raw.color === 'string' && /^#[\da-f]{6}$/i.test(raw.color) ? { color: raw.color } : {}), ...(avatar ? { avatar } : {}), ...(typeof raw.picture === 'string' && !profilePictureProblem(raw.picture) ? { picture: raw.picture } : {}) };
}
const count = (value) => (Number.isInteger(value) && value >= 0 && value <= 1e9 ? value : 0);

function createIdentitySection(deps) {
  const module_ = () => { const found = typeof deps.identity === 'function' ? deps.identity() : null; if (!found) throw Object.assign(new Error('identity: not available'), { code: 'not-available' }); return found; };
  /** The item as a package carries it, or null. The key pair's own checks are the module's (import verifies the seed against the public key). */
  const cleanItem = (raw) => {
    if (!raw || typeof raw !== 'object' || raw.id !== 'identity' || !raw.blob || typeof raw.blob !== 'object') return null;
    const blob = raw.blob;
    if (blob.format !== 'acira-identity' || blob.v !== 1 || typeof blob.key !== 'string' || typeof blob.publicKey !== 'string' || !B64URL.test(blob.key) || !B64URL.test(blob.publicKey)) return null;
    const face = cleanFace(raw.face);
    return { id: 'identity', blob, points: count(raw.points), hasCard: raw.hasCard === true, ...(face ? { face } : {}) };
  };
  const profileOf = (profileId) => { try { return deps.getState().browserProfiles.find((profile) => profile.id === profileId && !profile.private) || null; } catch { return null; } }; // no window: nobody to ask
  /** Still the name Acira gave it (runtime/types.ts BrowserProfile.defaultName). */
  const unnamed = (profile) => Boolean(profile.defaultName) && profile.defaultName === profile.name;
  return {
    section: 'identity', title: 'Points, rank and card', available: true, quiet: true, applied: 'background', mode: 'identity', limit: 1, hidden: true,
    eligible: () => (typeof deps.kindEnabled === 'function' ? deps.kindEnabled('identity') === true : kindEnabled('identity')),
    cleanItem,
    /** This computer's identity as the item, or null (a private profile, or no readable key). */
    async exportOwn(profileId) {
      const bytes = module_().export(profileId, { destination: 'account' });
      if (!bytes) return null;
      let blob; try { blob = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { return null; }
      const facts = module_().facts(profileId);
      return cleanItem({ id: 'identity', blob, points: facts.points, hasCard: facts.hasCard });
    },
    /** What counts as "the same identity" for deciding whether to upload: the key, the certificate and the parts of the recognition that merge (not the on/off switch and not the points copy, which each computer keeps itself). */
    fingerprint(item) {
      const r = item.blob.recognition && typeof item.blob.recognition === 'object' ? item.blob.recognition : {};
      const release = markRelease(r); // named only when it is not the first one, so what was compared before still compares the same
      return { publicKey: item.blob.publicKey, cert: item.blob.cert || null, earlyMember: r.earlyMember === true, ...(release !== null && release !== 14 ? { earlyRelease: release } : {}), engaged: r.engaged === true, ringRank: typeof r.ringRank === 'string' ? r.ringRank : null, auraPlayed: Array.isArray(r.auraPlayed) ? [...r.auraPlayed].filter((id) => typeof id === 'string').sort() : [], welcomeSeen: r.welcomeSeen === true };
    },
    /** Hands the account's identity to the module: 'current' adopts only when this ID was never used (and merges recognition for the same key); 'new' always adopts (the person chose the account's). */
    async adopt(profileId, blob, { mode, account = null }) { return module_().import(profileId, Buffer.from(JSON.stringify(blob), 'utf8'), { mode, account }); }, // `account`: whose it is from now on
    /** The account that brought the identity this profile holds, or null when it is its own. When that cannot be told just now ('?') the round stops here and comes again: nothing may be set aside or replaced under a wrong name. */
    owner(profileId) { const own = module_(), found = typeof own.owner === 'function' ? own.owner(profileId) : null; if (found === '?') throw Object.assign(new Error('identity: not known whose it is'), { code: 'busy' }); return found; },
    /** This profile's own face, or null while it has none (a default name, a private profile, no window). */
    face(profileId) { const profile = profileOf(profileId); return profile && !unnamed(profile) ? cleanFace(profile) : null; },
    /** The account's face on a profile that has none of its own, silently. True when it was put on. */
    wear(profileId, face) {
      const profile = profileOf(profileId), clean = cleanFace(face);
      if (!profile || !clean || !unnamed(profile)) return false;
      const taken = new Set(deps.getState().browserProfiles.filter((item) => item.id !== profileId && !item.private).map((item) => String(item.name).toLocaleLowerCase()));
      let name = clean.name; for (let n = 2; taken.has(name.toLocaleLowerCase()) && n < 100; n++) name = `${[...clean.name].slice(0, 37).join('')} ${n}`;
      if (name !== profile.name) deps.dispatch({ type: 'browser.profile.rename', id: profileId, name, defaultName: true });
      const rest = { defaultName: null /* it is the person's name now */, ...(clean.color ? { color: clean.color } : {}), ...(clean.avatar ? { avatar: clean.avatar } : {}), ...(clean.picture && !profile.picture ? { picture: clean.picture } : {}) };
      deps.dispatch({ type: 'browser.profile.update', id: profileId, ...rest });
      return true;
    },
    facts: (profileId) => module_().facts(profileId),
    /** The suggestion of the sheet: the one with a card, then the one with more points (this computer's when equal). */
    suggest(me, account) { if (me.hasCard !== account.hasCard) return me.hasCard ? 'mine' : 'account'; return me.points >= account.points ? 'mine' : 'account'; },
    /** 14.11 (a dual boot: the fresh side redeemed its own Insider code, so its ID counted as used and the person had to find a choice): a set with no points that never reported is not worth a choice.
     *  'account' = take the account's, 'mine' = keep this computer's, null = ask. A card is never given up for a set without one. */
    autoKeep(me, account) {
      const empty = (side) => !(side.points > 0) && side.engaged !== true;
      if (empty(me) && !empty(account) && (account.hasCard || !me.hasCard)) return 'account';
      if (empty(account) && !empty(me) && (me.hasCard || !account.hasCard)) return 'mine';
      return null;
    },
    /** Nothing of an earlier account is in the way (feedback-service.cjs `whose`): its clean-up is finished here when it can be. */
    clear(profileId) { const own = module_(); return typeof own.clear === 'function' ? own.clear(profileId) : true; },
    publicKey: (profileId) => module_().peek?.(profileId)?.publicKey ?? null,
    /** Has this account anything set aside on this computer? What of it waits for it, given the key the account holds now (feedback-service.cjs identity.waiting): the item with `engaged`, or null. It goes back on the profile; or the person has
     *  chosen the identity `over` instead. */
    keeps(profileId, userId) { const own = module_(); return typeof own.keeps === 'function' && own.keeps(profileId, userId); },
    waiting(profileId, userId, held = null) { const found = module_().waiting(profileId, userId, { held }), item = found && cleanItem({ id: 'identity', ...found }); return item ? { ...item, engaged: found.engaged === true, own: found.own === true } : null; },
    takeWaiting: (profileId, userId, publicKey, own) => module_().takeWaiting(profileId, userId, publicKey, { own }),
    turnDown: (profileId, userId, publicKey, over, own) => module_().turnDown(profileId, userId, publicKey, over, { own }),
    /** Keeps an identity that is not (or no longer) the profile's on this computer, never deleted, wrapped by protected storage. `userId`: it is that account's and waits for it; none: it is the profile's own, and comes back when what takes its place is gone. `over`: the key chosen instead. */
    setAside(profileId, item, { userId = null, over = null } = {}) {
      const clean = cleanItem(item);
      if (!clean) return false;
      return module_().keepAside(profileId, Buffer.from(JSON.stringify(clean.blob), 'utf8'), { points: clean.points, hasCard: clean.hasCard, publicKey: clean.blob.publicKey, ...(userId ? { userId } : { own: true }), ...(over ? { over } : {}) });
    },
    /** Not used by the identity round; here so a first-choice count (never asked of a hidden kind) or a test can ask for it. */
    async read(profileId) { const own = await this.exportOwn(profileId); return own ? [{ id: 'identity' }] : []; },
  };
}

module.exports = { createIdentitySection, cleanFace, DEFAULT_NAMES };
