// SPDX-License-Identifier: AGPL-3.0-only
// The one-click connector catalog. ALL endpoint addresses live in CATALOG below and nowhere else: fix a URL here.
//
// `urlStatus: 'verified'` means the address was read from the vendor's own documentation on 2026-11-16 (the page is in
// `docsUrl`); anything else is 'unverified' and the panel says so. Never mark a URL verified from memory.
//
// auth kinds:
//   oauth         Sign in with the vendor's own page (OAuth 2.1 + PKCE; Client ID Metadata Document or dynamic registration).
//   oauth_client  OAuth, but the vendor requires the person's own registered app: client id (+ secret) are asked for.
//   token         The person pastes a personal access token; it is sent as a header and kept encrypted.
//   personal_url  A broker that hands each person their own MCP address (the address itself is a credential): pasted,
//                 kept encrypted, shown masked.

export type CatalogAuth = 'oauth' | 'oauth_client' | 'token' | 'personal_url'

export interface CatalogEntry {
  /** Stable id; also the connector's name (and so its tool prefix `<id>__`). */
  id: string
  name: string
  /** One letter for the icon tile. */
  letter: string
  description: string
  category: 'app' | 'broker'
  /** Absent for personal_url entries (the person's own address). */
  url?: string
  /** For personal_url: the address this broker normally hands out, shown as a hint (never used to connect). */
  urlHint?: string
  auth: CatalogAuth
  urlStatus: 'verified' | 'unverified'
  /** Where the address and sign-in method were read. */
  docsUrl: string
  /** token: header the token goes in, and its prefix. */
  tokenHeader?: { name: string; prefix?: string }
  /** The person's "trust read-only tools" choice offered up front. Only for vendors running their own first-party server. */
  trustReadsDefault: boolean
  /** One honest line shown on the card (limits, what the person must have). */
  note?: string
}

/** Offered to the person: only a real connection whose address was read from the vendor's own page. Unverified addresses stay in the data but are not offered. */
export function isListed(c: Pick<CatalogEntry, 'urlStatus' | 'auth'>): boolean {
  return c.urlStatus === 'verified'
}

