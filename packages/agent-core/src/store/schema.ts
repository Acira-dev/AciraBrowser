// SPDX-License-Identifier: AGPL-3.0-only
// Store schema v1 and the migration runner. Every table is "id + JSON row + a few indexed helper columns" so the typed rows of the other
// streams (policy rules, runs, schedules, ...) evolve without a schema change per field. Frames are files on disk; `frames` holds their index.
import type { DatabaseSync } from 'node:sqlite'

/** Tables served by Store.repo(). `events` is also written by appendEvent. */
export const REPO_TABLES = [
  'providers', 'settings', 'chats', 'messages', 'runs', 'events', 'approvals', 'rules', 'rule_revisions',
  'quarantine_cases', 'fact_rules', 'grants', 'paired_devices', 'mcp_pairings', 'mcp_leases', 'connectors',
  'schedules', 'schedule_runs', 'memories', 'skills', 'frames',
  // S2 (AP-3): the persistent effect journal (runtime/effects.ts). Added without a version bump: ensureRepoTables() below creates any
  // repo table that a v1 database does not have yet (same "id + JSON" shape, IF NOT EXISTS, idempotent).
  'effects',
  // I3: connector platforms, Google / Microsoft accounts and remote channels (mcp/integrations). Same idempotent "id + JSON" table.
  'integrations',
  // I1: signed-in AI subscriptions (the credential is stored only as a SecretBox cipher). Same idempotent "id + JSON" table.
  'subscriptions',
  // R101 W-GAPS-B2: the person's per-site answers about where page content goes (runtime/content-gate.ts ContentSites). It was used by W-GAPS-B but never registered here, so on a real
  // (SQLite) store every read and write threw "Unknown store table" and the answers were never remembered. Same idempotent "id + JSON" table.
  'content_sites',
  // R101 SEC-L1: the sites whose content a chat holds although they stay on this computer (runtime/content-held.ts), so a restart or a continued task still knows. Same idempotent "id + JSON" table.
  'content_held',
  // R101 W-RULES round 2: the restrictions a person put on a chat's plan (a site taken away, an allow-list) live with the chat, so a restart never gives a site back. Same idempotent "id + JSON" table.
  'chat_plans',
  // R101 S2 (R2): one link of the per-run hash chain over the stored events (audit/chain.ts). Same idempotent "id + JSON" table, no version bump: the chain starts at the upgrade.
  'audit_chain',
  // VAULT3 (card guard): what the vault filled a card for (shop, total, currency, task, time; never a number), so the per-day limit survives a restart. Same idempotent "id + JSON" table, no version bump.
  'card_uses',
  // ENTERPRISE control 1: the global (not per run) audit records: the kill switch, the managed policy, settings of limits and masking. Same idempotent id + JSON table.
  'enterprise_journal',
  // LONGRUN: the task ledger of a chat (runtime/task-ledger.ts): goal, the person's constraints and the items done / failed / open, so a restart, a Continue or a provider error never loses where a long task stands. Same idempotent "id + JSON" table.
  'task_ledgers',
  // R101 ENGINE5a (S4a): what a chat holds as private data (runtime/chat-privacy.ts: sources, id pieces, own-words request count; never text), so a later run of the chat, a resume and a fork know it. Same idempotent "id + JSON" table.
  'chat_privacy',
  // R101 ENGINE8b (A3): the integrity marks of a chat (runtime/integrity.ts ChatIntegrityStore: sites, kinds, time; never text), so the next run of the chat, a resume and a fork keep them. Same idempotent "id + JSON" table.
  'chat_integrity',
  // R101 LEARN: what the person allowed before on a site for an ordinary step (runtime/learned-answers.ts: site, scheme, class, shape, profile, times; never page text or values). Same idempotent "id + JSON" table.
  'learned_answers',
  // 14.12 clarity (review CL-1 follow-up): a person's message held for a scheduled run's end, stored at once so a close or a crash never loses it (runtime/run-manager.ts recoverHeldSends). Same idempotent "id + JSON" table.
  'held_sends',
] as const

export type RepoTable = (typeof REPO_TABLES)[number]

export interface Migration {
  version: number
  name: string
  up(db: DatabaseSync): void
}

function repoTableSql(table: string): string {
  return `
CREATE TABLE IF NOT EXISTS ${table} (
  id         TEXT PRIMARY KEY NOT NULL,
  data       TEXT NOT NULL,
  run_id     TEXT,
  chat_id    TEXT,
  profile_id TEXT,
  seq        INTEGER,
  created_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ${table}_run  ON ${table}(run_id, seq)         WHERE run_id  IS NOT NULL;
CREATE INDEX IF NOT EXISTS ${table}_chat ON ${table}(chat_id, created_at) WHERE chat_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ${table}_prof ON ${table}(profile_id)          WHERE profile_id IS NOT NULL;
`
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'init',
    up(db) {
      for (const table of REPO_TABLES) db.exec(repoTableSql(table))
    },
  },
]

export class StoreTooNewError extends Error {
  constructor(public readonly found: number, public readonly known: number) {
    super(`agent.sqlite has schema version ${found}, this build understands up to ${known}`)
    this.name = 'StoreTooNewError'
  }
}

/** Applies every migration above the stored version, each in its own transaction. Returns the final version. */
export function migrate(db: DatabaseSync, migrations: Migration[] = MIGRATIONS, now: () => number = Date.now): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, applied_at INTEGER NOT NULL)')
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null } | undefined
  const current = row?.v ?? 0
  const known = Math.max(0, ...migrations.map((m) => m.version))
  if (current > known) throw new StoreTooNewError(current, known)
  let version = current
  for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
    if (migration.version <= current) continue
    db.exec('BEGIN IMMEDIATE')
    try {
      migration.up(db)
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(migration.version, migration.name, now())
      db.exec('COMMIT')
      version = migration.version
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* nothing open */ }
      throw error
    }
  }
  if (version >= 1) ensureRepoTables(db)
  return version
}

/**
 * Additive tables: every table in REPO_TABLES exists after open, also on a database created by an older build of the same schema
 * version (all repo tables share one shape, so a new one needs no migration of existing data). Idempotent.
 */
export function ensureRepoTables(db: DatabaseSync): void {
  for (const table of REPO_TABLES) db.exec(repoTableSql(table))
}
