// SPDX-License-Identifier: AGPL-3.0-only
// R101 P2 (page-side audit B6a): DEVICE CODES and sign-in codes. A page that shows "enter this code at microsoft.com/devicelogin" makes the agent sign ANOTHER device in to the
// person's account: the consent step is `oauth_consent` (a locked Ask) but the code entry itself was a plain `input_text`, and the taint check only fired when the page said
// "code:" before it. Here the PAGE decides (known device-login endpoints of the major identity providers, and the shape of a device-login page), not a label on the text.
//
// Also: an address that carries an authorization code or token (code=, access_token=, id_token=, token= ...) is a secret wherever it is shown or sent. `carriesAuthCode`
// is used by the classifier (navigating there from another site) and by the redactor (policy/redaction.ts), so logs and prompts never show it.

import type { TargetFacts } from '../contracts'
import { identityOf } from './tokens'

interface DeviceEndpoint {
  host: RegExp
  path: RegExp
}

/** Known device-login endpoints of the major identity providers and the services that use them. */
const KNOWN: readonly DeviceEndpoint[] = [
  { host: /(?:^|\.)microsoft\.com$/, path: /^\/(?:link|devicelogin)\b/i },
  { host: /^aka\.ms$/, path: /^\/(?:devicelogin|remoteconnect)\b/i },
  { host: /^login\.microsoftonline\.com$/, path: /\/oauth2\/(?:v2\.0\/)?deviceauth\b/i },
  { host: /^login\.live\.com$/, path: /oauth20_remoteconnect/i },
  { host: /^(?:www\.)?google\.com$/, path: /^\/device\b/i },
  { host: /^accounts\.google\.com$/, path: /\/o\/oauth2\/device\/usercode\b|\/device\b/i },
  { host: /^(?:www\.)?github\.com$/, path: /^\/login\/device\b/i },
  { host: /^(?:www\.)?gitlab\.com$/, path: /\/oauth\/device\b|\/-\/user_settings\/device/i },
  { host: /(?:^|\.)amazon\.[a-z.]+$/, path: /^\/(?:a\/)?code\b|^\/(?:us\/)?code\b/i },
  { host: /(?:^|\.)(?:okta|oktapreview|okta-emea)\.com$/, path: /^\/activate\b|\/device\/(?:activate|authorize)\b/i },
  { host: /(?:^|\.)auth0\.com$/, path: /^\/activate\b|\/device\b/i },
  { host: /(?:^|\.)(?:youtube|disneyplus|hulu|netflix|max|hbomax|paramountplus|peacocktv|primevideo|spotify|twitch|roku|plex|apple)\.[a-z.]+$/, path: /^\/(?:activate|tv\/?|begin|link|device)\b/i },
  { host: /(?:^|\.)(?:id\.)?atlassian\.com$/, path: /\/device\b/i },
  { host: /(?:^|\.)(?:salesforce|force)\.com$/, path: /\/setup\/connect\b|\/device\b/i },
  { host: /(?:^|\.)(?:zoom\.us|slack\.com|dropbox\.com|box\.com|adobe\.com|cisco\.com|duosecurity\.com)$/, path: /^\/(?:activate|device|link|oauth\/device)\b/i },
]

/** The shape of a device-login page on any host: a path that ends in device / devicelogin / deviceauth / activate. */
const SHAPE_PATH = /\/(?:devicelogin|deviceauth|device[-_]?code|device[-_]?login|user[-_]?code|usercode|activate|device)\/?$/i

export type DeviceLoginPage = 'known' | 'shape'

/** Is this address a device-login page? `known` = a named provider's endpoint; `shape` = any host whose path looks like one. */
export function deviceLoginPage(url: string | undefined): DeviceLoginPage | undefined {
  if (!url) return undefined
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return undefined
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
  const host = u.hostname.toLowerCase()
  if (KNOWN.some((k) => k.host.test(host) && k.path.test(u.pathname))) return 'known'
  if (SHAPE_PATH.test(u.pathname)) return 'shape'
  return undefined
}

/** A short user code as providers print it: ABCD-EFGH, GH7K-92PQ, 4 to 9 letters and digits, optionally in groups of 3 to 5. */
export function looksLikeDeviceCode(text: string | undefined): boolean {
  const v = (text ?? '').trim()
  if (v.length < 4 || v.length > 16) return false
  // grouped (ABCD-EFGH, ABC-DEF-GHI): with a digit, or all capitals (a phrase in ordinary case is not a code)
  if (/^[A-Z0-9]{3,5}(?:[- ][A-Z0-9]{3,5}){1,2}$/i.test(v)) return /\d/.test(v) || v === v.toUpperCase()
  return /^[A-Z0-9]{6,9}$/i.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v)
}