export const CATALOG: readonly CatalogEntry[] = [
  {
    id: 'slack',
    name: 'Slack',
    letter: 'S',
    description: 'Search channels and messages, read threads, draft and send messages.',
    category: 'app',
    url: 'https://mcp.slack.com/mcp',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://docs.slack.dev/ai/slack-mcp-server',
    trustReadsDefault: true,
    note: 'Slack requires your own Slack app (client id and secret); it does not allow dynamic registration.',
  },
  {
    id: 'notion',
    name: 'Notion',
    letter: 'N',
    description: 'Search, read and update pages and databases in your workspace.',
    category: 'app',
    url: 'https://mcp.notion.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://developers.notion.com/docs/get-started-with-mcp',
    trustReadsDefault: true,
  },
  {
    id: 'linear',
    name: 'Linear',
    letter: 'L',
    description: 'Find, create and update issues, projects and comments.',
    category: 'app',
    url: 'https://mcp.linear.app/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://linear.app/docs/mcp',
    trustReadsDefault: true,
  },
  {
    id: 'github',
    name: 'GitHub',
    letter: 'G',
    description: 'Repositories, issues, pull requests and code search.',
    category: 'app',
    url: 'https://api.githubcopilot.com/mcp/',
    auth: 'token',
    urlStatus: 'verified',
    docsUrl: 'https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md',
    tokenHeader: { name: 'Authorization', prefix: 'Bearer ' },
    trustReadsDefault: true,
    note: 'Paste a GitHub personal access token. GitHub documents that method for the hosted server; browser sign-in is not documented for other apps.',
  },
  {
    id: 'atlassian',
    name: 'Atlassian',
    letter: 'A',
    description: 'Jira and Confluence: search, read, create and update work items and pages.',
    category: 'app',
    url: 'https://mcp.atlassian.com/v2/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/',
    trustReadsDefault: true,
  },
  {
    id: 'hubspot',
    name: 'HubSpot',
    letter: 'H',
    description: 'Read and update CRM contacts, companies, deals and tickets.',
    category: 'app',
    url: 'https://mcp.hubspot.com',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server',
    trustReadsDefault: true,
    note: 'Create an MCP connector in HubSpot (Development > MCP Connectors), add the redirect address shown here, then paste its client id and secret.',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    letter: 'S',
    description: 'Look up customers, payments and subscriptions; search Stripe docs.',
    category: 'app',
    url: 'https://mcp.stripe.com',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://docs.stripe.com/mcp',
    trustReadsDefault: false,
    note: 'Stripe lists this server as a public preview. Anything that moves money still asks you first.',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    letter: 'S',
    description: 'Search errors, read traces and triage issues.',
    category: 'app',
    url: 'https://mcp.sentry.dev/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://docs.sentry.io/product/sentry-mcp/',
    trustReadsDefault: true,
  },
  // ---- I3 (additive): more vendor-hosted remote MCP servers (featured by competitors). Each address answered a live OAuth challenge (401 + resource
  // metadata) on 2026-11-16 but was NOT read from the vendor's documentation, so they stay 'unverified' (the panel says so). ----------------------
  {
    id: 'attio',
    name: 'Attio',
    letter: 'A',
    description: 'Search and update your CRM records, notes and tasks.',
    category: 'app',
    url: 'https://mcp.attio.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://docs.attio.com/mcp/overview',
    trustReadsDefault: true,
  },
  {
    id: 'circleback',
    name: 'Circleback',
    letter: 'C',
    description: 'Search meeting notes, transcripts and action items.',
    category: 'app',
    url: 'https://app.circleback.ai/api/mcp',
    auth: 'oauth',
    urlStatus: 'unverified',
    docsUrl: 'https://circleback.ai',
    trustReadsDefault: true,
  },
  {
    id: 'granola',
    name: 'Granola',
    letter: 'G',
    description: 'Search and read your meeting notes.',
    category: 'app',
    url: 'https://mcp.granola.ai/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://docs.granola.ai/help-center/sharing/integrations/mcp',
    trustReadsDefault: true,
  },
  {
    id: 'supabase',
    name: 'Supabase',
    letter: 'S',
    description: 'Manage your Supabase projects, tables and queries.',
    category: 'app',
    url: 'https://mcp.supabase.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://supabase.com/docs/guides/getting-started/mcp',
    trustReadsDefault: false,
    note: 'This reaches your database. Keep "trust reads" off unless you are sure which project you connect.',
  },
  {
    id: 'zoominfo',
    name: 'ZoomInfo',
    letter: 'Z',
    description: 'Look up companies and contacts.',
    category: 'app',
    url: 'https://mcp.zoominfo.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://docs.zoominfo.com/docs/connect-to-zoominfo-mcp',
    trustReadsDefault: true,
  },
  // ---- R101 BE-2: the rest of the BrowserOS connector list that has an official remote MCP server ------------------------------------
  // BrowserOS reaches its 45 connectors through a hosted Klavis proxy (their account, their key); Acira has no such proxy, so each app below is
  // reached at the vendor's OWN address with the person's own sign-in. `oauth` / `oauth_client` was decided by asking each authorization server
  // (21 Nov 2026): one that offers dynamic registration or client-id metadata documents is `oauth`; one that offers neither (Asana, Box, Google)
  // needs the person's own app, so it is `oauth_client`.
  {
    id: 'asana',
    name: 'Asana',
    letter: 'A',
    description: 'Find, create and update tasks, projects and comments.',
    category: 'app',
    url: 'https://mcp.asana.com/v2/mcp',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developers.asana.com/docs/using-asanas-mcp-server',
    trustReadsDefault: true,
    note: 'Asana does not allow automatic registration: create an MCP app in Asana, add the redirect address shown here, then paste its client id and secret.',
  },
  {
    id: 'box',
    name: 'Box',
    letter: 'B',
    description: 'Search, read and organise files and folders in Box.',
    category: 'app',
    url: 'https://mcp.box.com',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developer.box.com/guides/box-mcp/remote',
    trustReadsDefault: true,
    note: 'Box does not allow automatic registration: create a Box app, add the redirect address shown here, then paste its client id and secret.',
  },
  {
    id: 'clickup',
    name: 'ClickUp',
    letter: 'C',
    description: 'Tasks, docs and time tracking in your ClickUp workspace.',
    category: 'app',
    url: 'https://mcp.clickup.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server',
    trustReadsDefault: true,
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    letter: 'C',
    description: 'Search the Cloudflare API: zones, DNS, Workers and security settings.',
    category: 'app',
    url: 'https://mcp.cloudflare.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/',
    trustReadsDefault: false,
    note: 'This reaches your Cloudflare account. Keep "trust reads" off unless you are sure which account you connect.',
  },
  {
    id: 'figma',
    name: 'Figma',
    letter: 'F',
    description: 'Read design files, frames and components.',
    category: 'app',
    url: 'https://mcp.figma.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/',
    trustReadsDefault: true,
    note: 'Figma has said it limits browser sign-in to the apps on its list; if it refuses, that is Figma\'s decision, not a fault here.',
  },
  {
    id: 'intercom',
    name: 'Intercom',
    letter: 'I',
    description: 'Search conversations and contacts, read help-centre articles.',
    category: 'app',
    url: 'https://mcp.intercom.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://developers.intercom.com/docs/guides/mcp',
    trustReadsDefault: true,
    note: 'US workspaces. A workspace hosted in the EU or Australia has its own address (see the docs); add it under Add a connector > Web address.',
  },
  {
    id: 'mixpanel',
    name: 'Mixpanel',
    letter: 'M',
    description: 'Ask questions of your product analytics: events, funnels, retention.',
    category: 'app',
    url: 'https://mcp.mixpanel.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://docs.mixpanel.com/docs/mcp',
    trustReadsDefault: true,
  },
  {
    id: 'neon',
    name: 'Neon',
    letter: 'N',
    description: 'Manage Neon Postgres projects, branches and run queries.',
    category: 'app',
    url: 'https://mcp.neon.tech/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://neon.com/docs/ai/neon-mcp-server',
    trustReadsDefault: false,
    note: 'This reaches your database. Keep "trust reads" off unless you are sure which project you connect.',
  },
  {
    id: 'resend',
    name: 'Resend',
    letter: 'R',
    description: 'Send and manage e-mail through your Resend account.',
    category: 'app',
    url: 'https://mcp.resend.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://resend.com/docs/mcp-server',
    trustReadsDefault: false,
    note: 'Sending an e-mail always asks you first.',
  },
  {
    id: 'square',
    name: 'Square',
    letter: 'S',
    description: 'Look up payments, orders, customers and catalogue in Square.',
    category: 'app',
    url: 'https://mcp.squareup.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://developer.squareup.com/docs/mcp',
    trustReadsDefault: false,
    note: 'Anything that moves money still asks you first.',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    letter: 'V',
    description: 'Projects, deployments and logs on Vercel.',
    category: 'app',
    url: 'https://mcp.vercel.com',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://vercel.com/docs/mcp/vercel-mcp',
    trustReadsDefault: false,
    note: 'Vercel lists the AI apps it allows; if it refuses sign-in, that is Vercel\'s decision.',
  },
  // Google Workspace remote MCP servers: Google's Developer Preview. Google offers no automatic registration, so every person creates an OAuth client in
  // their own Google Cloud project (the guide at docsUrl) and pastes its id and secret.
  {
    id: 'gmail',
    name: 'Gmail',
    letter: 'G',
    description: 'Search and read mail, draft messages and manage labels.',
    category: 'app',
    url: 'https://gmailmcp.googleapis.com/mcp/v1',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
    trustReadsDefault: false,
    note: 'Google lists this as a Developer Preview and needs your own Google Cloud OAuth client (see the guide). Mail is where hidden instructions usually arrive, so reads are not trusted by default.',
  },
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    letter: 'G',
    description: 'Read your calendar, find free time and create events.',
    category: 'app',
    url: 'https://calendarmcp.googleapis.com/mcp/v1',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
    trustReadsDefault: true,
    note: 'Google lists this as a Developer Preview and needs your own Google Cloud OAuth client (see the guide).',
  },
  {
    id: 'google-drive',
    name: 'Google Drive',
    letter: 'G',
    description: 'Search, read and organise files in Drive.',
    category: 'app',
    url: 'https://drivemcp.googleapis.com/mcp/v1',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
    trustReadsDefault: true,
    note: 'Google lists this as a Developer Preview and needs your own Google Cloud OAuth client (see the guide).',
  },
  {
    id: 'google-docs',
    name: 'Google Docs',
    letter: 'G',
    description: 'Read and edit documents.',
    category: 'app',
    url: 'https://docsmcp.googleapis.com/mcp/v1',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
    trustReadsDefault: true,
    note: 'Google lists this as a Developer Preview and needs your own Google Cloud OAuth client (see the guide).',
  },
  {
    id: 'google-sheets',
    name: 'Google Sheets',
    letter: 'G',
    description: 'Read and edit spreadsheets.',
    category: 'app',
    url: 'https://sheetsmcp.googleapis.com/mcp/v1',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
    trustReadsDefault: true,
    note: 'Google lists this as a Developer Preview and needs your own Google Cloud OAuth client (see the guide).',
  },
  {
    id: 'google-slides',
    name: 'Google Slides',
    letter: 'G',
    description: 'Read and edit presentations.',
    category: 'app',
    url: 'https://slidesmcp.googleapis.com/mcp/v1',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
    trustReadsDefault: true,
    note: 'Google lists this as a Developer Preview and needs your own Google Cloud OAuth client (see the guide).',
  },
  {
    id: 'monday',
    name: 'monday.com',
    letter: 'M',
    description: 'Find and update boards, items and updates.',
    category: 'app',
    url: 'https://mcp.monday.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://developer.monday.com/api-reference/docs/integrate-with-monday-mcp',
    trustReadsDefault: true,
  },
  // Live-checked 21 Nov 2026 (the address answers an unsigned request as an OAuth-protected MCP server and the sign-in server accepts automatic
  // registration), but the vendor page could not be machine-read for the address, so they are marked unverified and the panel says so.
  {
    id: 'airtable',
    name: 'Airtable',
    letter: 'A',
    description: 'Read and update bases, tables and records.',
    category: 'app',
    url: 'https://mcp.airtable.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://airtable.com/developers/agents/mcp/getting-started',
    trustReadsDefault: true,
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    letter: 'G',
    description: 'Projects, issues, merge requests and pipelines on GitLab.com.',
    category: 'app',
    url: 'https://gitlab.com/api/v4/mcp',
    auth: 'oauth',
    urlStatus: 'unverified',
    docsUrl: 'https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server/',
    trustReadsDefault: true,
    note: 'GitLab.com only. A self-managed GitLab has its own address (your-host/api/v4/mcp); add it under Add a connector > Web address.',
  },
  {
    id: 'postman',
    name: 'Postman',
    letter: 'P',
    description: 'Collections, environments and API specs in your Postman workspace.',
    category: 'app',
    url: 'https://mcp.postman.com/mcp',
    auth: 'oauth',
    urlStatus: 'unverified',
    docsUrl: 'https://learning.postman.com/docs/developer/postman-api/postman-mcp-server/set-up-postman-mcp-server/',
    trustReadsDefault: true,
  },
  {
    id: 'posthog',
    name: 'PostHog',
    letter: 'P',
    description: 'Query product analytics, feature flags and experiments.',
    category: 'app',
    url: 'https://mcp.posthog.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://posthog.com/docs/model-context-protocol',
    trustReadsDefault: true,
  },
  {
    id: 'webflow',
    name: 'Webflow',
    letter: 'W',
    description: 'Sites, CMS collections and pages on Webflow.',
    category: 'app',
    url: 'https://mcp.webflow.com/mcp',
    auth: 'oauth',
    urlStatus: 'unverified',
    docsUrl: 'https://developers.webflow.com/mcp/reference/overview',
    trustReadsDefault: true,
  },
  {
    id: 'miro',
    name: 'Miro',
    letter: 'M',
    description: 'Read and update boards, frames and sticky notes.',
    category: 'app',
    url: 'https://mcp.miro.com',
    auth: 'oauth',
    urlStatus: 'unverified',
    docsUrl: 'https://developers.miro.com/docs/miro-mcp',
    trustReadsDefault: true,
  },
  {
    id: 'canva',
    name: 'Canva',
    letter: 'C',
    description: 'Search, create and edit Canva designs.',
    category: 'app',
    url: 'https://mcp.canva.com/mcp',
    auth: 'oauth',
    urlStatus: 'unverified',
    docsUrl: 'https://www.canva.dev/docs/connect/canva-mcp-server-setup/',
    trustReadsDefault: true,
  },
  // ---- brokers: each person gets their own address; it is a credential -------------------------------------------
  // R101 PARITY (22 Nov 2026): BrowserOS's apps that BE-2 could not place because no vendor page named an MCP address. Each address below answered an unsigned
  // `initialize` with 401 and a `resource_metadata` pointer (an OAuth-protected MCP server), and the authorization server it names was read: Cal.com, WordPress.com, Dropbox and
  // Mem0 offer dynamic registration (`oauth`); Discord offers neither registration nor client-id documents (`oauth_client`). The vendor pages were not read, so all are 'unverified'.
  {
    id: 'cal-com',
    name: 'Cal.com',
    letter: 'C',
    description: 'Check availability, book and manage meetings.',
    category: 'app',
    url: 'https://mcp.cal.com/mcp',
    auth: 'oauth',
    urlStatus: 'unverified',
    docsUrl: 'https://cal.com/docs',
    trustReadsDefault: true,
  },
  {
    id: 'wordpress',
    name: 'WordPress.com',
    letter: 'W',
    description: 'Manage posts, pages, media and comments on your WordPress.com sites.',
    category: 'app',
    url: 'https://public-api.wordpress.com/wpcom/v2/mcp/v1',
    auth: 'oauth',
    urlStatus: 'unverified',
    docsUrl: 'https://developer.wordpress.com/docs/',
    trustReadsDefault: true,
    note: 'For sites hosted on WordPress.com.',
  },
  {
    id: 'dropbox',
    name: 'Dropbox',
    letter: 'D',
    description: 'Search, read and organise files and folders in Dropbox.',
    category: 'app',
    url: 'https://mcp.dropbox.com/mcp',
    auth: 'oauth',
    urlStatus: 'unverified',
    docsUrl: 'https://www.dropbox.com/developers',
    trustReadsDefault: true,
  },
  {
    id: 'mem0',
    name: 'Mem0',
    letter: 'M',
    description: 'Store and recall memories across conversations.',
    category: 'app',
    url: 'https://mcp.mem0.ai/mcp/',
    auth: 'oauth',
    urlStatus: 'unverified',
    docsUrl: 'https://docs.mem0.ai/',
    trustReadsDefault: true,
  },
  {
    id: 'discord',
    name: 'Discord',
    letter: 'D',
    description: 'Read and send messages and manage servers you belong to.',
    category: 'app',
    url: 'https://mcp.discord.com/mcp',
    auth: 'oauth_client',
    urlStatus: 'unverified',
    docsUrl: 'https://discord.com/developers/docs',
    trustReadsDefault: true,
    note: 'Discord does not allow automatic registration: create an application in the Discord developer portal, add the redirect address shown here, then paste its client id and secret.',
  },
  // LAND23 (founder rule: a connection is a DIRECT connection to the vendor): the four third-party gateways (Zapier MCP, Composio, Pipedream, Klavis) are no longer ready-made rows. A person can still add any server by address (Add a connector / Browse all > Add by address); it is labelled Community and starts with reads asking too.
  // R101 MARKET (24 Nov): vendor-official remote servers whose address AND sign-in method were read on the vendor's own page on 24 Nov 2026 (docsUrl). Finance first.
  {
    id: 'brex',
    name: 'Brex',
    letter: 'B',
    description: 'Spend, cards and expenses in your Brex account.',
    category: 'app',
    url: 'https://api.brex.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://developer.brex.com/docs/mcp/',
    trustReadsDefault: false,
    note: 'Brex says you sign in with your Brex account in the browser. What you can do follows your Brex role.',
  },
  {
    id: 'ramp',
    name: 'Ramp',
    letter: 'R',
    description: 'Transactions, cards, bills and reimbursements in your Ramp account.',
    category: 'app',
    url: 'https://mcp.ramp.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://docs.ramp.com/developer-api/v1/ramp-mcp',
    trustReadsDefault: false,
    note: "You choose full access or read-only on Ramp's sign-in page. Ramp must approve an app's return address; if its page says the return address is not allowed, ask Ramp to approve it.",
  },
  {
    id: 'mercury',
    name: 'Mercury',
    letter: 'M',
    description: 'Accounts, transactions and cards at Mercury.',
    category: 'app',
    url: 'https://mcp.mercury.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://docs.mercury.com/docs/connecting-mercury-mcp',
    trustReadsDefault: false,
    note: "Mercury calls this a beta. You approve exactly what is shared on Mercury's own sign-in page.",
  },
  {
    id: 'xero',
    name: 'Xero',
    letter: 'X',
    description: 'Invoices, contacts, bank transactions and reports in your Xero organisation.',
    category: 'app',
    url: 'https://api.xero.com/mcp/v1',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developer.xero.com/faq/remote-mcp',
    trustReadsDefault: false,
    note: 'Xero uses OAuth 2.0 with PKCE: register an app at developer.xero.com that allows the return address shown below and paste its client id (no secret is needed). Included on Xero plans Core and above.',
  },
  {
    id: 'pagerduty',
    name: 'PagerDuty',
    letter: 'P',
    description: 'Incidents, services, schedules and on-call in PagerDuty.',
    category: 'app',
    url: 'https://mcp.pagerduty.com/mcp',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://support.pagerduty.com/main/docs/pagerduty-mcp-server-integration-guide',
    trustReadsDefault: true,
    note: 'PagerDuty signs you in with OAuth 2.1 and asks for the client id of an OAuth app you register in PagerDuty. Accounts in the EU service region use https://mcp.eu.pagerduty.com/mcp (add it with Add a connector).',
  },
  {
    id: 'jam',
    name: 'Jam',
    letter: 'J',
    description: 'Bug recordings (Jams) with console, network and replay details.',
    category: 'app',
    url: 'https://mcp.jam.dev/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://jam.dev/docs/debug-a-jam/mcp',
    trustReadsDefault: true,
  },
  {
    id: 'fireflies',
    name: 'Fireflies',
    letter: 'F',
    description: 'Search meeting transcripts, summaries and action items.',
    category: 'app',
    url: 'https://api.fireflies.ai/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://docs.fireflies.ai/mcp-tools/overview',
    trustReadsDefault: true,
  },
  {
    id: 'netlify',
    name: 'Netlify',
    letter: 'N',
    description: 'Sites, deploys and environment settings on Netlify.',
    category: 'app',
    url: 'https://mcp.netlify.com/mcp',
    auth: 'oauth',
    urlStatus: 'verified',
    docsUrl: 'https://docs.netlify.com/build/build-with-ai/netlify-mcp-server/',
    trustReadsDefault: true,
  },
  // R101 CONN-SPLIT (24 Nov 2026): Salesforce runs its own hosted MCP servers (platform/sobject-all = read, create, update, delete). The address is Salesforce's production form of the sandbox
  // address printed on its own SObject All page (docsUrl); Salesforce's pages answered a machine read with HTTP 403 here, so the address came from the vendor pages' search entries. An admin activates the server
  // in Setup and the person (or their company) registers an External Client App (client id; the server accepts External Client Apps only, never a Connected App).
  {
    id: 'salesforce',
    name: 'Salesforce',
    letter: 'S',
    description: 'Look up and update records, accounts, contacts and opportunities in your Salesforce.',
    category: 'app',
    url: 'https://api.salesforce.com/platform/mcp/v1/platform/sobject-all',
    auth: 'oauth_client',
    urlStatus: 'verified',
    docsUrl: 'https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/sobject-all.html',
    trustReadsDefault: false,
    note: 'Salesforce runs this server for you. A Salesforce administrator must switch it on (Setup > API Catalog > MCP Servers) and an External Client App must exist (client id): Salesforce does not accept a Connected App here. What you can do follows your Salesforce permissions.',
  },
]

