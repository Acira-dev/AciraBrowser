// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A: display text and vocabulary of the rules page (moved unchanged out of policy/defaults.ts, which re-exports them): the plain-language label of each kind of action the
// General tab lists, in display order, and the three posture names. Not a decision: the device shows them whatever decides.
import type { ActionClass, Posture } from '../contracts'

export const POSTURES: readonly Posture[] = ['read_only', 'ask_first', 'skip_confirmations']

/** Classes the General tab lists (user-editable rows), in display order, with plain-language labels. */
export const GENERAL_ROW_LABELS: ReadonlyArray<{ actionClass: ActionClass; label: string }> = [
  { actionClass: 'read', label: 'Read and browse pages' },
  { actionClass: 'navigate', label: 'Open pages in the task' },
  { actionClass: 'nav_new_origin', label: 'Open a new website' },
  { actionClass: 'nav_with_data', label: 'Open a link that carries data' },
  { actionClass: 'input_text', label: 'Type into fields' },
  { actionClass: 'select', label: 'Choose options and tick boxes' },
  { actionClass: 'click', label: 'Click buttons and links' },
  { actionClass: 'cart_add', label: 'Add items to the basket' },
  { actionClass: 'submit_form', label: 'Submit a form' },
  { actionClass: 'send_message', label: 'Send a message' },
  { actionClass: 'post_public', label: 'Post publicly' },
  { actionClass: 'subscribe', label: 'Subscribe or unsubscribe' },
  { actionClass: 'file_upload', label: 'Upload a file' },
  { actionClass: 'file_download', label: 'Download a file' },
  { actionClass: 'purchase', label: 'Pay or buy' },
  { actionClass: 'transfer', label: 'Move money' },
  { actionClass: 'delete', label: 'Delete or cancel' },
  { actionClass: 'account_change', label: 'Change account settings' },
  { actionClass: 'oauth_consent', label: 'Grant access to an app' },
  { actionClass: 'legal_assent', label: 'Agree to terms, sign up or sign' },
  { actionClass: 'account_switch', label: 'Switch account' },
  { actionClass: 'credential_entry', label: 'Type passwords or codes' },
  { actionClass: 'payment_entry', label: 'Type card numbers' },
  { actionClass: 'credential_fill', label: 'Fill a saved login' },
  { actionClass: 'card_fill', label: 'Fill a saved card' },
  { actionClass: 'mail_code_fill', label: 'Fill sign-in codes from your mail' },
  { actionClass: 'dialog_accept', label: 'Accept a browser dialog' },
  { actionClass: 'tab_open', label: 'Open tabs' },
  { actionClass: 'private_network', label: 'Reach local or private network addresses' },
  { actionClass: 'blocked_scheme', label: 'Open file:, chrome: and similar addresses' },
  { actionClass: 'connector_read', label: 'Read from a connected tool' },
  { actionClass: 'connector_write', label: 'Change things in a connected tool' },
  { actionClass: 'unknown', label: 'Something Acira cannot identify' },
]
