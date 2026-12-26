// SPDX-License-Identifier: AGPL-3.0-only
// CUT4: the non-decision half of policy/task-decide.ts (the constants and types the device reads), for the cut stand-in (src/guard/cut/task-decide.cut.ts). A COPY, not a move: task-decide.ts stays
// a leaf that imports nothing but contract types (test/guard/seam4-permit.test.ts import lint); test/guard/cut4.test.ts holds every value here equal to task-decide's.
// SEAM4 (group 5): the DECISION half of the task permit that reads no text. The device reads the person's words once (policy/intent.ts, `taskRecordOf`) and hands over typed facts:
// the kind, the sites by position, the kinds of action, one flag per sentence the words contain. From those facts alone this file decides: does a card come, what the plan of the task
// is (the kinds of action it needs, what it can reach that was not asked), which (kind, site) pairs the request names outright. It is a leaf: it imports only contract types,
// so the decision can move to Acira's server without dragging the word readers along. The tables below are the ones policy/task-kind.ts always held (moved here, re-exported there).
import type { ActionClass, Decision } from '../contracts'

/** The kinds of unlocked-Ask action a typed request names outright (R101 NOFAT): a form to submit, a message to send. */
export const REQUEST_CLEARABLE: ReadonlySet<ActionClass> = new Set<ActionClass>(['submit_form', 'send_message'])


export type TaskKindId = 'basket' | 'buy' | 'subscribe' | 'message' | 'post' | 'form' | 'account' | 'money' | 'download' | 'upload' | 'delete' | 'signin'


/** [kind of action, what the row says for this task, the panel's wording key (only where the class's own label would mislead)]. */
export type Row = readonly [ActionClass, Decision, string?]
export interface KindDef {
  needs: readonly Row[]
  risks: readonly Row[]
  /** The task usually meets a sign-in wall: a "Sign in" row that asks first (the person signs in themselves). */
  handover: boolean
}


/** One row of the plan, before the card turns it into a rule. `role`: need = asked, risk = reachable but not asked, handover = the person does it themselves. */
export interface PlanRowSpec {
  actionClass: ActionClass
  decision: Decision
  role: 'need' | 'risk' | 'handover'
  /** The panel's wording key when the class's own label would mislead ("subscription", "address_payment", "sign_in"). */
  what?: string
  /**
   * SEAM5 part 3: the effective verdict of this kind of action at the task's first site AS THE TASK'S PERMIT GIVES IT (`Permit.grid`), attached on the device to the card's copy of the plan
   * (policy/permit-record.ts `cardPlanOf`); the card reads it instead of evaluating the rules itself. Never part of a permit or a record.
   */
  permitted?: { decision: Decision; locked: boolean }
}

export interface TaskPlan {
  kinds: TaskKindId[]
  /** The task's bounds: the sites named (or the page in front); `onlyOn` = the person said "only on X"; `named` = a site is named at all. */
  where: { sites: string[]; onlyOn: boolean; named: boolean }
  rows: PlanRowSpec[]
}

/** The classes any plan row can name (what the permit's grid must hold a cell for). */
export const PLAN_CLASSES: readonly ActionClass[] = ["cart_add","purchase","subscribe","account_change","send_message","post_public","input_text","submit_form","delete","transfer","file_download","file_upload","credential_fill"] // CUT2A/CUT4: the classes the plans of policy/task-decide.ts KINDS can name, as a list (test/guard/cut4.test.ts: equal)

/** The typed facts the plan is decided from (`onlyOn` = the person's words limit WHERE the task may go: a fact the device read). */
export interface PlanFacts {
  kind: string
  sites: readonly string[]
  actionClasses: readonly string[]
  onlyOn: boolean
}


/** Id infixes of the plan's task rules: the card, the panel and the tests tell a row by them (an id stays with its rule through every edit). */
export const PLAN_ID = { risk: ':plan:risk:', handover: ':plan:handover:', need: ':plan:need:', where: ':plan:where', vault: ':plan:vault:' } as const
/** GUARD VAULT1 (RULED 11 Dec 2026 by the founder): the id infixes of the card rows that are the person's consent to a vault fill (a saved login / a saved card: `vault`; sign-in codes from mail: the need row of that class) */
export const VAULT_CARD_ROW_IDS: readonly string[] = [PLAN_ID.vault, `${PLAN_ID.need}mail_code_fill`, `${PLAN_ID.handover}credential_fill`, ':asked:credential_fill:', ':asked:card_fill:']

// ---- the kinds of action and the sites the request names outright (R101 NOFAT) -------------------------------------------------------

/** What the device read of the request, clause by clause (policy/intent.ts `requestedFacts`). `named` = positions in the record's site list that the clause names. */
export interface RequestedFacts {
  /** the task acts (kind `act`) */
  act: boolean
  /** the person's instruction is not empty (a pasted block alone has none) */
  hasText: boolean
  /** a sentence puts the person back in the loop ("ask me before sending") */
  asksFirst: boolean
  /** the message is a carrier for instructions the person may never have typed (opens with an address, wraps instructions, names which account) */
  carrier: boolean
  clauses: Array<{ classes: string[]; named: number[] }>
}

/** The pairs (position of the site, kinds) the request names; the device maps the positions back to its origins. */
export interface RequestedPairs {
  pairs: Array<{ site: number; classes: ActionClass[] }>
}


// ---- the plan-card rows the effective grid selects (card.ts: the plan loop) --------------------------------------------------------------


/**
 * What the card does with one row of the plan, from what the person's rules and the defaults already give for that kind of action at the task's first site (`eff`, from the permit's grid):
 * `limited` = the person's own limit already covers it, `skip` = a need that adds no row, `need_allow` = "You asked: Allow" (basket), `inherited` = already as strict (the shipped row is shown, never a
 * looser one), `task_row` = a stricter task row is added. No cell = the strictest reading (`task_row` for a risk, `skip` for a need: nothing is loosened).
 */
export type PlanRowDisposition = 'limited' | 'skip' | 'need_allow' | 'inherited' | 'task_row'
export interface PlanRowChoice extends PlanRowSpec {
  disposition: PlanRowDisposition
}

