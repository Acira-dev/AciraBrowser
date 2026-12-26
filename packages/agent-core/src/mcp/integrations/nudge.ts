// SPDX-License-Identifier: AGPL-3.0-only
// Smart nudges: when a task names an app that is not connected ("check my Notion", "add this to my Google Calendar"), the chat gets ONE one-click Connect
// card for it, so the person can connect the app (a safer, faster route than the agent signing in through the website). OFFICE-A cause 1: the card is an OPTION, never a
// precondition: it is quiet, never blocks the task, and nothing the model is told (agent/prompt.ts CONNECTOR_LINE) says to stop for it. With the app not connected the agent works
// straight away in the person's own signed-in tab of the site; the card only offers the connector for next time. Rules:
//   - NEVER connects anything. The card is an event (`integration.nudge`); the click, in the panel, is the person's own decision and still shows the exact
//     address / opens the vendor's own sign-in page.
//   - At most once per app per chat (remembered in the store, so a restart does not repeat it), at most two cards per task, none for apps that are already
//     connected by any route (Google / Microsoft account, a catalog connector, Klavis, Pipedream), none for runs that are not the person's own tasks
//     (shares, schedules, external agents have no user message).
//   - Only the person's OWN words are read (the first user message of the run), only to match app names; nothing is sent anywhere.
// What it offers depends on what the app needs: Google / Microsoft services and catalog connectors that sign in with OAuth are one click; anything that needs a
// key, an app of your own, or a connector platform opens the right Settings section instead.

import type { RunEvent, Store } from '../../contracts'
import type { ConnectorManager } from '../client'
import { catalogEntry } from '../connector-catalog'
import type { RuntimePort } from '../ports'
import { taskText } from './answer'
import type { IntegrationsConfig } from './config'
import type { PlatformManager } from './platforms/manager'
import type { WorkspaceManager } from './workspace/manager'

type Route =
  | { kind: 'account'; provider: 'google' | 'microsoft'; service: string }
  | { kind: 'catalog'; catalogId: string }

/** How a rule recognises its app in the person's words (`test`, as on a RegExp). */
interface AppMatch {
  test(text: string): boolean
}

interface AppRule {
  id: string
  name: string
  match: AppMatch
  route: Route
}

/**
 * FIX19 (RULED 10 Dec 2026 by the team): a mention that is part of a web address or host name is a place to browse, not a request for the app's connector
 * ("open the README on github.com/psf/requests", "https://app.slack.com/...", "bob@gmail.com"). The rule is on the SHAPE of the token only (no list of sites, nothing per app): a run of
 * non-space characters that holds "://" or a dot-separated host (a letter or digit, a dot, then a name of two or more letters). Such a token is taken out of the words before an app is
 * looked for, so the app named AS an app in the same task ("create a GitHub issue ... see github.com/psf/requests") still counts. A name at the end of a sentence ("post it to Slack.") is
 * not a host: nothing follows its dot.
 */
const WEB_ADDRESS = /\S*(?::\/\/|[a-z0-9-]\.[a-z]{2,}(?![a-z0-9]))\S*/gi
export const withoutWebAddresses = (text: string): string => text.replace(WEB_ADDRESS, ' ')

const aboutApp = (re: RegExp): AppMatch => ({ test: (text) => re.test(withoutWebAddresses(text)) })

const w = (s: string): AppMatch => aboutApp(new RegExp(`(^|[^a-z0-9])(?:${s})($|[^a-z0-9])`, 'i'))

/**
 * Names that are also ordinary words (a notion, linear regression, cut me some slack, granola for breakfast) only count in an app-like context:
 * "<verb or preposition> [my|the|our] NAME" ("check my Notion", "post it in Slack", "open Linear") or "NAME <app thing>" ("Linear issues", "Slack channel").
 */
const ctx = (name: string): AppMatch =>
  aboutApp(
    new RegExp(
      `(^|[^a-z0-9])(?:(?:my|our|your|the|in|on|into|onto|to|from|via|using|use|open|check|update|create|add|post|ping|search|read|write|ask|send|message|dm|share|sync) +(?:(?:my|our|the|your) +)?${name}|${name} +(?:page|pages|workspace|database|db|doc|docs|board|boards|issue|issues|ticket|tickets|project|projects|channel|channels|message|messages|dm|dms|app|account|dashboard|payments?|customers?|invoices?|errors?|notes|meetings?|roadmap))($|[^a-z0-9])`,
      'i',
    ),
  )

