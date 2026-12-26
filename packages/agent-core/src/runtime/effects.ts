// SPDX-License-Identifier: AGPL-3.0-only
// S2 (AP-3): the persistent effect journal. "Never repeat completed effects" must hold across run boundaries: Continue, Run again, a
// new message after Stop, and a restart after a crash all start a NEW run whose in-memory `unknownDigests` is empty. Every
// consequential write (purchase, send, post, delete, submit, account change, upload, connector write ...) is journaled in the store
// synchronously right before tool.run() starts (state 'sent') and settled when the result is known (done | unknown | not_sent). A row
// still 'sent' after a crash reads as unknown.
//
// The key is the action WITHOUT its volatile parts (tab id, backend node id, document id change on every load): profile, top-level
// origin, tool, kind, class, target role / name / link / form action, frame origin, typed-text hash, files, destination, connector,
// saved vault item. A later run whose write has the same key inside the window does not get a normal card: it gets "This looks like
// it was already done at 14:02 (status: done / unknown). Run it again?" with an explicit, distinct confirmation whose default is no.
//
// Which earlier effects count: in the SAME chat every done / unknown / sent effect (that is Continue / Run again / after Stop); in
// another chat of the same profile only effects whose outcome is UNKNOWN (crash / Stop mid-write), because a done effect in another
// conversation was a separate, explicit request. Schedules and MCP sessions repeat by design, so for them only unknown effects count.
// The current run is compared with itself only for payments (purchase / transfer / subscribe: APX-3, "place the order once more" in one
// task asks "Run it again?"); other repeats inside a run are legitimate (five "Delete" buttons share one key) and its own `unknownDigests`
// and target identity cover them.

import type { ActionFacts, Delivery, Principal, Store } from '../contracts'
import { canonicalJson, originOf, sha256Hex } from './util'
import { typedShaOf } from './material'

export type EffectState = 'sent' | 'done' | 'unknown' | 'not_sent'

export interface EffectRow {
  id: string
  key: string
  profileId: string
  origin: string
  chatId: string
  runId: string
  tool: string
  actionClass: string
  /** Short, template-safe description ("Place order" on shop.com); page-derived label clipped. */
  label: string
  state: EffectState
  at: number
  settledAt?: number
  /** REVIEW D1: a hash of what the run typed into the page before a send / post / submit (the message itself): two different messages are not a repeat. Absent: nothing was typed by the run (a repeat press), or an older row. */
  bodySha?: string
}

/** Classes whose repeat is a second real-world effect. Navigation, typing and plain clicks are not journaled. */
export const JOURNALED_CLASSES: ReadonlySet<string> = new Set([
  'submit_form', 'send_message', 'post_public', 'purchase', 'subscribe', 'transfer', 'delete', 'account_change', 'oauth_consent', 'legal_assent',
  'file_upload', 'connector_write',
])

/** APX-3: classes whose repeat INSIDE one run is still flagged (money leaves twice). */
export const SAME_RUN_REPEAT_CLASSES: ReadonlySet<string> = new Set(['purchase', 'transfer', 'subscribe'])

export const DEFAULT_EFFECT_WINDOW_MS = 24 * 60 * 60 * 1000
const TABLE = 'effects'
const MAX_SCAN = 200

export function effectKey(facts: ActionFacts, profileId: string, actionClass: string): string {
  const t = facts.target
  const id = {
    profileId,
    origin: facts.origin ?? originOf(facts.url) ?? null,
    tool: facts.tool,
    kind: facts.kind,
    actionClass,
    target: t
      ? { role: (t.role ?? '').toLowerCase(), name: (t.name ?? '').replace(/\s+/g, ' ').trim().toLowerCase(), href: t.href ?? null, formAction: t.formAction ?? null, frame: originOf(t.frameUrl) ?? null }
      : null,
    fields: facts.fields?.map((f) => ({ role: f.target.role, name: f.target.name })) ?? null,
    typedSha: typedShaOf(facts),
    files: facts.files ? [...facts.files].sort() : null,
    destination: facts.destinationUrl ?? null,
    connector: facts.connector ? { server: facts.connector.server, tool: facts.connector.tool } : null,
    vault: facts.vault ? { itemId: facts.vault.itemId } : null,
  }
  return sha256Hex(canonicalJson(id))
}

