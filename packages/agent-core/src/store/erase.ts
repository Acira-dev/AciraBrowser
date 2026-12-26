// SPDX-License-Identifier: AGPL-3.0-only
// What goes with a deleted chat, and what goes with a removed browser profile, table by table.
//
// A profile is removed with "deleted from this computer, this can't be undone". The browser erased its own records then, but the agent was never told: its chats, tasks, recordings, memory, rules, schedules and
// uploads stayed in acira-agent for good, readable by whoever opens the folder (found 24 Dec 2026, proven in the running app). And a deleted chat left the rows that are kept under its id beside its messages:
// the task list, the held message, the plan's restrictions, what it holds as private.
//
// ERASE_TABLES names a decision for EVERY table of the store; test/store/erase.test.ts fails for a new table without one. The rows to erase are worked out first (markGone, into temporary tables), so the caller can
// remove their files before the rows that name them: an erase cut off in the middle still finds, at the next try, what it had not reached.
import type { DatabaseSync } from 'node:sqlite'
import { REPO_TABLES, type RepoTable } from './schema'

export interface EraseRequest {
  /** The removed browser profile: every chat and run of it, and every row that is its own. */
  profileId?: string
  /** Chats to erase (a deleted chat; in a kept copy, the chats the database itself no longer has). */
  chatIds?: readonly string[]
}

export interface Gone {
  chats: string[]
  runs: string[]
  /** Pictures of the removed profile's pages that a task of ANOTHER profile took: the picture goes, that task's own history stays. */
  frames: Array<{ runId: string; seq: number }>
}

const PROFILE = '(SELECT id FROM temp.gone_profile)'
const CHATS = '(SELECT id FROM temp.gone_chats)'
const RUNS = '(SELECT id FROM temp.gone_runs)'
/** A field inside the row, NULL for a damaged row (json_extract alone would throw and stop the whole erase). */
const field = (path: string, of = ''): string => `CASE WHEN json_valid(${of}data) THEN json_extract(${of}data, '$.${path}') END`

const BY_CHAT = `chat_id IN ${CHATS}`
const BY_RUN = `run_id IN ${RUNS}`
const BY_PROFILE = `profile_id = ${PROFILE}`
/** The row's own id is the chat's id. */
const CHAT_ROW = `id IN ${CHATS}`

/**
 * 'app': belongs to the whole browser (connections, paired apps and phones, the organisation's journal): stays. 'settings': pruned (pruneSettings). Otherwise the conditions that make a row go:
 * `chat` with a deleted chat (and so also with a removed profile, whose chats are all deleted), `profile` with a removed profile only.
 */
export type EraseRule = 'app' | 'settings' | { chat?: string[]; profile?: string[] }

const OF_CHAT: EraseRule = { chat: [BY_CHAT, BY_RUN] }

export const ERASE_TABLES: Record<RepoTable, EraseRule> = {
  providers: 'app',
  settings: 'settings',
  messages: OF_CHAT,
  events: OF_CHAT,
  audit_chain: OF_CHAT,
  approvals: OF_CHAT,
  quarantine_cases: OF_CHAT,
  frames: { chat: [BY_CHAT, BY_RUN], profile: [`${field('profile.profileId')} = ${PROFILE}`] },
  chats: { chat: [CHAT_ROW] },
  runs: { chat: [`id IN ${RUNS}`] },
  chat_plans: { chat: [CHAT_ROW] },
  chat_privacy: { chat: [CHAT_ROW] },
  chat_integrity: { chat: [CHAT_ROW] },
  content_held: { chat: [CHAT_ROW] },
  task_ledgers: { chat: [CHAT_ROW] },
  held_sends: { chat: [BY_CHAT] },
  // the journal behind "was this already done?": after a chat is deleted, a step whose outcome is not known still guards against doing it twice from another chat (two days at most, effects.ts sweep)
  effects: { chat: [`(${BY_CHAT} OR ${BY_RUN}) AND ${field('state')} IN ('done', 'not_sent')`], profile: [BY_PROFILE, BY_CHAT, BY_RUN] },
  // the day's card limit is counted from these: deleting a chat never gives a new limit; a removed profile takes its cards and their uses with it
  card_uses: { profile: [BY_RUN] },
  // the revisions before the rules and the schedules' runs before the schedules: they are found through them
  rule_revisions: {
    profile: [
      `${field('rule.profileId')} = ${PROFILE}`,
      `${field('ruleId')} IN (SELECT id FROM rules WHERE ${BY_PROFILE})`,
      `${field('ruleId')} IN (SELECT ${field('ruleId', 'r.')} FROM rule_revisions r WHERE ${field('rule.profileId', 'r.')} = ${PROFILE})`, // the last revision of a rule that was deleted earlier names no profile
    ],
  },
  rules: { profile: [BY_PROFILE] },
  schedule_runs: { profile: [BY_CHAT, BY_RUN, `${field('scheduleId')} IN (SELECT id FROM schedules WHERE ${BY_PROFILE})`] }, // deleting a schedule takes its runs with it (scheduler.ts), so none waits here without one
  schedules: { profile: [BY_PROFILE] },
  memories: { profile: [BY_PROFILE] },
  // a skill saved before skills had a profile is the first profile's (skills/service.ts DEFAULT_PROFILE_ID)
  skills: { profile: [BY_PROFILE, `profile_id IS NULL AND ${PROFILE} = 'profile-personal'`] },
  learned_answers: { profile: [BY_PROFILE] },
  fact_rules: { profile: [BY_PROFILE] },
  grants: { profile: [BY_RUN, `${field('home.profileId')} = ${PROFILE}`, `${field('target.profileId')} = ${PROFILE}`] },
  mcp_leases: { profile: [`${field('profile.profileId')} = ${PROFILE}`] },
  integrations: { profile: [BY_PROFILE] }, // a chat app (Telegram, Slack, Discord) connected by that profile, with its token; the other rows name no profile
  content_sites: 'app',
  connectors: 'app',
  subscriptions: 'app',
  mcp_pairings: 'app',
  paired_devices: 'app',
  enterprise_journal: 'app',
}