/** Order matters only for the cap of two cards per task. Matching is on the person's words, whole words only. */
export const APP_RULES: readonly AppRule[] = [
  { id: 'gmail', name: 'Gmail', match: w('gmail|google mail'), route: { kind: 'account', provider: 'google', service: 'gmail' } },
  { id: 'google_calendar', name: 'Google Calendar', match: w('google calendar|gcal'), route: { kind: 'account', provider: 'google', service: 'calendar' } },
  { id: 'google_drive', name: 'Google Drive', match: w('google drive|gdrive'), route: { kind: 'account', provider: 'google', service: 'drive' } },
  { id: 'google_docs', name: 'Google Docs', match: w('google docs?|gdocs?'), route: { kind: 'account', provider: 'google', service: 'docs' } },
  { id: 'google_sheets', name: 'Google Sheets', match: w('google sheets?|gsheets?'), route: { kind: 'account', provider: 'google', service: 'sheets' } },
  { id: 'outlook', name: 'Outlook', match: w('outlook mail|outlook|office ?365 mail'), route: { kind: 'account', provider: 'microsoft', service: 'outlook' } },
  { id: 'outlook_calendar', name: 'Outlook Calendar', match: w('outlook calendar'), route: { kind: 'account', provider: 'microsoft', service: 'outlook_calendar' } },
  { id: 'onedrive', name: 'OneDrive', match: w('one ?drive'), route: { kind: 'account', provider: 'microsoft', service: 'onedrive' } },
  { id: 'notion', name: 'Notion', match: ctx('notion'), route: { kind: 'catalog', catalogId: 'notion' } },
  { id: 'linear', name: 'Linear', match: ctx('linear'), route: { kind: 'catalog', catalogId: 'linear' } },
  { id: 'slack', name: 'Slack', match: ctx('slack'), route: { kind: 'catalog', catalogId: 'slack' } },
  { id: 'github', name: 'GitHub', match: w('github'), route: { kind: 'catalog', catalogId: 'github' } },
  { id: 'atlassian', name: 'Jira / Confluence', match: w('jira|confluence'), route: { kind: 'catalog', catalogId: 'atlassian' } },
  { id: 'hubspot', name: 'HubSpot', match: w('hubspot'), route: { kind: 'catalog', catalogId: 'hubspot' } },
  { id: 'stripe', name: 'Stripe', match: ctx('stripe'), route: { kind: 'catalog', catalogId: 'stripe' } },
  { id: 'sentry', name: 'Sentry', match: ctx('sentry'), route: { kind: 'catalog', catalogId: 'sentry' } },
  { id: 'attio', name: 'Attio', match: w('attio'), route: { kind: 'catalog', catalogId: 'attio' } },
  { id: 'granola', name: 'Granola', match: ctx('granola'), route: { kind: 'catalog', catalogId: 'granola' } },
  { id: 'supabase', name: 'Supabase', match: w('supabase'), route: { kind: 'catalog', catalogId: 'supabase' } },
  { id: 'salesforce', name: 'Salesforce', match: w('salesforce'), route: { kind: 'catalog', catalogId: 'salesforce' } },
  { id: 'airtable', name: 'Airtable', match: w('airtable'), route: { kind: 'catalog', catalogId: 'airtable' } },
  { id: 'asana', name: 'Asana', match: w('asana'), route: { kind: 'catalog', catalogId: 'asana' } },
  { id: 'clickup', name: 'ClickUp', match: w('clickup'), route: { kind: 'catalog', catalogId: 'clickup' } },
  // FIX19: "monday.com" is itself a host name, so it is a place to browse like any other (see WEB_ADDRESS); the app is named as an app by its own nouns ("my Monday board"), never by a bare weekday ("meet me on Monday")
  { id: 'monday', name: 'Monday', match: w('monday +(?:boards?|workspaces?|dashboards?|account|app)'), route: { kind: 'catalog', catalogId: 'monday' } },
  { id: 'figma', name: 'Figma', match: w('figma'), route: { kind: 'catalog', catalogId: 'figma' } },
  { id: 'intercom', name: 'Intercom', match: w('intercom'), route: { kind: 'catalog', catalogId: 'intercom' } },
]

/** At most this many cards for one task (a task that names five apps gets the first two, not a wall of cards). */
export const MAX_PER_TASK = 2

type NudgeOffer = Omit<Extract<RunEvent, { type: 'integration.nudge' }>, 'type' | 'runId' | 'chatId' | 'seq' | 'at'>

interface NudgeRow {
  id: string
  kind: 'nudges'
  apps: string[]
}

