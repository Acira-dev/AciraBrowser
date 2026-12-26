// SPDX-License-Identifier: AGPL-3.0-only
// THE one place where founder-supplied integration credentials are named. Nothing secret is ever shipped in the app.
//
// APP SIDE (public values only; file `desktop/agent/integrations-config.json`, template `integrations-config.example.json`, or the
// environment for development / tests):
//   googleClientId / googleClientSecret   OAuth client of type "Desktop app" in the founder's Google Cloud project. Google documents that
//                                         the secret of an installed-app client is NOT confidential (it is still required at the token
//                                         endpoint), so it may sit here. Gmail/Calendar/Drive/Docs/Sheets scopes need the app verified by
//                                         Google before more than 100 test users can sign in.
//   microsoftClientId / microsoftTenant   Entra app registration, platform "Mobile and desktop applications", redirect `http://localhost`
//                                         (loopback), delegated Graph permissions (Mail.ReadWrite Mail.Send Calendars.ReadWrite Files.Read
//                                         offline_access). A public client has no secret.
// A person can also paste their OWN client id (and secret) in the panel: that wins over the founder's and never leaves the SecretBox.
//
// CLOUD SIDE (secrets; Acira Cloud function `connect-broker`, set with `supabase secrets set`, never in the app):
//   PIPEDREAM_CLIENT_ID, PIPEDREAM_CLIENT_SECRET, PIPEDREAM_PROJECT_ID, PIPEDREAM_ENVIRONMENT (development|production)
//   KLAVIS_API_KEY            (optional KLAVIS_API_BASE for the EU host)
//   (Composio has no managed mode: the MCP endpoint is authorised by the project key itself, so each person brings their own key.)
//
// CHANNELS need no founder credential: each person creates their own Telegram bot (BotFather), Slack app (Socket Mode) or Discord bot.

export interface IntegrationsFileConfig {
  googleClientId?: string
  googleClientSecret?: string
  microsoftClientId?: string
  microsoftTenant?: string
}

export interface OAuthClientConfig {
  clientId: string
  clientSecret?: string
  /** Where the id came from: the app's own config or something the person pasted. */
  source: 'app' | 'person'
}

export interface IntegrationsConfig {
  google: { configured: boolean; clientId: string; clientSecret?: string }
  microsoft: { configured: boolean; clientId: string; tenant: string }
}

export const GOOGLE_ID = /^[0-9]{6,}-[a-z0-9]{8,}\.apps\.googleusercontent\.com$/i
export const MICROSOFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TENANT = /^(common|organizations|consumers|[0-9a-f-]{36}|[a-z0-9.-]{3,80})$/i

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

export function loadIntegrationsConfig(env: Record<string, string | undefined> = {}, file: IntegrationsFileConfig | null | undefined = undefined): IntegrationsConfig {
  const f = file && typeof file === 'object' ? file : {}
  const gid = text(env.ACIRA_GOOGLE_CLIENT_ID) || text(f.googleClientId)
  const gsecret = text(env.ACIRA_GOOGLE_CLIENT_SECRET) || text(f.googleClientSecret)
  const mid = text(env.ACIRA_MICROSOFT_CLIENT_ID) || text(f.microsoftClientId)
  const mtenant = text(env.ACIRA_MICROSOFT_TENANT) || text(f.microsoftTenant) || 'common'
  const googleOk = GOOGLE_ID.test(gid)
  const microsoftOk = MICROSOFT_ID.test(mid) && TENANT.test(mtenant)
  return {
    google: { configured: googleOk, clientId: googleOk ? gid : '', ...(googleOk && gsecret ? { clientSecret: gsecret } : {}) },
    microsoft: { configured: microsoftOk, clientId: microsoftOk ? mid : '', tenant: microsoftOk ? mtenant : 'common' },
  }
}
