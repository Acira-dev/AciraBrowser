// SPDX-License-Identifier: AGPL-3.0-only
// OFFICE-A cause 4: "Continue with Google / Microsoft / Apple / GitHub" opens the identity provider's sign-in page in a POP-UP window. A pop-up a click of the AGENT opens toward one of these
// sign-in origins is part of the sign-in the person asked for: it opens as a tab the run follows (bound to the page that opened it) instead of waiting for a separate "this page opened a window"
// question. What stays asked is the consent itself: choosing an account and granting access are account actions (the oauth_consent / account_switch classes, floors, never grouped), decided on
// that page by the same rules as everywhere else; this list only answers "is this the provider's own sign-in page". Floors, the person's Block rules and the private-network lookup still win
// (the gate calls this only after them). Everything that is not on the list keeps today's rule. Pure data and one function; no network.

/** The sign-in origins (exact host; `pathPrefix` narrows a host that serves more than sign-in). */
const SIGN_IN_ORIGINS: ReadonlyArray<{ host: string; pathPrefix?: string }> = [
  { host: 'accounts.google.com' },
  { host: 'login.microsoftonline.com' },
  { host: 'appleid.apple.com' },
  { host: 'github.com', pathPrefix: '/login/oauth' },
]

/** True for an https address on one of the known identity providers' sign-in origins (no userinfo, no look-alike host). */
export function isIdentityProviderSignIn(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false
  const host = u.hostname.toLowerCase()
  return SIGN_IN_ORIGINS.some((o) => o.host === host && (!o.pathPrefix || u.pathname === o.pathPrefix || u.pathname.startsWith(`${o.pathPrefix}/`)))
}

/** The one decision the navigation gate takes from this file: a pop-up that the agent's OWN click opened (not a page script) toward an identity provider's sign-in page. */
export function followsAsSignInPopup(e: { kind: string; acting?: boolean; url: string }): boolean {
  return e.kind === 'popup' && e.acting === true && isIdentityProviderSignIn(e.url)
}