export interface NudgeDeps {
  store: Store
  runtime: Pick<RuntimePort, 'onEvent' | 'emit'>
  workspace: WorkspaceManager
  platforms: PlatformManager
  connectors: ConnectorManager
  config: IntegrationsConfig
  /** A run that is not the person's own task (a share in progress). */
  isShareRun?: (runId: string) => boolean
  log?: (level: 'debug' | 'info' | 'warn' | 'error', message: string, fields?: Record<string, string | number | boolean>) => void
}

export class NudgeService {
  private unsubscribe: (() => void) | undefined
  private readonly seen = new Set<string>()

  constructor(private readonly deps: NudgeDeps) {}

  start(): void {
    this.unsubscribe?.()
    this.unsubscribe = this.deps.runtime.onEvent((e) => void this.onEvent(e).catch((err) => this.deps.log?.('warn', 'nudge failed', { error: err instanceof Error ? err.name : 'unknown' })))
  }

  dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
  }

  private async onEvent(e: RunEvent): Promise<void> {
    if (e.type !== 'run.state' || e.state !== 'running' || !e.runId || !e.chatId) return
    if (this.seen.has(e.runId)) return
    this.seen.add(e.runId)
    if (this.seen.size > 500) this.seen.clear()
    if (this.deps.isShareRun?.(e.runId)) return
    // the person's own words that started this run (a schedule, an external agent or a share has none)
    let text = taskText(this.deps.store, e.runId)
    if (!text) {
      await new Promise((r) => setTimeout(r, 60).unref?.())
      text = taskText(this.deps.store, e.runId)
    }
    if (!text) return
    this.nudge(e.runId, e.chatId, text)
  }

  /** Which apps does this text name that are not connected (and not yet offered in this chat). Pure given the stores; exported for tests. */
  missing(text: string, chatId: string): Array<{ rule: AppRule; offer: NudgeOffer }> {
    const done = new Set(this.row(chatId)?.apps ?? [])
    const out: Array<{ rule: AppRule; offer: NudgeOffer }> = []
    for (const rule of APP_RULES) {
      if (out.length >= MAX_PER_TASK) break
      if (done.has(rule.id) || !rule.match.test(text)) continue
      if (this.connected(rule)) continue
      out.push({ rule, offer: this.offer(rule) })
    }
    return out
  }

  private nudge(runId: string, chatId: string, text: string): void {
    const found = this.missing(text, chatId)
    if (found.length === 0) return
    for (const { offer } of found) this.deps.runtime.emit({ type: 'integration.nudge', runId, chatId, ...offer })
    const row = this.row(chatId) ?? { id: `nudges:${chatId}`, kind: 'nudges' as const, apps: [] }
    this.deps.store.repo<NudgeRow>('integrations').put({ ...row, apps: [...new Set([...row.apps, ...found.map((f) => f.rule.id)])].slice(-100) })
  }

  private row(chatId: string): NudgeRow | undefined {
    const r = this.deps.store.repo<NudgeRow>('integrations').get(`nudges:${chatId}`)
    return r && r.kind === 'nudges' ? r : undefined
  }

  /** Connected by ANY route: an account service, a catalog connector, Klavis, Pipedream. */
  private connected(rule: AppRule): boolean {
    const r = rule.route
    if (r.kind === 'account') {
      const v = this.deps.workspace.view(r.provider)
      return v.connected && v.services.some((s) => s.id === r.service && s.enabled)
    }
    const list = this.deps.connectors.list()
    if (r.kind === 'catalog') return list.some((c) => c.catalogId === r.catalogId)
    return false
  }

  private offer(rule: AppRule): NudgeOffer {
    const r = rule.route
    const base = { appId: rule.id, name: rule.name }
    if (r.kind === 'account') {
      const configured = r.provider === 'google' ? this.deps.config.google.configured : this.deps.config.microsoft.configured
      return configured
        ? { ...base, action: 'connect_account', provider: r.provider, service: r.service, section: 'integrations' }
        : { ...base, action: 'open_settings', provider: r.provider, section: 'integrations' }
    }
    if (r.kind === 'catalog') {
      const entry = catalogEntry(r.catalogId)
      if (entry && entry.auth === 'oauth' && entry.url) {
        let host = ''
        try {
          host = new URL(entry.url).host
        } catch {
          host = ''
        }
        return { ...base, action: 'connect_catalog', catalogId: r.catalogId, host, section: 'connectors' }
      }
      return { ...base, action: 'open_settings', catalogId: r.catalogId, section: 'connectors' }
    }
    return { ...base, action: 'open_settings', section: 'integrations' }
  }
}
