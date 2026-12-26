// SPDX-License-Identifier: AGPL-3.0-or-later
// Portions derived from BrowserOS (https://github.com/browseros-ai/BrowserOS), file
// packages/browseros-agent/apps/server/src/api/services/klavis/catalog.ts, Copyright 2025 BrowserOS, licensed AGPL-3.0-or-later.
// Modified for Acira: kept as plain data with a stable `id` (the Klavis server name is what the API takes), plus a category.
// See THIRD_PARTY_NOTICES.md.

export interface KlavisApp {
  /** The name the Klavis API takes (also what `oauthUrls` and `integrations` are keyed by). */
  name: string
  description: string
  category: 'mail' | 'docs' | 'chat' | 'dev' | 'pm' | 'crm' | 'files' | 'data' | 'other'
}

export const KLAVIS_APPS: readonly KlavisApp[] = [
  { name: 'Gmail', description: 'Send, read, and search emails', category: 'mail' },
  { name: 'Google Calendar', description: 'Create events, manage calendars', category: 'docs' },
  { name: 'Google Docs', description: 'Create and edit documents', category: 'docs' },
  { name: 'Google Drive', description: 'Upload, download, and manage files', category: 'files' },
  { name: 'Google Sheets', description: 'Create and edit spreadsheets', category: 'docs' },
  { name: 'Slack', description: 'Post messages, manage channels', category: 'chat' },
  { name: 'LinkedIn', description: 'Post updates, manage connections', category: 'chat' },
  { name: 'Notion', description: 'Create pages, manage databases', category: 'docs' },
  { name: 'Airtable', description: 'Manage bases, tables, and records', category: 'data' },
  { name: 'Confluence', description: 'Create and manage documentation', category: 'docs' },
  { name: 'GitHub', description: 'Manage repos, issues, pull requests', category: 'dev' },
  { name: 'GitLab', description: 'Manage repos, issues, merge requests', category: 'dev' },
  { name: 'Linear', description: 'Create issues, manage cycles', category: 'pm' },
  { name: 'Jira', description: 'Create issues, manage sprints', category: 'pm' },
  { name: 'Figma', description: 'Access and manage design files', category: 'files' },
  { name: 'Salesforce', description: 'Manage leads, contacts, opportunities', category: 'crm' },
  { name: 'ClickUp', description: 'Manage tasks, projects, and workflows', category: 'pm' },
  { name: 'Asana', description: 'Organize and track team projects', category: 'pm' },
  { name: 'Monday', description: 'Manage work and team collaboration', category: 'pm' },
  { name: 'Microsoft Teams', description: 'Chat, meet, and collaborate', category: 'chat' },
  { name: 'Outlook Mail', description: 'Send, read, and manage emails', category: 'mail' },
  { name: 'Outlook Calendar', description: 'Schedule meetings and events', category: 'docs' },
  { name: 'Supabase', description: 'Manage databases and backend services', category: 'dev' },
  { name: 'Vercel', description: 'Deploy and manage web applications', category: 'dev' },
  { name: 'Postman', description: 'Test and manage APIs', category: 'dev' },
  { name: 'Stripe', description: 'Manage payments and subscriptions', category: 'data' },
  { name: 'Cloudflare', description: 'Manage domains, DNS, and security', category: 'dev' },
  { name: 'Brave Search', description: 'Search the web privately', category: 'other' },
  { name: 'Mem0', description: 'Store and retrieve AI memory', category: 'other' },
  { name: 'Dropbox', description: 'Store and share files in the cloud', category: 'files' },
  { name: 'OneDrive', description: 'Store and sync files with Microsoft', category: 'files' },
  { name: 'WordPress', description: 'Manage websites and blog content', category: 'other' },
  { name: 'YouTube', description: 'Access video info and transcripts', category: 'other' },
  { name: 'Box', description: 'Manage and share enterprise files', category: 'files' },
  { name: 'HubSpot', description: 'Manage contacts, deals, and marketing', category: 'crm' },
  { name: 'PostHog', description: 'Query analytics, manage feature flags', category: 'data' },
  { name: 'Mixpanel', description: 'Analyze user behavior and metrics', category: 'data' },
  { name: 'Discord', description: 'Send messages and manage servers', category: 'chat' },
  { name: 'WhatsApp', description: 'Send messages and manage conversations', category: 'chat' },
  { name: 'Shopify', description: 'Manage products, orders, and store', category: 'crm' },
  { name: 'Cal.com', description: 'Schedule meetings and manage availability', category: 'docs' },
  { name: 'Resend', description: 'Send transactional and marketing emails', category: 'mail' },
  { name: 'Google Forms', description: 'Create and manage forms and surveys', category: 'docs' },
  { name: 'Zendesk', description: 'Manage support tickets and customers', category: 'crm' },
  { name: 'Intercom', description: 'Manage customer messaging and support', category: 'crm' },
]

const key = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

export function klavisApp(name: string): KlavisApp | undefined {
  const k = key(name)
  return KLAVIS_APPS.find((a) => key(a.name) === k)
}

/** The auth link Klavis returned for an app, matched ignoring case and punctuation ("Google Calendar" = "google_calendar"). */
export function authUrlFor(map: Record<string, string> | undefined, name: string): string | undefined {
  if (!map) return undefined
  if (map[name]) return map[name]
  const k = key(name)
  for (const [n, v] of Object.entries(map)) if (key(n) === k) return v
  return undefined
}
