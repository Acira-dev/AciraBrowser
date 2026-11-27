'use strict';
// Round 4, sync: the profile's identity (section `identity`): the anonymous key, the Insider certificate and the recognition (the same thing "Move with a code" carries as `payload.identity`, built and adopted by the
// feedback service: desktop/feedback/feedback-service.cjs `identity`, which the transfer feature's bridge, desktop/transfer/identity.cjs, describes). Plan 5.6. ONE item, {id: 'identity', blob, points, hasCard}: the blob
// holds the private key, so it travels only inside the section package sealed with the section key (the destination 'account' of the module's export) and is never written to a base file; the engine's identity round
// (sync-service.cjs identitySection) decides what happens:
//   * the account holds no identity yet: this computer's goes up;
//   * the same key: only the recognition and the certificate are merged (the module's own rule), nothing is chosen;
//   * another key, and this computer's was never used: the account's is adopted silently;
//   * another key, and this computer's already has points, reports or a card: nothing is sent until the person CHOOSES once (`sync.identity-choice {keep: 'mine'|'account'}`): the one that is not kept is set aside on this
//     computer, never deleted, and the server is never told which was chosen (it only holds the sealed package).
// No row and no switch: it runs whenever sync does (`hidden`). OFF behind IDENTITY_SYNC_ENABLED (sync-config.cjs; test variable ACIRA_SYNC_IDENTITY=1).
const { kindEnabled } = require('../sync-config.cjs');

const B64URL = /^[A-Za-z0-9_-]+$/;
const count = (value) => (Number.isInteger(value) && value >= 0 && value <= 1e9 ? value : 0);

function createIdentitySection(deps) {
  const module_ = () => { const found = typeof deps.identity === 'function' ? deps.identity() : null; if (!found) throw Object.assign(new Error('identity: not available'), { code: 'not-available' }); return found; };
  /** The item as a package carries it, or null. The key pair's own checks are the module's (import verifies the seed against the public key). */
  const cleanItem = (raw) => {
    if (!raw || typeof raw !== 'object' || raw.id !== 'identity' || !raw.blob || typeof raw.blob !== 'object') return null;
    const blob = raw.blob;
    if (blob.format !== 'acira-identity' || blob.v !== 1 || typeof blob.key !== 'string' || typeof blob.publicKey !== 'string' || !B64URL.test(blob.key) || !B64URL.test(blob.publicKey)) return null;
    return { id: 'identity', blob, points: count(raw.points), hasCard: raw.hasCard === true };
  };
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
      return { publicKey: item.blob.publicKey, cert: item.blob.cert || null, earlyMember: r.earlyMember === true, engaged: r.engaged === true, ringRank: typeof r.ringRank === 'string' ? r.ringRank : null, auraPlayed: Array.isArray(r.auraPlayed) ? [...r.auraPlayed].filter((id) => typeof id === 'string').sort() : [], welcomeSeen: r.welcomeSeen === true };
    },
    /** Hands the account's identity to the module: 'current' adopts only when this ID was never used (and merges recognition for the same key); 'new' always adopts (the person chose the account's). */
    async adopt(profileId, blob, { mode }) { return module_().import(profileId, Buffer.from(JSON.stringify(blob), 'utf8'), { mode }); },
    facts: (profileId) => module_().facts(profileId),
    /** The suggestion of the sheet: the one with a card, then the one with more points (this computer's when equal). */
    suggest(me, account) { if (me.hasCard !== account.hasCard) return me.hasCard ? 'mine' : 'account'; return me.points >= account.points ? 'mine' : 'account'; },
    /** Keeps the identity that was not chosen on this computer (never deleted), wrapped by protected storage. */
    setAside(profileId, item) {
      const clean = cleanItem(item);
      if (!clean) return false;
      return module_().keepAside(profileId, Buffer.from(JSON.stringify(clean.blob), 'utf8'), { points: clean.points, hasCard: clean.hasCard });
    },
    /** Not used by the identity round; here so a first-choice count (never asked of a hidden kind) or a test can ask for it. */
    async read(profileId) { const own = await this.exportOwn(profileId); return own ? [{ id: 'identity' }] : []; },
  };
}

module.exports = { createIdentitySection };
