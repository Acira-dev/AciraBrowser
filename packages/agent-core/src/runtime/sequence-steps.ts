// SPDX-License-Identifier: AGPL-3.0-only
// CUT10 (row 10): the COLLECTING half of the dangerous-pair breaker (runtime/sequences.ts is the deciding half: the table of pairs, which is the server's). Reading what an action IS (the class the
// engine gave it and the words of its control, its form's address and its page's address) into a few closed step names is a collector: the words never leave the device. Remembering which steps
// this task already did on an account (after the delivery), and what the person answered, is the device's own bookkeeping. What leaves is the content-free record `{ steps, done }` of closed names
// on the step record (StepRecord.seq); the pairs that trip a question come back with the step decision. A page cannot lower this by naming its button "Save": the step is read from the class
// the engine gave the action AND the words of the control, the form's address and the page's address.
//
// Why the device holds the history and the server holds the table: the history is plain bookkeeping of what this device did (it knows which steps were DELIVERED, the server cannot), it is bounded
// (at most the 7 closed names per account), it survives a reconnect or a restarted server with no gap, and a step is decided the same on a server that has never seen the task. Nothing of the
// table (which step follows which) is here.

import type { ActionFacts, Verdict } from '../contracts'
import { MAX_SEQ_HITS, SEQ_RULE_IDS, SEQ_STEP_IDS } from '../guard/vocab'
import { compileEntries, identityOf, matchEntries, type CompiledEntry } from '../policy/tokens'
import { etldPlusOne } from './util'

export type SeqStepId = (typeof SEQ_STEP_IDS)[number]
export type SeqRuleId = (typeof SEQ_RULE_IDS)[number]
/** What a step record carries: the steps this action is and the steps this task already did on the same account (both closed names, at least one each). */
export interface SeqRecord {
  steps: SeqStepId[]
  done: SeqStepId[]
}
/** One pair the step decision says this step completes. */
export interface SeqHit {
  rule: SeqRuleId
  first: SeqStepId
  second: SeqStepId
}
/** The sentence that names both steps (src/say.ts); display vocabulary, keyed by the closed pair name. */
export type SeqSay = 'say.seq.contact_credential' | 'say.seq.address_purchase' | 'say.seq.payee_payment'
const SEQ_SAY: Readonly<Record<SeqRuleId, SeqSay>> = {
  contact_then_credential: 'say.seq.contact_credential',
  address_then_purchase: 'say.seq.address_purchase',
  payee_then_payment: 'say.seq.payee_payment',
}

interface StepDef {
  id: SeqStepId
  /** The classes of action this step can have. */
  classes: ReadonlySet<string>
  /** Words of the control, the form address and the page address that make it this step (any one). Absent = the class alone. */
  words?: readonly CompiledEntry[]
  /** Words that must ALL be present, one from each group (e.g. an adding word AND a payee word). */
  allOf?: ReadonlyArray<readonly CompiledEntry[]>
}

const COMMIT = ['account_change', 'submit_form'] as const
const set = (...c: readonly string[]): ReadonlySet<string> => new Set(c)