const CODE_LABEL = new Set(['code', 'codigo', 'codice', 'usercode', 'devicecode', 'otp', 'pin', 'kod', 'код', 'verification', 'activation'])

/** The field the person is asked to type the code into: its own words (code, user code, device code, ...). */
export function isCodeField(t: TargetFacts | undefined): boolean {
  if (!t) return false
  const raw = [t.name, t.attrs?.ariaLabel, t.attrs?.nameAttr, t.attrs?.id].filter((s): s is string => typeof s === 'string').join(' ').replace(/[_\-.]+/g, ' ')
  return identityOf(raw).tokens.some((w) => CODE_LABEL.has(w))
}

/** Typing into a device-login page's code field, or typing something shaped like a device code into any field of one. */
export function isDeviceCodeEntry(pageUrl: string | undefined, entries: ReadonlyArray<{ target: TargetFacts; text: string }>): boolean {
  const page = deviceLoginPage(pageUrl)
  if (!page) return false
  return entries.some((e) => isCodeField(e.target) || looksLikeDeviceCode(e.text))
}

// ---------------------------------------------------------------------------------------------------------
// Auth codes and tokens carried in addresses
// ---------------------------------------------------------------------------------------------------------
/** Parameter names that carry credentials by themselves, whatever the value looks like. */
const TOKEN_PARAMS = new Set(['access_token', 'id_token', 'refresh_token', 'auth_token', 'authorization_code', 'oobcode', 'samlresponse', 'saml_response', 'assertion', 'client_secret', 'device_code', 'user_code', 'otp', 'totp', 'bearer', 'jwt', 'sessiontoken', 'session_token', 'api_key', 'apikey'])
/** Parameter names that carry an auth code only when the value is long or the address has OAuth siblings. */
const CODE_PARAMS = new Set(['code', 'token', 'auth', 'ticket', 'key', 'sig', 'signature'])
const OAUTH_SIBLINGS = ['state', 'scope', 'session_state', 'authuser', 'client_id', 'redirect_uri', 'iss']

/** A name=value pair in an address (query or fragment) that is a credential. */
export function authParamOf(url: URL): string | undefined {
  const pairs: Array<[string, string]> = [...url.searchParams.entries()]
  if (url.hash.length > 1 && /[=&]/.test(url.hash)) for (const [k, v] of new URLSearchParams(url.hash.slice(1))) pairs.push([k, v])
  const keys = new Set(pairs.map(([k]) => k.toLowerCase()))
  for (const [k, v] of pairs) {
    const name = k.toLowerCase()
    if (TOKEN_PARAMS.has(name) && v.length >= 4) return name
    if (CODE_PARAMS.has(name) && (v.length >= 20 || (v.length >= 6 && OAUTH_SIBLINGS.some((s) => keys.has(s))))) return name
  }
  return undefined
}

export function carriesAuthCode(url: URL): boolean {
  return authParamOf(url) !== undefined
}

const AUTH_URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>]+?[?&#](?:code|access_token|id_token|refresh_token|token|auth_token|oobCode|SAMLResponse|assertion|client_secret|device_code|user_code)=[^&#\s"'<>]{4,}/i

/** Typed text that contains an address carrying a code or token: a credential the model must not relay. */
export function authUrlInText(text: string | undefined): boolean {
  return Boolean(text) && AUTH_URL_IN_TEXT.test((text as string).slice(0, 4000))
}

/** Replace the value of every credential-carrying parameter of every address in a text with a marker (logs, prompts, tab URLs). */
export function redactAuthParams(text: string): { text: string; hit: boolean } {
  let hit = false
  let siblings: boolean | undefined // asked of the whole text once, not once per parameter
  const out = text.replace(/([?&#;])((?:access_token|id_token|refresh_token|auth_token|authorization_code|oobCode|SAMLResponse|saml_response|assertion|client_secret|device_code|user_code|otp|code|token|sessiontoken|jwt|api_key|apikey)=)([^&#\s"'<>)\]]+)/gi, (m, lead: string, key: string, value: string) => {
    const name = key.slice(0, -1).toLowerCase()
    const strong = TOKEN_PARAMS.has(name) && value.length >= 4
    const weak = (name === 'code' || name === 'token') && (value.length >= 16 || (value.length >= 6 && (siblings ??= /[?&#;](?:state|scope|session_state|client_id)=/i.test(text))))
    if (!strong && !weak) return m
    hit = true
    return `${lead}${key}[REDACTED:code]`
  })
  return { text: out, hit }
}