const text = (rows: unknown): string[] => (rows as Array<{ id: unknown }>).map((r) => r.id).filter((id): id is string => typeof id === 'string' && id !== '')

/** Works out which chats, runs and pictures go, and keeps them for eraseGone in temporary tables of this connection. Deletes nothing. */
export function markGone(db: DatabaseSync, what: EraseRequest): Gone {
  for (const t of ['gone_profile', 'gone_chats', 'gone_runs']) {
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS ${t} (id TEXT PRIMARY KEY)`)
    db.exec(`DELETE FROM temp.${t}`)
  }
  const chat = db.prepare('INSERT OR IGNORE INTO temp.gone_chats (id) VALUES (?)')
  for (const id of what.chatIds ?? []) if (id) chat.run(id)
  if (what.profileId) {
    db.prepare('INSERT INTO temp.gone_profile (id) VALUES (?)').run(what.profileId)
    const home = field('homeProfileId')
    db.exec(`INSERT OR IGNORE INTO temp.gone_chats (id) SELECT id FROM chats WHERE ${home} = ${PROFILE}`)
    // a chat saved before the profile was written on it is the profile's its latest run recorded (chats-ipc homeOf); a chat that names none anywhere cannot be told to be this profile's, and stays
    // (one that two profiles worked in belongs to the latest one, whole, as the chat list shows it; when the earlier one is removed, only the turns of its own runs go)
    db.exec(`INSERT OR IGNORE INTO temp.gone_chats (id) SELECT c.id FROM chats c WHERE ${field('homeProfileId', 'c.')} IS NULL AND
      (SELECT ${field('homeProfileId', 'r.')} FROM runs r WHERE r.chat_id = c.id AND ${field('homeProfileId', 'r.')} IS NOT NULL ORDER BY ${field('startedAt', 'r.')} DESC, r.rowid DESC LIMIT 1) = ${PROFILE}`)
    // what an erase cut off in the middle, or a damaged chat row, left without its chat
    db.exec(`INSERT OR IGNORE INTO temp.gone_chats (id) SELECT DISTINCT chat_id FROM runs WHERE ${home} = ${PROFILE} AND chat_id IS NOT NULL AND chat_id NOT IN (SELECT id FROM chats)`)
    db.exec(`INSERT OR IGNORE INTO temp.gone_runs (id) SELECT id FROM runs WHERE ${home} = ${PROFILE}`)
  }
  db.exec(`INSERT OR IGNORE INTO temp.gone_runs (id) SELECT id FROM runs WHERE ${BY_CHAT}`)
  for (const t of ['events', 'frames']) db.exec(`INSERT OR IGNORE INTO temp.gone_runs (id) SELECT DISTINCT run_id FROM ${t} WHERE ${BY_CHAT} AND run_id IS NOT NULL`)
  const frames = what.profileId
    ? (db.prepare(`SELECT run_id AS runId, seq FROM frames WHERE ${field('profile.profileId')} = ${PROFILE} AND run_id IS NOT NULL AND seq IS NOT NULL AND run_id NOT IN ${RUNS}`).all() as unknown as Gone['frames'])
    : []
  return { chats: text(db.prepare('SELECT id FROM temp.gone_chats').all()), runs: text(db.prepare('SELECT id FROM temp.gone_runs').all()), frames }
}

/** The names under which a setting's value says whose it is. */
const OWNER_FIELDS = ['chatId', 'runId', 'profileId', 'homeProfileId'] as const
/** The panel's own map of which tab shows which chat: the panel reads it when it is told that a chat was deleted, to give those tabs a fresh chat, and takes the entries out itself (panel.cjs chatsDeleted). */
const PANEL_CHAT_TABS = 'acira.chatTabs'

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** `value` without everything that is kept under one of the ids: the entry named by it, the list item that is it, the record that says it belongs to it. `undefined`: the value itself was. */
export function withoutIds(value: unknown, gone: ReadonlySet<string>): unknown {
  if (typeof value === 'string') return gone.has(value) ? undefined : value
  if (Array.isArray(value)) {
    const out = value.map((v) => withoutIds(v, gone))
    return out.every((v, i) => v === value[i]) ? value : out.filter((v) => v !== undefined)
  }
  if (!isRecord(value)) return value
  if (OWNER_FIELDS.some((k) => typeof value[k] === 'string' && gone.has(value[k] as string))) return undefined
  let changed = false
  const out: Record<string, unknown> = {}
  for (const [key, v] of Object.entries(value)) {
    const next = gone.has(key) ? undefined : withoutIds(v, gone)
    if (next !== v) changed = true
    if (next !== undefined || v === undefined) out[key] = next
  }
  return changed ? out : value
}

/** The settings are the browser's, but some keep something per chat (the messages waiting to be sent, pins, "don't use memory here"): those entries go. */
function pruneSettings(db: DatabaseSync, gone: ReadonlySet<string>, profile: boolean): void {
  if (gone.size === 0) return
  const put = db.prepare('UPDATE settings SET data = ? WHERE id = ?')
  const drop = db.prepare('DELETE FROM settings WHERE id = ?')
  for (const row of db.prepare('SELECT id, data FROM settings').all() as unknown as Array<{ id: string; data: string }>) {
    if (!profile && row.id === PANEL_CHAT_TABS) continue
    let value: unknown
    try { value = JSON.parse(row.data) } catch { continue }
    if (!isRecord(value)) continue
    const { id, ...rest } = value
    const next = gone.has(row.id) ? undefined : withoutIds(rest, gone)
    if (next === rest) continue
    if (next === undefined) drop.run(row.id)
    else put.run(JSON.stringify({ id, ...(next as Record<string, unknown>) }), row.id)
  }
}

/**
 * Deletes what markGone worked out, on the same connection and inside the caller's transaction. `lenient` (a kept copy written by an older build): a table it does not have, or not in this shape, is passed over;
 * in the database itself an error stops the erase, so the caller knows that it is not done.
 */
export function eraseGone(db: DatabaseSync, what: EraseRequest, gone: Gone, lenient = false): number {
  const profile = !!what.profileId
  let rows = 0
  const attempt = (fn: () => void): void => {
    if (!lenient) return fn()
    try { fn() } catch { /* not in this copy */ }
  }
  // in the order of ERASE_TABLES (a table found through another one comes before it), not of the schema
  for (const table of Object.keys(ERASE_TABLES) as RepoTable[]) {
    const rule = ERASE_TABLES[table]
    if (rule === 'app') continue
    if (rule === 'settings') {
      attempt(() => pruneSettings(db, new Set([...gone.chats, ...gone.runs, ...(what.profileId ? [what.profileId] : [])]), profile))
      continue
    }
    const conditions = [...(rule.chat ?? []), ...(profile ? (rule.profile ?? []) : [])]
    if (conditions.length) attempt(() => { rows += Number(db.prepare(`DELETE FROM ${table} WHERE ${conditions.map((c) => `(${c})`).join(' OR ')}`).run().changes) || 0 })
  }
  for (const t of ['gone_profile', 'gone_chats', 'gone_runs']) db.exec(`DELETE FROM temp.${t}`)
  return rows
}

/** For the test: the tables of the schema that have no decision here. */
export const undecidedTables = (): string[] => REPO_TABLES.filter((t) => !(t in ERASE_TABLES))