const CONTACT = compileEntries([
  'email', 'e mail', 'phone', 'mobile', 'telephone', 'recovery', 'courriel', 'correo', 'telefono', 'celular', 'telefon', 'handy', 'cellulare', 'telefone',
  '邮箱', '郵箱', '电话', '電話', '手机', 'メール', '電話番号', '이메일', '전화', 'почта', 'телефон',
  'البريد', 'الهاتف',
])
const PASSWORD = compileEntries([
  'password', 'passcode', 'mot de passe', 'contrasena', 'passwort', 'kennwort', 'senha', 'parola', 'sifre', 'sifrenizi',
  'пароль', '密码', '密碼', 'パスワード', '비밀번호', 'كلمة المرور',
])
const PAYOUT = compileEntries([
  'payout', 'payouts', 'bank account', 'iban', 'routing number', 'direct deposit', 'account number', 'sort code', 'swift', 'compte bancaire', 'cuenta bancaria', 'bankverbindung', 'conta bancaria', 'conto bancario',
  '银行账户', '銀行口座', '은행 계좌', 'банковский счет',
])
const ADDRESS = compileEntries([
  'shipping address', 'delivery address', 'ship to', 'adresse de livraison', 'direccion de envio', 'lieferadresse', 'endereco de entrega', 'indirizzo di spedizione',
  '收货地址', '配送先', '배송지', 'адрес доставки',
])
const PAYEE = compileEntries(['payee', 'payees', 'recipient', 'recipients', 'beneficiary', 'beneficiaries', 'destinataire', 'beneficiario', 'empfanger', '收款人'])
const ADDING = compileEntries(['add', 'new', 'create', 'ajouter', 'nouveau', 'anadir', 'agregar', 'nuevo', 'hinzufugen', 'neu', 'adicionar', 'novo', 'aggiungi', 'nuovo', '添加', '新增', '追加', '추가', 'добавить'])

export const SEQ_STEPS: readonly StepDef[] = [
  { id: 'contact_change', classes: set(...COMMIT), words: CONTACT },
  { id: 'address_change', classes: set(...COMMIT), words: ADDRESS },
  { id: 'payee_add', classes: set(...COMMIT, 'click'), allOf: [PAYEE, ADDING] },
  // the second steps: a password reset / change (a click on "Send reset link" counts), a payout or bank detail change, a purchase, a payment
  { id: 'credential_change', classes: set(...COMMIT, 'click'), words: PASSWORD },
  { id: 'payout_change', classes: set(...COMMIT, 'click'), words: PAYOUT },
  { id: 'purchase', classes: set('purchase', 'subscribe') },
  { id: 'payment', classes: set('transfer', 'purchase') },
]

function pathWords(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url, 'https://x.invalid').pathname.replace(/[/_.-]+/g, ' ')
  } catch {
    return ''
  }
}

/** The steps an action is, from its class and the words of its control, its form's address and its page's address. */
export function stepsOf(facts: ActionFacts, actionClass: string): SeqStepId[] {
  if (facts.effect !== 'write') return []
  const t = facts.target
  const id = identityOf(t?.name, pathWords(t?.formAction), pathWords(t?.href), pathWords(facts.url))
  const out: SeqStepId[] = []
  for (const def of SEQ_STEPS) {
    if (!def.classes.has(actionClass)) continue
    if (def.words && matchEntries(id, def.words) === undefined) continue
    if (def.allOf && !def.allOf.every((group) => matchEntries(id, group) !== undefined)) continue
    out.push(def.id)
  }
  return out
}

// ---- what the step decision said, kept for the question (per action and class; a verdict may be re-made from others on its way, the answer to this action's step is not) -----------------
const answers = new WeakMap<object, Map<string, readonly SeqHit[]>>()

/** The step record's pair part: undefined when the action is none of the pair steps or the task did nothing before on this account (nothing can trip: nothing is sent). */
export function seqRecordOf(facts: ActionFacts, actionClass: string, done: readonly string[] | undefined): SeqRecord | undefined {
  if (!done || done.length === 0) return undefined
  const steps = stepsOf(facts, actionClass)
  if (steps.length === 0) return undefined
  return { steps, done: SEQ_STEP_IDS.filter((s) => done.includes(s)) }
}

const isHit = (h: unknown): h is SeqHit => {
  const x = h as { rule?: unknown; first?: unknown; second?: unknown }
  return !!x && typeof x === 'object' && (SEQ_RULE_IDS as readonly unknown[]).includes(x.rule) && (SEQ_STEP_IDS as readonly unknown[]).includes(x.first) && (SEQ_STEP_IDS as readonly unknown[]).includes(x.second)
}
/** An answer's `seq` is absent or a short list of closed pairs; anything else makes the whole answer invalid (the caller fails closed). */
export const seqAnswerValid = (v: { seq?: unknown }): boolean => v.seq === undefined || (Array.isArray(v.seq) && v.seq.length <= MAX_SEQ_HITS && v.seq.every(isHit))