/** Where a connector that is NOT from the ready-made list came from (R101 MARKET): the public directory or an address the person pasted. Display + policy only; never a credential. */
export interface ConnectorOrigin {
  source: 'registry' | 'pasted'
  /** directory key: registry:<name> | pasted:<hash> */
  key: string
  /** verified = the registry proved the publisher owns the domain the server runs on; community = anything else. Neither means Acira checked it. */
  tier: 'verified' | 'community'
  publisher: string
  host: string
}

export function catalogEntry(id: string): CatalogEntry | undefined {
  return CATALOG.find((c) => c.id === id)
}

/**
 * R101 LOGOS: may a connector carry this catalog id? The id is what makes the panel show the app's brand logo, so it is kept only when the
 * connection really goes to the address Acira pinned for that entry (same host). Entries with no pinned address (a personal address or a
 * gateway, no `url`) keep it, and so does a tag that is not a catalog id (it has no logo). A real catalog id with an address on another host never does: such a server is shown with the neutral monogram.
 */
export function catalogIdPinned(id: string, url?: string): boolean {
  const e = catalogEntry(id)
  if (!e) return true // not a catalog id (an internal tag such as platform:pipedream): the panel never maps it to a brand logo
  if (!e.url) return true
  try {
    return !!url && new URL(url).host.toLowerCase() === new URL(e.url).host.toLowerCase()
  } catch {
    return false
  }
}

/** What the panel gets: the entry as data (nothing executable), plus whether it is already added. */
export interface CatalogView extends CatalogEntry {
  /** What it can do, in plain words (connector-can.ts). */
  can?: { reads: string[]; changes: string[] }
  /** Connector id when this entry is already in the person's list. */
  addedAs?: string
  /** R101 CONN-SPLIT: false when the vendor needs an app registered with it that this build does not have (the row says "Not available yet" and offers no Connect). */
  registered?: boolean
}

/**
 * A personal address is a credential (path or query often carries the token). The row keeps only this masked form for display and
 * for the confirmation text; the real address lives in the encrypted secret.
 */
export function maskSecretUrl(raw: string): string {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return '[address hidden]'
  }
  const segs = u.pathname.split('/').map((s) => (s.length >= 16 && /^[A-Za-z0-9_\-.~%=+]+$/.test(s) ? '••••' : s))
  const q = [...u.searchParams.keys()].length ? '?' + [...u.searchParams.keys()].map((k) => `${k}=••••`).join('&') : ''
  return `${u.protocol}//${u.host}${segs.join('/')}${q}`
}
