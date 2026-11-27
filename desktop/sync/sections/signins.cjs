'use strict';
// Round 4, sync: the "Sign back in" list (section `signins`), applied quietly. What the checklist keeps (desktop/signin/service.cjs): WHICH sites are on it, in order, and whether the person dismissed it:
//   {id: the site's id (a provider's name or "site:host"), position}     and one     {id: '~list', dismissed}
// No cookies, no cookie names, no sign-in baselines, no password and no "signed in here" marks: whether the person is signed in to a site is a fact about THIS computer's cookies, so each computer finds that out itself.
// The merge is the engine's by id; the list only grows (a row is never removed by the checklist), so a removal here is a removal of the profile's whole checklist. Reads and writes only through the checklist's own service
// (`deps.signin()`), never for a private or Tor profile. OFF behind SIGNINS_SYNC_ENABLED (sync-config.cjs; test variable ACIRA_SYNC_SIGNINS=1).
const { kindEnabled } = require('../sync-config.cjs');
const { ordinary, sorted } = require('./common.cjs');

function createSigninsSection(deps) {
  const service = () => { const found = typeof deps.signin === 'function' ? deps.signin() : null; if (!found) throw Object.assign(new Error('signins: not available'), { code: 'not-available' }); return found; };
  const check = (profileId) => { if (!ordinary(deps.getState(), profileId)) throw Object.assign(new Error('signins: not an ordinary profile'), { code: 'private' }); };
  return {
    section: 'signins', title: 'Sign back in list', available: true, quiet: true, applied: 'background', mode: 'merge', limit: 201,
    eligible: () => (typeof deps.kindEnabled === 'function' ? deps.kindEnabled('signins') === true : kindEnabled('signins')),
    async read(profileId) { check(profileId); return sorted(service().syncRead(profileId)); },
    async apply(profileId, plan) { check(profileId); return service().syncApply(profileId, plan); },
  };
}

module.exports = { createSigninsSection };