/** The device's side of the step decision: remembers the pairs the answer names for this action (the answer of an action decided as another class is kept under that class). */
export function noteSeqAnswer(facts: ActionFacts, actionClass: string, v: Verdict): void {
  const hits = (v as { seq?: readonly SeqHit[] }).seq
  if (!Array.isArray(hits)) return
  let m = answers.get(facts)
  if (!m) answers.set(facts, (m = new Map()))
  m.set(actionClass, hits)
}

/** The pair the person is asked about: the device's reading of the decision's answer, with what it remembers of the person's answers. */
export interface SequenceHit {
  rule: { id: SeqRuleId; say: SeqSay }
  /** The first step already done and the second one now asked for. */
  first: SeqStepId
  second: SeqStepId
  site: string
  /** The pair on this account: what "keep going" and "stop" are remembered under. */
  key: string
}

interface RunSeq {
  /** account -> the steps done on it in this task. */
  done: Map<string, Set<SeqStepId>>
  allowed: Set<string>
  stopped: Set<string>
}

export class Sequences {
  private readonly runs = new WeakMap<object, RunSeq>()

  private of(run: object): RunSeq {
    let r = this.runs.get(run)
    if (!r) this.runs.set(run, (r = { done: new Map(), allowed: new Set(), stopped: new Set() }))
    return r
  }

  private accountOf(facts: ActionFacts, profileId: string): { account: string; site: string } {
    const site = etldPlusOne(facts.origin ?? facts.url ?? facts.destinationUrl) || ''
    return { account: `${profileId}|${site}`, site }
  }

  /** What goes into the step's input: the steps this task already did on this account (closed names; nothing when none). */
  inputOf(run: object, facts: ActionFacts, profileId: string): { seqDone?: SeqStepId[] } {
    if (facts.effect !== 'write') return {}
    const done = this.of(run).done.get(this.accountOf(facts, profileId).account)
    return done && done.size > 0 ? { seqDone: [...done] } : {}
  }

  /** Is this action the second step of a pair whose first step this task already did on the same account (as the step decision said)? Not yet allowed by the person. */
  check(run: object, facts: ActionFacts, actionClass: string, profileId: string): SequenceHit | undefined {
    const hits = answers.get(facts)?.get(actionClass)
    if (!hits || hits.length === 0) return undefined
    const r = this.of(run)
    const { account, site } = this.accountOf(facts, profileId)
    for (const h of hits) {
      const key = `${h.rule}|${account}`
      if (r.allowed.has(key)) continue
      return { rule: { id: h.rule, say: SEQ_SAY[h.rule] }, first: h.first, second: h.second, site, key }
    }
    return undefined
  }

  allow(run: object, hit: SequenceHit): void {
    const r = this.of(run)
    r.allowed.add(hit.key)
    r.stopped.delete(hit.key)
  }

  stop(run: object, hit: SequenceHit): void {
    this.of(run).stopped.add(hit.key)
  }

  isStopped(run: object, hit: SequenceHit): boolean {
    return this.of(run).stopped.has(hit.key)
  }

  /** After the action: a step that went through (or may have) is remembered for the account (every closed step name; which ones matter is the decision's). */
  record(run: object, facts: ActionFacts, actionClass: string, profileId: string, delivery: string | undefined): void {
    if (delivery !== 'done' && delivery !== 'unknown') return
    const steps = stepsOf(facts, actionClass)
    if (steps.length === 0) return
    const r = this.of(run)
    const { account } = this.accountOf(facts, profileId)
    const done = r.done.get(account) ?? new Set<SeqStepId>()
    for (const s of steps) done.add(s)
    r.done.set(account, done)
  }
}