export interface EffectJournalDeps {
  store: Store
  now(): number
  windowMs?: number
  onError?(where: string, error: unknown): void
}

export class EffectJournal {
  constructor(private readonly deps: EffectJournalDeps) {}

  private repo() {
    return this.deps.store.repo<EffectRow>(TABLE)
  }

  get windowMs(): number {
    return this.deps.windowMs ?? DEFAULT_EFFECT_WINDOW_MS
  }

  /**
   * The most recent earlier effect that makes this write a possible repeat, or undefined. A lookup that fails is reported and treated
   * as "no record" ONLY for the journal itself: the in-run protections (unknownDigests, needsSnapshot) are unaffected.
   */
  priorEffect(i: { key: string; runId: string; chatId: string; principal: Principal; actionClass?: string; bodySha?: string }): EffectRow | undefined {
    try {
      const since = this.deps.now() - this.windowMs
      const rows = this.repo().list({ key: i.key })
      const strictDone = i.principal.kind === 'agent'
      let best: EffectRow | undefined
      for (const r of rows.slice(-MAX_SCAN)) {
        if (r.at < since) continue
        if (r.runId === i.runId) {
          // APX-3: inside one run only a repeated PAYMENT counts ("Place order" twice in one task asks "Run it again?"). Other classes repeat
          // legitimately inside a run ("Delete" on five rows, "Add to cart" on two products share one key), so they are not compared.
          // the class of the action being asked about (the key already encodes it); a row journaled by a quarantine trial carries the
          // trial's own effect class ("submit_form" for a form POST), so the row's class alone would miss a repeated order
          if (!SAME_RUN_REPEAT_CLASSES.has(i.actionClass ?? r.actionClass) || r.state === 'not_sent') continue
          if (!best || r.at > best.at) best = r
          continue
        }
        // REVIEW D1: the same control, but the message this run typed is another one than the one that was sent: a second request, not a repeat (a press with nothing typed on either side still is one)
        if (i.bodySha && r.bodySha && i.bodySha !== r.bodySha) continue
        const uncertain = r.state === 'unknown' || r.state === 'sent'
        const counts = uncertain || (r.state === 'done' && strictDone && r.chatId === i.chatId)
        if (!counts) continue
        if (!best || r.at > best.at) best = r
      }
      return best
    } catch (error) {
      this.deps.onError?.('effects.lookup', error)
      return undefined
    }
  }

  /** Synchronous: called between the final Stop check and tool.run(). Returns false when the row could not be written. */
  begin(row: Omit<EffectRow, 'state' | 'at'> & { at?: number }): boolean {
    try {
      this.repo().put({ ...row, state: 'sent', at: row.at ?? this.deps.now() })
      return true
    } catch (error) {
      this.deps.onError?.('effects.begin', error)
      return false
    }
  }

  settle(id: string, delivery: Delivery): void {
    try {
      const row = this.repo().get(id)
      if (!row) return
      const state: EffectState = delivery === 'done' ? 'done' : delivery === 'not_sent' ? 'not_sent' : 'unknown'
      this.repo().put({ ...row, state, settledAt: this.deps.now() })
    } catch (error) {
      this.deps.onError?.('effects.settle', error)
    }
  }

  /** Housekeeping: rows older than twice the window are dropped. */
  sweep(): number {
    try {
      const before = this.deps.now() - 2 * this.windowMs
      let n = 0
      for (const r of this.repo().list()) {
        if (r.at < before) {
          this.repo().delete(r.id)
          n++
        }
      }
      return n
    } catch (error) {
      this.deps.onError?.('effects.sweep', error)
      return 0
    }
  }
}

/** "14:02" in local time for the card (the panel may re-render it; this is the fallback text). */
export function clockOf(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
