// SPDX-License-Identifier: AGPL-3.0-only
// What each ready-made connection can do, in plain words, grouped "reads" (looks, never changes anything) and "changes" (creates, edits, sends, deletes, pays).
// Shown on the connection's page BEFORE anything is connected; after connecting the page lists the server's own tools. Written from the vendors' own tool
// documentation (plain summaries, no tool ids). Data only: add a line here when a catalog entry is added (connector-catalog.ts).

export interface CanDo {
  reads: string[]
  changes: string[]
}

export const CAN: Readonly<Record<string, CanDo>> = {
  attio: { reads: ['Search records, notes and tasks', 'Read lists and comments'], changes: ['Create and update records', 'Add notes and tasks'] },
  granola: { reads: ['Search and read your meeting notes and transcripts'], changes: [] },
  zoominfo: { reads: ['Look up companies and contacts', 'Read company news and intent signals'], changes: [] },
  brex: { reads: ['Look up cards, transactions and expenses', 'Read budgets and receipts'], changes: ['Update expenses and receipts', 'Manage cards', 'Create transfers'] },
  ramp: { reads: ['Look up transactions, cards and bills', 'Read reimbursements and spend limits'], changes: ['Update transactions and memos', 'Approve or pay a bill', 'Manage cards'] },
  mercury: { reads: ['Look up accounts, balances and transactions', 'Read cards and statements'], changes: ['Request or send money', 'Manage cards'] },
  xero: { reads: ['Read invoices, contacts and bank transactions', 'Run reports'], changes: ['Create and update invoices and contacts', 'Record payments'] },
  pagerduty: { reads: ['Look up incidents, services and schedules', 'See who is on call'], changes: ['Acknowledge and resolve incidents', 'Create incidents and notes'] },
  jam: { reads: ['Read Jams: console, network and replay details'], changes: ["Comment on a Jam", "Change a Jam's title or status"] },
  fireflies: { reads: ['Search meeting transcripts and summaries', 'Read action items'], changes: ['Share a transcript by email', 'Update meeting details'] },
  salesforce: { reads: ['Look up accounts, contacts, opportunities and other records', 'Run queries and searches'], changes: ['Create and update records', 'Delete records'] },
  netlify: { reads: ['List sites, deploys and settings'], changes: ['Deploy a site', 'Change environment variables and settings'] },
  slack: { reads: ['Search messages and files', 'Read channels and threads', 'Look up people'], changes: ['Send a message', 'Reply in a thread', 'Create a draft or a canvas'] },
  notion: { reads: ['Search your workspace', 'Read pages and databases', 'Read comments'], changes: ['Create and edit pages', 'Add rows to a database', 'Add comments'] },
  linear: { reads: ['Find issues, projects and cycles', 'Read comments and documents'], changes: ['Create and update issues', 'Comment on issues', 'Change status or assignee'] },
  github: { reads: ['Browse repositories, issues and pull requests', 'Read code and commits', 'Check workflow runs'], changes: ['Create issues and pull requests', 'Comment and review', 'Push file changes', 'Merge a pull request'] },
  atlassian: { reads: ['Search Jira issues and Confluence pages', 'Read issues, pages and comments'], changes: ['Create and update Jira issues', 'Comment', 'Create and edit Confluence pages'] },
  hubspot: { reads: ['Search contacts, companies and deals', 'Read notes and tickets'], changes: ['Create and update contacts and deals', 'Log notes and tasks'] },
  stripe: { reads: ['Look up customers, payments and subscriptions', 'Search the Stripe docs'], changes: ['Create customers, invoices and payment links', 'Refund a payment', 'Cancel a subscription'] },
  sentry: { reads: ['Find issues and errors', 'Read stack traces and events', 'Look up releases'], changes: ['Update or resolve issues', 'Create projects and keys'] },
  supabase: { reads: ['List projects and tables', 'Read database schema and logs', 'Search the docs'], changes: ['Run changing SQL', 'Create projects and branches', 'Apply migrations'] },
  asana: { reads: ['Find tasks and projects', 'Read comments and status updates'], changes: ['Create and update tasks', 'Comment', 'Assign work'] },
  box: { reads: ['Search and read files and folders', 'Read file details and comments'], changes: ['Upload and move files', 'Create folders', 'Share a file'] },
  clickup: { reads: ['Find tasks, lists and docs', 'Read comments and time entries'], changes: ['Create and update tasks', 'Comment', 'Track time'] },
  cloudflare: { reads: ['Look up zones, records and analytics', 'Search the API docs'], changes: ['Change DNS records and rules', 'Deploy or edit Workers'] },
  figma: { reads: ['Read designs and components', 'Get design details and images'], changes: ['Write to a Figma file', 'Create a design from a page'] },
  intercom: { reads: ['Search conversations and contacts', 'Read articles'], changes: ['Reply to a conversation', 'Create and update contacts', 'Add notes'] },
  mixpanel: { reads: ['Run reports and queries', 'Read dashboards and events'], changes: ['Create reports and dashboards'] },
  neon: { reads: ['List projects and branches', 'Read tables and run reading queries'], changes: ['Create projects and branches', 'Run changing SQL', 'Apply migrations', 'Delete a project'] },
  resend: { reads: ['List emails, domains and contacts'], changes: ['Send an email', 'Manage domains, keys and contacts'] },
  square: { reads: ['Look up payments, orders and customers', 'Read the catalog'], changes: ['Create orders and invoices', 'Take or refund a payment', 'Update customers'] },
  vercel: { reads: ['List projects and deployments', 'Read build and runtime logs', 'Search the docs'], changes: ['Deploy a project', 'Manage domains and settings'] },
  gmail: { reads: ['Search and read mail', 'Read threads and labels'], changes: ['Write a draft', 'Apply labels', 'Send mail'] },
  'google-calendar': { reads: ['List and read events', 'Check when people are free'], changes: ['Create and change events', 'Invite people', 'Delete an event'] },
  'google-drive': { reads: ['Search files', 'Read file contents'], changes: ['Upload and create files', 'Share a file', 'Move to trash'] },
  'google-docs': { reads: ['Read documents'], changes: ['Create and edit documents'] },
  'google-sheets': { reads: ['Read spreadsheets and ranges'], changes: ['Create and edit spreadsheets'] },
  'google-slides': { reads: ['Read presentations'], changes: ['Create and edit presentations'] },
  airtable: { reads: ['List bases and tables', 'Search and read records'], changes: ['Create and update records', 'Create tables and fields'] },
  posthog: { reads: ['Query product analytics', 'Read flags, experiments and errors'], changes: ['Create and change feature flags', 'Create insights and annotations'] },
  monday: { reads: ['Find boards, items and updates', 'Read documents'], changes: ['Create and update items', 'Post updates', 'Create boards'] },
}
