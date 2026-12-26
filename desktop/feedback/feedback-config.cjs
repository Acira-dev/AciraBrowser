'use strict';
// Where the Beta 14 feedback messages go: Acira Cloud's `feedback` function (supabase-insider/): `report`, `contributor` and `delete_me`.
// The addresses are no longer constants: each is asked from the signed address list every time it is used (browser-services/endpoints.cjs; the built-in answer is Acira Cloud,
// packaging/endpoints.services.json). While one is empty the report pop-up's Send is not offered ("Reports are not available in this version") and no request is ever made; the marks,
// ranks and the viewer still show what is on the device. A test profile uses only addresses QA names itself
// (ACIRA_FEEDBACK_REPORT_ENDPOINT, ACIRA_FEEDBACK_CONTRIBUTOR_ENDPOINT, ACIRA_FEEDBACK_DELETE_ENDPOINT, ACIRA_FEEDBACK_DISCORD_INVITE). These are addresses, never keys.
// `discordInvite` is the public invitation to Acira's Discord ("Want to talk to us directly? Join our Discord."): built in, never in the list.
const endpoints = require('../browser-services/endpoints.cjs');

module.exports = {
  get reportEndpoint() { return endpoints.get('feedbackReport'); },
  get contributorEndpoint() { return endpoints.get('feedbackContributor'); },
  get deleteEndpoint() { return endpoints.get('feedbackDelete'); },
  discordInvite: 'https://discord.gg/EpBCE4vtzU',
};
