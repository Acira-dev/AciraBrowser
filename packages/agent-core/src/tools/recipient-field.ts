// SPDX-License-Identifier: AGPL-3.0-only
// WS1 (real Gmail runs): "Filled 3 fields" while the To box stayed EMPTY: a recipient / token box keeps typed text as plain text until the page turns it into a chip (Enter, Tab, a comma or leaving the box),
// and the agent never knew. After a fill into a box whose own label says To / Cc / Bcc / Recipients / Invite ..., this reads the box back (cdp/recipients-js.ts: the chips of its own row), commits the typed
// token the way a person does (Tab, then Enter only where the box belongs to no <form>: Enter in a form can submit it) and says exactly what the box now holds. Committing a token is input, never a send: the
// Send control keeps its own floor (policy/classify.ts enter.recipient_chip, quarantine/effect-guard.ts recipient_token_commit).
// Ideas ported from agent-browser (Apache-2.0, cli/src/native/actions.rs insertText: write, then verify what the page holds) and openclaw (MIT, pw-tools-core.interactions.actions.ts: read back after insertText).

import type { PageSession } from '../cdp/page-sessions'
import { callOnElement } from '../cdp/input/geometry'
import { RECIPIENT_FIELD_STATE_FN } from '../cdp/recipients-js'

export interface RecipientState {
  recipient: boolean
  label?: string
  /** Characters still typed in the box (not yet a chip). */
  typed?: number
  /** Distinct addresses that are chips in the box's own row. */
  chips?: string[]
  inForm?: boolean
  role?: string
  tag?: string
}

export interface RecipientReport {
  /** The sentence for the tool result ("To: 1 recipient set (a@example.com)." / "To: EMPTY."). */
  line: string
  field: string
  count: number
  empty: boolean
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g
const NAMES: Record<string, string> = { to: 'To', cc: 'Cc', bcc: 'Bcc', recipient: 'Recipients', recipients: 'Recipients' }

const fieldName = (label: string | undefined): string => {
  const first = (label ?? '').toLowerCase().replace(/[_.-]+/g, ' ').trim().split(' ')[0] ?? ''
  return NAMES[first] ?? ((label ?? '').trim().slice(0, 24) || 'Recipients')
}

async function readState(page: PageSession, ref: string): Promise<RecipientState | undefined> {
  try {
    const el = await page.observer.resolveRef(ref)
    const v = (await callOnElement(el.session, el.backendNodeId, RECIPIENT_FIELD_STATE_FN)) as RecipientState | undefined
    return v && typeof v === 'object' ? v : undefined
  } catch {
    return undefined
  }
}

const withTimeout = async <T>(p: Promise<T>, ms: number): Promise<T | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p, new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), ms)))])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Pure: the sentence for a box state. `wanted` = the addresses the agent typed (lower case). */
export function describeRecipientState(s: RecipientState, wanted: string[]): RecipientReport {
  const field = fieldName(s.label)
  const chips = (s.chips ?? []).map((c) => c.toLowerCase())
  const count = chips.length
  const missing = wanted.filter((w) => !chips.some((c) => c.includes(w)))
  if (count === 0) {
    const stuck = (s.typed ?? 0) > 0
    return {
      field,
      count: 0,
      empty: true,
      line: stuck
        ? `${field}: EMPTY. The typed text is still in the box but did not become a recipient: check the address, click into the box and press Enter or Tab, then read the box again before sending.`
        : `${field}: EMPTY. No recipient is set: type the address into the box and press Enter or Tab to make it a recipient, then check it.`,
    }
  }
  const shown = chips.slice(0, 3).join(', ') + (count > 3 ? `, +${count - 3} more` : '')
  const base = `${field}: ${count} recipient${count === 1 ? '' : 's'} set (${shown}).`
  return { field, count, empty: false, line: missing.length > 0 ? `${base} Not in the box: ${missing.slice(0, 3).join(', ')}.` : base }
}

/**
 * After a fill / type into `ref`: undefined when the box is not a recipient box (nothing is read beyond one page call). Otherwise commits an uncommitted token and reports what the box holds.
 * Never throws; bounded (a slow page adds nothing).
 */
export async function confirmRecipientField(
  page: PageSession,
  ref: string,
  typedText: string,
  gate: import('../cdp/errors').WriteGate,
): Promise<RecipientReport | undefined> {
  return withTimeout(
    (async (): Promise<RecipientReport | undefined> => {
      let s = await readState(page, ref)
      if (!s?.recipient) return undefined
      const wanted = [...typedText.matchAll(EMAIL)].map((m) => m[0].toLowerCase())
      const done = (st: RecipientState): boolean => (st.typed ?? 0) === 0 && wanted.every((w) => (st.chips ?? []).some((c) => c.toLowerCase().includes(w)))
      if (wanted.length > 0 && !done(s)) {
        // the way a person finishes an address: Tab (leaves the box, never submits), and where the box belongs to no form, Enter
        const keys = s.inForm ? ['Tab'] : ['Tab', 'Enter']
        for (const key of keys) {
          try {
            // Tab moved the focus away: put it back before Enter (a plain focus, no click)
            if (key === 'Enter') await page.input.focus(ref, { gate })
            await page.input.press(key, undefined, { gate })
          } catch {
            break
          }
          const next = await readState(page, ref)
          if (next?.recipient) s = next
          if (done(s)) break
        }
      }
      return describeRecipientState(s, wanted)
    })().catch(() => undefined),
    4000,
  )
}
