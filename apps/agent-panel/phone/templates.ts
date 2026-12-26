// SPDX-License-Identifier: AGPL-3.0-only
// Phone approval text. Everything shown here comes from this table (keyed by the closed ActionClass set) plus the masked values the PC sent;
// never from model or page text. Plain words; never "approved"/"done" before it happened.

import { w } from './words'

export interface PhoneApproval {
  id: string
  runId: string
  digest: string
  actionClass: string
  tpl: string
  whyTpl: string
  values: Record<string, string | number | boolean>
  origin: string
  profile: { label: string; name: string; color?: string; emailMasked?: string }
  notInRequest: boolean
  choices: string[]
  expiresAt?: number
  /** Q-SEC2: a grouped approval's item labels (masked by the PC): everything the one yes covers. */
  groupItems?: string[]
  /** W-GAPS-C2: what the card may show of the approval's screenshot (decided by the PC from the recorded frame): 'available' = fetch it, 'sensitive' = a protected page (stays on the PC), 'withheld' = a saved login or card is on screen. */
  picture?: 'available' | 'sensitive' | 'withheld' | 'none'
  /** R101 S1: only the computer (or a phone paired over the encrypted relay) may Allow this one; the PC refuses it anywhere else. */
  needsComputer?: boolean
  /** B8: the PC's copy for the phone is not whole (something is cut, masked or hidden): no phone may Allow it, the relay-paired one included. */
  onComputerOnly?: boolean
}

/**
 * Q-SEC2 (board #3): what "Allow once" approves. These rows are always shown, first and whole (the PC sends them first and masked), and so is every
 * other value that is not plumbing; plumbing only fills the card up to OTHER_ROWS. Same list as desktop/agent/phone-server.cjs MATERIAL_KEYS.
 */
export const MATERIAL_KEYS: readonly string[] = ['hiddenWarning', 'amount', 'merchant', 'orderTotal', 'recipient', 'hiddenRecipient', 'recipientCount', 'destination', 'formDestination', 'text', 'keys', 'message', 'messageEnd', 'messageHidden', 'messageSecret', 'messageUnread', 'form', 'files', 'fileCount',
  'object', 'objectState', 'objectCount', 'items', 'itemCount', 'itemMore', 'connector', 'toolChanged', 'args', 'agentTask', 'extras',
  'account', 'signedInAs', 'askedFor', 'held_count', 'held_0', 'held_1', 'held_2', 'held_3', 'held_4', 'held_5', 'card', 'count']
const MATERIAL = new Set(MATERIAL_KEYS)
const OTHER_ROWS = 6

/**
 * THE rule of both surfaces (the same list in desktop/agent/phone-server.cjs and agent-core mcp/integrations/channels/messages.ts): a value is a fact of the step unless it is named here as plumbing. A card
 * that leaves out any fact offers no Allow, so a value the runtime adds later counts as a fact until someone decides otherwise.
 */
export const PLUMBING_KEYS: readonly string[] = [
  'tool', 'kind', 'role', 'schemaHash', 'argShape', 'digest', 'argValues', 'argList', 'argMore', 'itemsAll', 'connectorCatalogId', 'connectorFamily', 'toolRead', 'shortened', 'messageLength', 'fieldCount', 'step', 'total', 'worker',
]
const PLUMBING = new Set(PLUMBING_KEYS)

export function isPlumbing(key: string, values: Record<string, unknown>): boolean {
  if (PLUMBING.has(key)) return true
  if (key !== 'url') return false
  // the copy of the destination, or the address of the page the step is on (what it sends to is `destination`)
  const { url, page, destination } = values
  return url === destination || (typeof url === 'string' && typeof page === 'string' && page !== '' && (url === page || url.startsWith(`${page}/`)))
}

/** Copies of a value this page does not put together: seen only when the PC did not rename them, so the card would not hold the whole value. */
const UNRENDERED = ['argAll', 'fieldList', 'messageAll', 'formAll']

/**
 * B4: does this card hold every material fact, whole, in rows the page draws? Judged by the page itself as well as by the PC: a message that is only its beginning and end, a list
 * with items left out, a message or an object nobody could read, or a material value the page cannot draw means no Allow here.
 */
export function shownWholeOnPhone(approval: Pick<PhoneApproval, 'values' | 'onComputerOnly'>): boolean {
  const v = approval.values
  if (approval.onComputerOnly === true) return false
  if (Number(v.messageHidden) > 0 || v.messageEnd !== undefined || v.messageSecret === true || v.messageUnread === true) return false
  if (Number(v.itemMore) > 0 || v.objectState === 'unreadable') return false
  if (typeof v.object === 'string' && Number(v.objectCount) > v.object.split('\n').filter(Boolean).length) return false
  if (UNRENDERED.some((k) => v[k] !== undefined)) return false
  const drawn = new Set(detailRows(v).map(([label]) => label))
  return Object.entries(v).every(([k, value]) => isPlumbing(k, v) || (['string', 'number', 'boolean'].includes(typeof value) && drawn.has(humanKey(k))))
}

