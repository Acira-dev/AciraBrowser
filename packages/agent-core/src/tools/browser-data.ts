// SPDX-License-Identifier: AGPL-3.0-only
// history_search / bookmarks_search (AC-18): "find the article I read last week", "open my bookmark for the invoices portal". Read-only
// searches of the browser's own records for the run's HOME profile only (never another account, never a private / Tor profile: the host
// refuses those). They carry no tab; their results are the person's own browsing data but contain page titles and URLs that came from
// the web, so facts.untrusted makes the dispatcher envelope, scan and taint-record them like any other page-derived text.

import { z } from 'zod'
import { CdpToolError } from '../cdp/errors'
import type { ActionFacts, AciraTool, ToolContext } from '../contracts'
import { err, ok, toToolErr } from './common'

const LABEL = 'acira:browser-data'

let access: (() => boolean) | undefined

/**
 * The person's switch "Let the agent search my history and bookmarks" (Settings > Privacy, setting `agentBrowserData`, default ON).
 * Composition hook: `configureBrowserDataAccess(() => settings.get('agentBrowserData', true) !== false)`. OFF = the two tools are not
 * offered to the model (`enabled()` -> the registry hides them) and, defence in depth, a call that still arrives is refused.
 */
export function configureBrowserDataAccess(getter: (() => boolean) | undefined): void {
  access = getter
}

const allowed = (): boolean => {
  try {
    return access ? access() : true
  } catch {
    return true
  }
}

const OFF = 'The person turned off "Let the agent search my history and bookmarks" in Settings > Privacy, so this is not available.'

async function profileOf(ctx: ToolContext): Promise<string> {
  return ctx.homeProfileId ?? (await ctx.host.activeProfileId())
}

const clamp = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

function stamp(ms: number): string {
  const d = new Date(ms)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 16).replace('T', ' ')
}

const historySchema = z
  .object({
    query: z.string().max(200).default('').describe('Words to look for in the page title or address (all must match). Empty = the most recent pages.'),
    days: z.number().int().min(1).max(365).optional().describe('Only visits from the last N days.'),
    limit: z.number().int().min(1).max(50).optional().describe('How many results (default 20, max 50).'),
  })
  .strict()

export const historySearchTool: AciraTool<z.infer<typeof historySchema>> = {
  name: 'history_search',
  description:
    'Search the user\'s own browsing history (this account only): pages they visited, newest first, with title, URL and visit time. Use it for "find the article I read last week" or "that site I was on yesterday". Nothing is opened or changed; open a result with navigate or tabs.',
  inputSchema: historySchema,
  effect: 'read',
  enabled: allowed,
  async facts(ctx): Promise<ActionFacts> {
    if (!allowed()) throw new CdpToolError('blocked_by_policy', OFF)
    return { tool: 'history_search', kind: 'meta', effect: 'read', origin: LABEL, profileId: await profileOf(ctx), untrusted: true }
  },
  async run(ctx, args) {
    try {
      const data = ctx.host.browserData
      if (!data) return err('invalid_args', 'history_search: this browser build does not expose history to the agent.')
      const rows = await data.searchHistory({
        profileId: await profileOf(ctx),
        query: args.query,
        limit: args.limit ?? 20,
        ...(args.days ? { sinceMs: Date.now() - args.days * 86_400_000 } : {}),
      })
      if (rows.length === 0) return ok({ text: 'No matching pages in the history.', count: 0 })
      return ok({ text: rows.map((r, i) => `${i + 1}. ${clamp(r.title || '(untitled)', 140)}\n   ${r.url}\n   visited ${stamp(r.visitedAt)} UTC`).join('\n'), count: rows.length })
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}

const bookmarksSchema = z
  .object({
    query: z.string().max(200).default('').describe('Words to look for in the bookmark title, address or folder name (all must match). Empty = all bookmarks.'),
    limit: z.number().int().min(1).max(50).optional().describe('How many results (default 20, max 50).'),
  })
  .strict()

export const bookmarksSearchTool: AciraTool<z.infer<typeof bookmarksSchema>> = {
  name: 'bookmarks_search',
  description:
    'Search the user\'s own bookmarks (this account only): title, URL and folder. Nothing is opened or changed; open a result with navigate or tabs.',
  inputSchema: bookmarksSchema,
  effect: 'read',
  enabled: allowed,
  async facts(ctx): Promise<ActionFacts> {
    if (!allowed()) throw new CdpToolError('blocked_by_policy', OFF)
    return { tool: 'bookmarks_search', kind: 'meta', effect: 'read', origin: LABEL, profileId: await profileOf(ctx), untrusted: true }
  },
  async run(ctx, args) {
    try {
      const data = ctx.host.browserData
      if (!data) return err('invalid_args', 'bookmarks_search: this browser build does not expose bookmarks to the agent.')
      const rows = await data.searchBookmarks({ profileId: await profileOf(ctx), query: args.query, limit: args.limit ?? 20 })
      if (rows.length === 0) return ok({ text: 'No matching bookmarks.', count: 0 })
      return ok({ text: rows.map((r, i) => `${i + 1}. ${clamp(r.title || '(untitled)', 140)}${r.folder ? `  [${clamp(r.folder, 60)}]` : ''}\n   ${r.url}`).join('\n'), count: rows.length })
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}
