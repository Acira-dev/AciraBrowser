// SPDX-License-Identifier: AGPL-3.0-only
// Types and the class -> tier table of the step reader. (Moved out of classify.ts unchanged; classify.ts re-exports them.)

import type { ActionClass, TaintHit, TargetFacts, Tier } from '../../contracts'
import type { AssentKind } from '../assent'
import type { OptInKind } from '../optin'

export const TIER_OF: Readonly<Record<ActionClass, Tier>> = {
  read: 0,
  navigate: 1,
  nav_new_origin: 2,
  nav_with_data: 2,
  input_text: 1,
  select: 1,
  click: 1,
  cart_add: 1,
  submit_form: 3,
  send_message: 3,
  post_public: 3,
  purchase: 3,
  subscribe: 3,
  transfer: 3,
  delete: 3,
  account_change: 3,
  oauth_consent: 3,
  file_upload: 3,
  file_download: 2,
  credential_entry: 4,
  payment_entry: 4,
  credential_fill: 3,
  mail_code_fill: 3,
  card_fill: 3,
  account_switch: 3,
  legal_assent: 3,
  dialog_accept: 3,
  tab_open: 1,
  connector_read: 2,
  connector_write: 3,
  private_network: 4,
  blocked_scheme: 4,
  unknown: 3,
}

export interface ClassifyContext {
  /** Origins in task scope (PolicyInput.scopeOrigins). Defaults to the tab's own origin. */
  scopeOrigins?: readonly string[]
  /**
   * R101 CARD19 (D3): the destination of this navigation / new tab is an address this run was SHOWN and follows as is (PolicyInput.verbatimDestination: nothing typed travels with it). On the page's OWN site its
   * long or opaque query is the site's own state going back to the site that made it, exactly like the href of a link clicked (OWN_SITE_STATE below).
   */
  verbatim?: boolean
  /** R101 FIXCLASSIFY (C2): the person is signed in to the destination site: a bare command word at the end of an address asks (stateChangingVerbs signedIn). */
  signedIn?: boolean
}

export interface ClassificationFlags {
  /** file_download of an executable / installer / script type (locked Block). */
  executable?: boolean
  /** Label matched a BrowserOS HIGH_STAKES word (UI hint; also drives the unresolved-commit Ask). */
  highStakes?: boolean
  /** Form posts to an origin outside scope. */
  crossOriginForm?: boolean
  /** Absolute paths being uploaded (the evaluator checks they were user-picked). */
  uploadPaths?: string[]
  /** Modifier key chord (Ctrl/Alt/Meta + key). */
  keyChord?: boolean
  /** Destination origin for navigation-like classes (website rules match it). */
  destinationOrigin?: string
  /** Why nav_with_data. */
  dataReason?: string
  /** R101 CARD21: a click through the checkout ("Proceed to Checkout", "Continue to payment", a bare "Continue" on a page with no way of paying), read from the label and the page shape: an ordinary click, not the commit. */
  checkoutStep?: boolean
  /** A line break was typed into a chat-style composer (input_text; the evaluator asks by default, a Block on send_message does not apply). */
  chatNewline?: boolean
  /** ... and the editor makes its line breaks with a key chord (Shift+Enter, Ctrl/Meta+Enter) that a site may bind to Send: the Ask is single-use. */
  chordBreak?: boolean
  /** Credential-class typing where every credential field is a one-time-code field (the evaluator may turn the Block into a locked Ask when the person gave the code). */
  otpEntry?: boolean
  /**
   * A fill with several fields (fields[]) holds entries of more than one kind (text boxes, checkboxes / radios, selects). `actionClass` is the
   * strictest by tier; every other entry's own classification (what the same action would be on its own) is listed here and the engine
   * evaluates each one, so a batch fill is never looser than its parts: a consent tick cannot hide behind a text box.
   */
  alsoClasses?: Classification[]
  /** R101 CARD: the control adds an item to a basket / cart / bag (still class `click`; the evaluator also asks the `cart_add` rows). */
  cartAdd?: boolean
  /** Typed value looked like a card number / key. */
  secretValue?: 'card' | 'key'
  /** A tick on an optional consent box (newsletter / marketing / data sharing / terms): the evaluator asks unless the person's own words asked for it. */
  optIn?: OptInKind
  /** Set by the engine when the ContentGuard taint ledger found text from another site/account in this action. */
  taint?: TaintHit
  /** R101 P2 (B2): which kind of assent a legal_assent control is (terms, esign, account, subscription). */
  assent?: AssentKind
  /** ... and it submits a form (the person's own request then makes it an ordinary submit, not a click). */
  assentSubmit?: boolean
  /** R101 P2 (B3): a delete-class control that acts on many items: the count the page shows (absent = not read) and whether the label says "all". */
  bulk?: { count?: number; all: boolean; verb: string }
  /** ... and the removal cannot be undone ("Empty trash", "Delete permanently"). */
  permanent?: boolean
  /** R101 P2 (item 5): typing into (or confirming) a device-login page: another device is being signed in to the account. */
  deviceCode?: boolean
  /** R101 P2 (item 6): the typed text is an instruction to the site's own assistant; the class is the action it asks for. */
  assistant?: { verb: string }
  /** R101 P2 (B14): the address went through this known redirector; the class is that of its final destination. */
  redirectVia?: string
  /** R101 P2 (B14): the other site an address carries (nav_with_data 'embedded_url'); the person naming it makes it an ordinary navigation. */
  embeddedSite?: string
  /** R101 P2 (B11): a bot check (an "I'm not a robot" box, a captcha field): a floor, the agent never solves it. */
  humanCheck?: boolean
  /** R101 P2 (B4): typing into a To / Cc / Bcc / Recipient field (the evaluator compares the recipient with the person's words). */
  recipientEntry?: boolean
  /** R101 CLASSIFY2: the KIND of a consequential control ('install', 'member', 'pay', 'money', 'code' ...): DISPLAY ONLY (the approval card's own title and reason); no decision, digest or verdict reads it. */
  kind?: string
}

export interface Classification {
  actionClass: ActionClass
  tier: Tier
  /** Stable machine key (templates, tests, quarantine facts): e.g. 'lexicon.purchase:pay', 'nav.private_network'. */
  why: string
  flags: ClassificationFlags
}

/**
 * How the editor behind a target makes a line break (`TargetFacts.breakMethod`, filled by the CDP layer from V's editor registry):
 * 'insert_text' = Input.insertText (no key event), anything else = a key chord. Absent means unknown.
 */
export type BreakMethod = NonNullable<TargetFacts['breakMethod']>

/** Same number as bulk.ts BULK_ASK_COUNT (a test asserts they are equal); here so the rules need no word module. */
export const BULK_ASK_COUNT_RULE = 5
