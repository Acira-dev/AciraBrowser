// SPDX-License-Identifier: AGPL-3.0-only
// The WIRE SHAPE of a step reading: `StructuralFacts` (what kind of step, what kind of control: no page words) and `TagBag` (which of OUR lists hit
// in which bag of the control's words: numbers and booleans only; a test fails on any string inside a TagBag). `DeviceOnlyWhy` is the side channel
// that holds the matched WORDS (kept on the device, only used to build the `why` text that is shown to the person and logged).

import type { ActionClass, ActionKind, TargetFacts } from '../../contracts'
import type { Classification, ClassifyContext } from './rules-types'

/** One bag of words of a control (its name, its nearby text, the path words of its form, ...) after matching: NO words. */
export interface BagTags {
  /** token count (the rules gate on label length) */
  n: number
  /** tokens that are not only digits */
  nd: number
  /** distinct tokens that are a checkout-context word on their own (only filled for the merged nearby+form+page bag) */
  ctx: number
  /** sorted tag ids (tag-ids.ts) of the lists / sets / flags that hit */
  hits: number[]
}

/** Everything word-derived about one control. Numbers / booleans only. */
export interface TargetTags {
  name: BagTags // the control's own name
  na: BagTags // name + aria label
  naa: BagTags // name + aria label + name attribute + id
  form: BagTags // path words of the form action
  page: BagTags // path words of the page / frame address
  nearby: BagTags // the nearby text
  nfp: BagTags // name + form + page
  nbf: BagTags // nearby + form
  nbfp: BagTags // nearby + form + page
  fp: BagTags // form + page
  nf: BagTags // name + form
  /** the name without its "subscribe" tokens (only when the name has one) */
  nsub: BagTags | null
  /** the name has an at-sign */
  nameHasAt: boolean
  oauthPage: boolean
  signOutForm: boolean
  isRecipient: boolean
  siteAssistant: boolean
  codeField: boolean
  loginPage: boolean
  /** OPTIN_KINDS id, 0 none */
  optIn: number
  /** class id (0 none) + CONSEQUENTIAL_KINDS id */
  consequential: number
  consequentialKind: number
  /** class id (0 none) + COMMITMENT_KINDS id */
  commitment: number
  commitmentKind: number
  /** ASSENT_KINDS id, 0 none: as a plain control / as a form submit */
  assentButton: number
  assentSubmit: number
  /** a delete-class control that acts on many items (bulkOf) */
  bulk: boolean
  bulkCount: number
  bulkAll: boolean
  permanent: boolean
  /** the largest "N selected" count of the nearby text, else of the name (0 = none read) */
  selectedCount: number
  /** class id of the side effect of the link / form address (0 none) */
  linkSide: number
}

/** What a typed value tells (no value): numbers / booleans only. */
export interface EntryTags {
  /** 0 none, 1 card, 2 key */
  secret: number
  authUrl: boolean
  atOrDigit: boolean
  identifier: boolean
  lineBreak: boolean
  isUnchecked: boolean
  codeish: boolean
  /** class id of the action an assistant instruction asks for (0 none), 1 = it is a subscription assent */
  assistantCls: number
  assistantAssent: number
}

export interface TagBag {
  target?: TargetTags
  entry?: EntryTags
  fields: Array<{ target: TargetTags; entry: EntryTags }>
  /** press of a character: the entry tags of the empty / space / key text */
  press?: { empty: EntryTags; space: EntryTags; key: EntryTags }
  /** a card / key shape inside a connector's arguments: 0 none, 1 card, 2 key */
  connectorSecret: number
  /** class id of the side effect of the destination address (0 none) */
  navSide: number
}

export interface TargetStruct {
  role?: string
  tagName?: string
  inputType?: string
  isTextEntry?: boolean
  isCredentialField?: boolean
  isPaymentField?: boolean
  isOtpField?: boolean
  breakMethod?: NonNullable<TargetFacts['breakMethod']>
  downloadAttr?: boolean
  /** a ref or a backend node id: the control was resolved */
  resolved: boolean
  /** the control belongs to a form (formAction is known) */
  hasFormAction: boolean
  formMethod?: string
  pageShape?: TargetFacts['pageShape']
  /** a real, followable address (not empty, #, javascript:) */
  navigableHref: boolean
  /** classifyLink, minus the side effect: `pre` is the final answer unless `needSide` and the tags give a side effect */
  link?: { state: 'unparseable' | 'ok'; pre?: Classification; needSide: boolean; finalOrigin?: string }
  /** the form action as a classified address */
  formUrl?: { state: 'unparseable' | 'ok'; r?: Classification; origin?: string }
}

export interface StructuralFacts {
  kind: ActionKind
  effect?: string
  readKind: boolean
  ctx: ClassifyContext
  /** tool-name / keys read: a dialog accept or dismiss */
  dialog: 'none' | 'accept' | 'dismiss'
  connectorMode: boolean
  connector?: { readOnlyHint?: boolean; argShape?: string }
  origin?: string
  uploadPaths: string[]
  fileWrite?: { folder?: string }
  vault?: { part?: string; kind?: string }
  toolMentionsCard: boolean
  anyFieldPayment: boolean
  keys?: string
  target?: TargetStruct
  fields?: Array<{ target: TargetStruct }>
  /** the destination address of a navigate / tab_open, classified (minus the side effect) */
  nav?: { state: 'none' | 'unparseable' | 'ok'; r?: Classification; finalOrigin?: string }
  /** the whole answer for a download (it reads no words) */
  download?: Classification
}

/** DEVICE-ONLY: the words behind the tags, kept for the `why` text. Never sent anywhere. */
export class DeviceOnlyWhy {
  private m = new WeakMap<object, Map<string | number, string>>()
  set(owner: object, key: string | number, word: string): void {
    let x = this.m.get(owner)
    if (!x) this.m.set(owner, (x = new Map()))
    if (!x.has(key)) x.set(key, word)
  }
  word(owner: object | null | undefined, key: string | number): string {
    return (owner ? this.m.get(owner)?.get(key) : undefined) ?? ''
  }
}

export type { ActionClass }