const TITLES: Record<string, string> = {
  read: w('title.read', 'Read a page'),
  navigate: w('title.navigate', 'Open a page'),
  nav_new_origin: w('title.nav_new_origin', 'Go to a new website'),
  nav_with_data: w('title.nav_with_data', 'Open a page and send data with it'),
  input_text: w('title.input_text', 'Type text'),
  select: w('title.select', 'Choose an option'),
  click: w('title.click', 'Click something'),
  submit_form: w('title.submit_form', 'Submit a form'),
  send_message: w('title.send_message', 'Send a message'),
  post_public: w('title.post_public', 'Post publicly'),
  purchase: w('title.purchase', 'Place an order or pay'),
  subscribe: w('title.subscribe', 'Subscribe'),
  transfer: w('title.transfer', 'Move money'),
  delete: w('title.delete', 'Delete something'),
  account_change: w('title.account_change', 'Change account settings'),
  oauth_consent: w('title.oauth_consent', 'Give an app access to an account'),
  file_upload: w('title.file_upload', 'Upload a file'),
  file_download: w('title.file_download', 'Download a file'),
  credential_entry: w('title.credential_entry', 'Enter a password or secret'),
  payment_entry: w('title.payment_entry', 'Enter payment details'),
  credential_fill: w('title.credential_fill', 'Fill a saved login'),
  card_fill: w('title.card_fill', 'Fill a saved card'),
  account_switch: w('title.account_switch', 'Switch account'),
  dialog_accept: w('title.dialog_accept', 'Accept a page dialog'),
  tab_open: w('title.tab_open', 'Open a new tab'),
  connector_read: w('title.connector_read', 'Read from a connected app'),
  connector_write: w('title.connector_write', 'Change something in a connected app'),
  private_network: w('title.private_network', 'Open a page on your local network'),
  blocked_scheme: w('title.blocked_scheme', 'Open a blocked link'),
  unknown: w('title.unknown', 'Do something Acira could not classify'),
}

export function titleFor(actionClass: string): string {
  return TITLES[actionClass] ?? TITLES.unknown!
}

/** Short "who/where" line: the site the action happens on. */
export function whereFor(approval: PhoneApproval): string {
  try {
    return new URL(approval.origin).host
  } catch {
    return approval.origin || 'a page'
  }
}

/** "key: value" rows for the masked details: every fact (the listed ones first, never cut), then plumbing while the other rows are fewer than OTHER_ROWS. */
export function detailRows(values: Record<string, string | number | boolean>): Array<[string, string]> {
  const entries = Object.entries(values)
  const material = MATERIAL_KEYS.flatMap((k) => entries.filter(([key]) => key === k))
  const rest = entries.filter(([key]) => !MATERIAL.has(key))
  const facts = rest.filter(([key]) => !isPlumbing(key, values))
  const plumbing = rest.filter(([key]) => isPlumbing(key, values)).slice(0, Math.max(0, OTHER_ROWS - facts.length))
  return [...material, ...facts, ...plumbing].map(([key, value]) => [humanKey(key), String(value)] as [string, string])
}

function humanKey(key: string): string {
  if (key === 'hiddenWarning') return 'Warning'
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim()
  return spaced ? spaced[0]!.toUpperCase() + spaced.slice(1) : key
}

export const COPY = {
  empty: w('copy.empty', 'Nothing is waiting for you. This phone will buzz when Acira needs you.'),
  unpaired: w('copy.unpaired', 'This phone is not paired. In Acira on your PC open Settings, then Phone, and scan the QR code.'),
  // the bar's own word for the three states whose full sentence is the message below it (never the same sentence twice on one page)
  unpairedShort: w('copy.unpairedShort', 'Not paired'),
  revokedShort: w('copy.revokedShort', 'Removed'),
  clockShort: w('copy.clockShort', 'Clock is off'),
  needSecure: w('copy.needSecure', 'Away from home? Open the secure Acira page to reconnect.'),
  pairing: w('copy.pairing', 'Pairing with Acira...'),
  paired: w('copy.paired', 'Paired with Acira.'),
  connecting: w('copy.connecting', 'Connecting...'),
  connected: w('copy.connected', 'Connected'),
  viaLan: w('copy.viaLan', '(same Wi-Fi)'),
  viaRelay: w('copy.viaRelay', '(over the internet)'),
  reconnecting: w('copy.reconnecting', 'Reconnecting...'),
  revoked: w('copy.revoked', 'This phone was removed in Acira. Scan a new QR code to pair again.'),
  clock: w('copy.clock', 'The clock on this phone is off by more than a minute. Fix the time and reload.'),
  allow: w('copy.allow', 'Allow once'),
  deny: w('copy.deny', 'Deny'),
  stopTask: w('copy.stopTask', 'Stop this task'),
  stopAll: w('copy.stopAll', 'Stop all'),
  pauseAgent: w('copy.pauseAgent', 'Pause the agent'),
  paused: w('copy.paused', 'Everything stopped and the agent is paused. Resume it on the computer.'),
  sending: w('copy.sending', 'Sending...'),
  allowed: w('copy.allowed', 'Allowed once.'),
  denied: w('copy.denied', 'Denied.'),
  stopped: w('copy.stopped', 'Stop sent.'),
  already: w('copy.already', 'Already answered on another device.'),
  failed: w('copy.failed', 'Could not send that. Check the connection and try again.'),
  notInRequest: w('copy.notInRequest', 'Not in your request'),
  pictureAlt: w('copy.pictureAlt', 'The page, with the place this answer is about outlined in red'),
  pictureSensitive: w('copy.pictureSensitive', 'This page is protected. Its picture stays on your computer.'),
  pictureWithheld: w('copy.pictureWithheld', 'No picture: a saved login or card is on screen.'),
  pictureFailed: w('copy.pictureFailed', 'The picture could not be loaded. The details here are what you are answering.'),
  /** English fallback; the PC sends the sentence in the person's language (snapshot `onComputer`, a refusal's `text`). */
  onComputer: w('copy.onComputer', 'Approve this one on your computer, or re-pair this phone through Acira Cloud to approve everything from it.'),
  /** B4: the card does not hold the whole step: re-pairing would not change that, so only the first half of the sentence above. */
  reviewOnComputer: w('copy.reviewOnComputer', 'Approve this one on your computer.'),
} as const
