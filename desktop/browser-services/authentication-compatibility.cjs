'use strict';

// Google Account pages must read the engine's real identity/fingerprint APIs.
// page-only identity/fingerprint wrappers disagree with unmodified web workers.
// This does not grant permissions, accept certificates or change session storage.
function googleAccountPage(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'accounts.google.com'
      && !url.username && !url.password;
  } catch { return false; }
}

// Google pages whose own calls carry Google's check of the page itself: AI Studio's script attaches a snapshot of the page (waa-pa.clients6.google.com)
// to its API key and project calls (ListCloudApiKeys, GenerateCloudApiKey, CreateCloudProject). A change a page script can see there (the language
// getters, the fingerprint wrappers, a value a worker reports differently) fails that check and Google refuses the call with 403: the API keys page
// stayed empty (tester report on 14.8). The page's own documents read the engine's values, as Google Account pages do. Only by the frame's own
// address, so a frame of another site inside it keeps its protection; exact hosts, https only.
const ATTESTED_PAGE_HOSTS = Object.freeze(['aistudio.google.com']);
function attestedGooglePage(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ATTESTED_PAGE_HOSTS.includes(url.hostname)
      && !url.username && !url.password;
  } catch { return false; }
}

function nativeAuthenticationContext(topUrl, frameUrl = topUrl) {
  return googleAccountPage(topUrl) || googleAccountPage(frameUrl) || attestedGooglePage(frameUrl);
}

module.exports = { googleAccountPage, attestedGooglePage, nativeAuthenticationContext, ATTESTED_PAGE_HOSTS };
