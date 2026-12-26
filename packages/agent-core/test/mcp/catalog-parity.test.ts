// SPDX-License-Identifier: AGPL-3.0-only
// R101 BE-2: the connector catalog against BrowserOS's 45 connectors (apps/server/src/api/services/klavis/catalog.ts). BrowserOS reaches them through a
// hosted Klavis proxy; Acira goes to each vendor's own MCP server. Every BrowserOS connector is either in the catalog with the vendor's address or
// named below with the reason it is not (no vendor server) and the broker that reaches it. The test also pins the auth style found by asking each
// authorization server (dynamic registration or client-id documents = `oauth`, neither = the person's own app = `oauth_client`).
import { describe, expect, it } from 'vitest'
import { CATALOG, catalogEntry } from '../../src/mcp/connector-catalog'

/** BrowserOS connector name -> the Acira catalog id, or the reason there is no vendor server (then the brokers zapier / composio / pipedream / klavis reach it). */
const BROWSEROS: Record<string, string | { noVendorServer: string }> = {
  Gmail: 'gmail',
  'Google Calendar': 'google-calendar',
  'Google Docs': 'google-docs',
  'Google Drive': 'google-drive',
  'Google Sheets': 'google-sheets',
  Slack: 'slack',
  LinkedIn: { noVendorServer: 'LinkedIn offers no public MCP server' },
  Notion: 'notion',
  Airtable: 'airtable',
  Confluence: 'atlassian',
  GitHub: 'github',
  GitLab: 'gitlab',
  Linear: 'linear',
  Jira: 'atlassian',
  Figma: 'figma',
  Salesforce: { noVendorServer: 'Salesforce hosted MCP is per-org and needs an admin to create the server' },
  ClickUp: 'clickup',
  Asana: 'asana',
  Monday: { noVendorServer: 'mcp.monday.com refused an unsigned request from a script (403), so its address could not be checked' },
  'Microsoft Teams': { noVendorServer: 'Microsoft 365 MCP servers need a tenant admin' },
  'Outlook Mail': { noVendorServer: 'Microsoft 365 MCP servers need a tenant admin' },
  'Outlook Calendar': { noVendorServer: 'Microsoft 365 MCP servers need a tenant admin' },
  Supabase: 'supabase',
  Vercel: 'vercel',
  Postman: 'postman',
  Stripe: 'stripe',
  Cloudflare: 'cloudflare',
  'Brave Search': { noVendorServer: 'Brave Search MCP is a local server run with an API key, not a hosted one' },
  Mem0: { noVendorServer: 'Mem0 MCP redirects to a per-user address' },
  Dropbox: { noVendorServer: 'mcp.dropbox.com answers, but no Dropbox page naming it could be read' },
  OneDrive: { noVendorServer: 'Microsoft 365 MCP servers need a tenant admin' },
  WordPress: { noVendorServer: 'WordPress MCP is a per-site plugin' },
  YouTube: { noVendorServer: 'YouTube offers no public MCP server' },
  Box: 'box',
  HubSpot: 'hubspot',
  PostHog: 'posthog',
  Mixpanel: 'mixpanel',
  Discord: { noVendorServer: 'Discord offers no official MCP server' },
  WhatsApp: { noVendorServer: 'WhatsApp offers no official MCP server' },
  Shopify: { noVendorServer: 'Shopify MCP is per store' },
  'Cal.com': { noVendorServer: 'mcp.cal.com answers but its documentation could not be read' },
  Resend: 'resend',
  'Google Forms': { noVendorServer: 'Google lists no Forms MCP server' },
  Zendesk: { noVendorServer: 'Zendesk MCP is per account' },
  Intercom: 'intercom',
}

describe('BrowserOS connector parity', () => {
  it('names all 45 BrowserOS connectors', () => {
    expect(Object.keys(BROWSEROS)).toHaveLength(45)
  })

  it('every BrowserOS connector that has a vendor server is in the catalog; the others say why and the brokers remain', () => {
    const missing: string[] = []
    for (const [name, v] of Object.entries(BROWSEROS)) {
      if (typeof v === 'string') {
        if (!catalogEntry(v)) missing.push(`${name} -> ${v}`)
      } else {
        expect(v.noVendorServer.length, name).toBeGreaterThan(15)
      }
    }
    expect(missing).toEqual([])
    // LAND23 (founder rule, a direct connection to the vendor): the third-party gateways are not ready-made rows at all
    for (const broker of ['zapier', 'composio', 'pipedream', 'klavis']) expect(catalogEntry(broker), broker).toBeUndefined()
  })

  it('the catalog grew from 17 to 41 entries, with unique ids and one vendor address each', () => {
    expect(CATALOG.length).toBeGreaterThanOrEqual(41)
    expect(new Set(CATALOG.map((c) => c.id)).size).toBe(CATALOG.length)
    const urls = CATALOG.filter((c) => c.url).map((c) => c.url!)
    expect(new Set(urls).size).toBe(urls.length)
  })

  it('the auth style follows what each authorization server offers: no automatic registration means the person\'s own app', () => {
    for (const id of ['asana', 'box', 'gmail', 'google-calendar', 'google-drive', 'google-docs', 'google-sheets', 'google-slides', 'slack', 'hubspot']) expect(catalogEntry(id)!.auth, id).toBe('oauth_client')
    for (const id of ['clickup', 'cloudflare', 'figma', 'intercom', 'mixpanel', 'neon', 'resend', 'square', 'vercel', 'airtable', 'gitlab', 'postman', 'posthog', 'webflow', 'miro', 'canva']) expect(catalogEntry(id)!.auth, id).toBe('oauth')
    // an oauth_client entry tells the person where the app is made
    for (const c of CATALOG.filter((x) => x.auth === 'oauth_client')) expect(c.note?.length ?? 0, c.id).toBeGreaterThan(30)
  })

  it('only vendors whose address was read from their own page are marked verified; the live-checked ones say so', () => {
    for (const id of ['asana', 'box', 'clickup', 'cloudflare', 'figma', 'intercom', 'mixpanel', 'neon', 'resend', 'square', 'vercel', 'gmail', 'airtable', 'posthog', 'supabase', 'monday']) expect(catalogEntry(id)!.urlStatus, id).toBe('verified')
    // 23 Nov: Airtable, PostHog, Supabase and monday.com were read from the vendors' own pages (R101 connectors); these stay unverified, so they are in the data but never offered (isListed)
    for (const id of ['gitlab', 'postman', 'webflow', 'miro', 'canva']) expect(catalogEntry(id)!.urlStatus, id).toBe('unverified')
  })

  it('apps that reach money, mail, infrastructure or a database do not start with "trust reads" on', () => {
    for (const id of ['gmail', 'cloudflare', 'neon', 'resend', 'square', 'vercel']) expect(catalogEntry(id)!.trustReadsDefault, id).toBe(false)
  })
})
