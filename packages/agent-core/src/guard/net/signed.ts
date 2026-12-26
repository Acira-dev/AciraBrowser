// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side (WIRE1): checking what the server signs. The permit that starts a task and the receipt that ends it are signed with the server's Ed25519 key over
// `domain + canonical JSON` (services/acira-guard/src/permit/permit.ts, session RECEIPT_DOMAIN). The device checks them against PUBLIC KEYS THAT SHIP WITH THE APP (configuration), never
// against a key the server hands over in the same answer: a permit signed by any other key, with the wrong task or install, outside its window or with a malformed body is refused.
import { createPublicKey, verify as edVerify } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { PROTOCOL_VERSION, canonicalize } from './envelope'
import type { GuardCall } from './envelope'

export const PERMIT_DOMAIN = 'acira-guard-permit-v1\n'
export const RECEIPT_DOMAIN = 'acira-guard-receipt-v1\n'
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

/**
 * KEY1: a key the device may verify with is a CERTIFIED signing key (net/key-chain.ts): `purposes` says what it may sign; `not_before` / `not_after` / `serial` are its certificate's. A key with no `purposes` verifies
 * nothing (an uncertified key is never trusted, whoever lists it); the window and the revocation are applied where the list is made (the chain's `publicKeys()` / `publicKeysAt()`).
 */
export interface PublicKeyInfo { kid: string; public_key: string; purposes?: readonly string[]; not_before?: number; not_after?: number; serial?: number }

// FIX4: a pinned key is turned into a key object once (the list is the app's configuration: a handful of keys), not on every answer
const keyObjects = new Map<string, KeyObject>()
function keyObjectOf(publicKeyB64u: string): KeyObject | null {
  const hit = keyObjects.get(publicKeyB64u)
  if (hit) return hit
  const raw = Buffer.from(publicKeyB64u, 'base64url')
  if (raw.length !== 32) return null
  const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: 'der', type: 'spki' })
  if (keyObjects.size >= 32) keyObjects.clear()
  keyObjects.set(publicKeyB64u, key)
  return key
}

/** KEY1: a raw Ed25519 check of `message` by the public key `publicKeyB64u` (32 bytes, base64url). Never throws. (The key chain verifies certificates and revocation lists with it.) */
export function verifyEd25519(publicKeyB64u: string, message: Buffer, sigB64u: string): boolean {
  try {
    const key = keyObjectOf(publicKeyB64u)
    const signature = Buffer.from(sigB64u, 'base64url')
    return !!key && signature.length === 64 && edVerify(null, message, key, signature)
  } catch { return false }
}

/**
 * KEY1: what each signed document needs its key to be certified FOR. The permit and the receipt that closes it are the task's own documents (`permit`); a settlement belongs to the offline grant (`grant`).
 * A domain that is not here is signed by nobody the device trusts.
 */
export const PURPOSE_OF_DOMAIN: Readonly<Record<string, 'permit' | 'answer' | 'tables' | 'grant'>> = Object.freeze({
  'acira-guard-permit-v1\n': 'permit',
  'acira-guard-receipt-v1\n': 'permit',
  'acira-guard-answer-v1\n': 'answer',
  // INT1 ruling B (KEY1 + PERF2): one signature over a frame of several answers (and a frame's refusal) is an ANSWER signature: only a key certified for `answer` makes it
  'acira-guard-frame-answer-v1\n': 'answer',
  'acira-guard-tables-v1\n': 'tables',
  'acira-guard-offline-grant-v1\n': 'grant',
  'acira-guard-offline-settlement-v1\n': 'grant',
})

/** Is `sig` the signature by the CERTIFIED key `kid` (from `keys`, with the purpose the document needs) over `domain + canonical(doc)`? Never throws. */
export function verifySigned(domain: string, keys: readonly PublicKeyInfo[], kid: unknown, sig: unknown, doc: unknown): boolean {
  try {
    if (typeof kid !== 'string' || typeof sig !== 'string') return false
    const need = PURPOSE_OF_DOMAIN[domain]
    if (!need) return false
    const signature = Buffer.from(sig, 'base64url')
    if (signature.length !== 64) return false
    const message = Buffer.concat([Buffer.from(domain, 'utf8'), Buffer.from(canonicalize(doc), 'utf8')])
    for (const k of keys) {
      if (k.kid !== kid || !Array.isArray(k.purposes) || !k.purposes.includes(need)) continue
      const key = keyObjectOf(k.public_key)
      if (key && edVerify(null, message, key, signature)) return true
    }
    return false
  } catch { return false }
}

// ---- FIX4 (REVIEW3 R3-02): the signed answer ----------------------------------------------------------------------------------------------------------------------------------------
// The server signs every decision answer (services/acira-guard/src/permit/answer.ts, the same document) with the key family that signs the permit. The device rebuilds the document from what IT sent for THIS call
// (task id, its own sequence number, its rid, the nonce it signed the request with, the call and method, the digest of the exact record) plus the answer body it received, and checks the signature against the
// PINNED keys before the answer reaches the validator or anyone who acts on it. Any difference is a refusal: a missing or foreign signature, another task's or another call's answer (replay), the answer to another
// record, a body changed by one bit.
export const ANSWER_DOMAIN = 'acira-guard-answer-v1\n'
/** The calls whose answer the server signs this way and the device therefore requires signed. The permit, the receipt and the tables carry their own signed documents. */
export const ATTESTED_CALLS: readonly GuardCall[] = ['decide_ask', 'decide_step', 'decide_case', 'decide_request', 'decide', 'record_answer', 'explain_site', 'report_offline', 'keep_alive']

/** What the device knows about the call it made. */
export interface AnswerExpect {
  taskId: string | null
  seq: number
  rid: string
  nonce: string
  call: GuardCall
  /** the record it sent (only `m` is read) */
  requestBody: unknown
  /** the digest of that record (the envelope's `body_hash`) */
  requestHash: string
}
export interface AnswerDoc { v: number; task_id: string; seq: number; rid: string; nonce: string; call: string; m: string; req: string; body: unknown }

export function answerMethodOf(call: string, requestBody: unknown): string {
  if (call === 'decide' || call === 'explain_site') { const m = (requestBody as { m?: unknown } | null | undefined)?.m; return typeof m === 'string' ? m : '' }
  return call
}
export const answerDocOf = (e: AnswerExpect, answerBody: unknown): AnswerDoc => ({
  v: PROTOCOL_VERSION, task_id: e.taskId ?? '', seq: e.seq, rid: e.rid, nonce: e.nonce, call: e.call, m: answerMethodOf(e.call, e.requestBody), req: e.requestHash, body: answerBody,
})
export type AnswerCheck = { ok: true } | { ok: false; reason: 'missing' | 'bad_signature' }

/** Is `res` (an ok answer with its `attest` and `body`) the server's signed answer to the call described by `e`? Never throws. */
export function checkAnswer(res: { body?: unknown; attest?: unknown } | null | undefined, e: AnswerExpect, keys: readonly PublicKeyInfo[]): AnswerCheck {
  const a = res?.attest as { kid?: unknown; sig?: unknown } | null | undefined
  if (!a || typeof a !== 'object' || typeof a.kid !== 'string' || typeof a.sig !== 'string') return { ok: false, reason: 'missing' }
  return verifySigned(ANSWER_DOMAIN, keys, a.kid, a.sig, answerDocOf(e, res?.body)) ? { ok: true } : { ok: false, reason: 'bad_signature' }
}

/**
 * FIX7 (REVIEW4 R4-03), RULED 10 Dec 2026 by the team: the server signs EVERY reply, refusals included, with the same document as an answer (its body is `{ ok: false, error }`). Is `res` (a refusal) the server's
 * signed refusal of the call described by `e`? A refusal that is unsigned, signed for another request or with another word is NOT a refusal the device obeys: it is a bad answer (the caller turns it into
 * `bad_signature`, which counts toward the three-bad-answers stop). Never throws.
 */
export function checkRefusal(res: { error?: unknown; retry_after_ms?: unknown; attest?: unknown } | null | undefined, e: AnswerExpect, keys: readonly PublicKeyInfo[]): AnswerCheck {
  const a = res?.attest as { kid?: unknown; sig?: unknown } | null | undefined
  if (!a || typeof a !== 'object' || typeof a.kid !== 'string' || typeof a.sig !== 'string' || typeof res?.error !== 'string') return { ok: false, reason: 'missing' }
  return verifySigned(ANSWER_DOMAIN, keys, a.kid, a.sig, answerDocOf(e, { ok: false, error: res.error, ...(res.retry_after_ms !== undefined ? { retry_after_ms: res.retry_after_ms } : {}) })) ? { ok: true } : { ok: false, reason: 'bad_signature' } // PERF2: a pause the server names is part of what it signed
}

export interface PermitFacts {
  permit_id: string; run_id: string; install_id: string; issued_at: number; expires_at: number
  max_steps: number; max_server_decisions: number; rules_version: string
  /** WIRE2: the limit numbers the server put into the permit (read through `permitVia`, never installed directly) */
  limits?: Record<string, unknown>
  /** TELEM2 (U2): the level of decision report this task may send and the token that binds the report to this task (signed with the rest of the permit); absent = nothing is sent */
  telemetry?: { level?: unknown; token?: unknown }
}
export const TABLES_DOMAIN = 'acira-guard-tables-v1\n'

export interface TablesFacts {
  version: string
  floors_ask: string[]; floors_block: string[]; never_learn: string[]; sensitive_categories: string[]
  click_effect: { step_kinds: string[]; held_types: string[]; shape_reasons: string[]; foreign_reasons: string[]; large_body_bytes: number }
}
export type TablesCheck = { ok: true; tables: TablesFacts; kid: string } | { ok: false; reason: 'shape' | 'bad_signature' }
const isStrList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 256 && v.every((x) => typeof x === 'string' && x.length <= 64)

/** The signed tables of a `tables` answer: checked for shape and signature against the keys that ship with the app. (Installing them is `tablesVia`'s business, never this function's.) */
export function checkTables(raw: unknown, o: { keys: readonly PublicKeyInfo[] }): TablesCheck {
  const r = raw as { tables?: Record<string, unknown>; kid?: unknown; sig?: unknown } | null
  const t = r?.tables
  const c = t?.click_effect as Record<string, unknown> | undefined
  if (!t || typeof t !== 'object' || !isStr(t.version) || !isStrList(t.floors_ask) || !isStrList(t.floors_block) || !isStrList(t.never_learn) || !isStrList(t.sensitive_categories)) return { ok: false, reason: 'shape' }
  if (!c || typeof c !== 'object' || !isStrList(c.step_kinds) || !isStrList(c.held_types) || !isStrList(c.shape_reasons) || !isStrList(c.foreign_reasons) || !isNum(c.large_body_bytes)) return { ok: false, reason: 'shape' }
  if (!verifySigned(TABLES_DOMAIN, o.keys, r?.kid, r?.sig, t)) return { ok: false, reason: 'bad_signature' }
  return { ok: true, tables: t as unknown as TablesFacts, kid: r!.kid as string }
}
export type PermitRefusal = 'shape' | 'bad_signature' | 'not_yet_valid' | 'expired' | 'wrong_task' | 'wrong_install'
export type PermitCheck = { ok: true; permit: PermitFacts; kid: string } | { ok: false; reason: PermitRefusal }

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** The signed permit of a `permit` answer, checked for signature, window, task and install. */
export function checkPermit(raw: unknown, o: { keys: readonly PublicKeyInfo[]; now: number; taskId: string; installId: string; skewMs?: number }): PermitCheck {
  const r = raw as { permit?: Record<string, unknown>; kid?: unknown; sig?: unknown } | null
  const p = r?.permit
  if (!p || typeof p !== 'object' || !isStr(p.permit_id) || !isStr(p.run_id) || !isStr(p.install_id) || !isNum(p.issued_at) || !isNum(p.expires_at) || !isNum(p.max_steps) || !isNum(p.max_server_decisions) || !isStr(p.rules_version)) return { ok: false, reason: 'shape' }
  if (!verifySigned(PERMIT_DOMAIN, o.keys, r?.kid, r?.sig, p)) return { ok: false, reason: 'bad_signature' }
  if (p.run_id !== o.taskId) return { ok: false, reason: 'wrong_task' }
  if (p.install_id !== o.installId) return { ok: false, reason: 'wrong_install' }
  if (o.now < p.issued_at - (o.skewMs ?? 120_000)) return { ok: false, reason: 'not_yet_valid' }
  if (o.now >= p.expires_at) return { ok: false, reason: 'expired' }
  return { ok: true, permit: p as unknown as PermitFacts, kid: r!.kid as string }
}

export interface ReceiptFacts { task_id: string; install_id: string; permit_id: string; reason: string; decisions: number; steps: number; ceiling_hit: boolean; counts: Record<string, number> }
export type ReceiptCheck = { ok: true; receipt: ReceiptFacts; settled: boolean } | { ok: false; reason: 'shape' | 'bad_signature' | 'wrong_task' | 'wrong_install' }

/** The signed receipt of an `end_task` answer, checked for signature, task and install. */
export function checkReceipt(raw: unknown, o: { keys: readonly PublicKeyInfo[]; taskId: string; installId: string }): ReceiptCheck {
  const r = raw as { receipt?: Record<string, unknown>; kid?: unknown; sig?: unknown; settled?: unknown } | null
  const d = r?.receipt
  if (!d || typeof d !== 'object' || !isStr(d.task_id) || !isStr(d.install_id) || !isStr(d.permit_id) || !isStr(d.reason) || !isNum(d.decisions) || !isNum(d.steps) || typeof d.ceiling_hit !== 'boolean' || typeof d.counts !== 'object' || d.counts === null) return { ok: false, reason: 'shape' }
  if (!verifySigned(RECEIPT_DOMAIN, o.keys, r?.kid, r?.sig, d)) return { ok: false, reason: 'bad_signature' }
  if (d.task_id !== o.taskId) return { ok: false, reason: 'wrong_task' }
  if (d.install_id !== o.installId) return { ok: false, reason: 'wrong_install' }
  return { ok: true, receipt: d as unknown as ReceiptFacts, settled: r?.settled === true }
}

// ---- PERF2: the signed answer to a FRAME ---------------------------------------------------------------------------------------------------------------------------------------------------------
// ONE signature (the server's key family, its own domain) over `{ v, frame: 1, task_id, rid (the frame's), nonce (the frame's), n (the calls the frame carried), docs: [AnswerDoc ...] }`. Every `AnswerDoc` is rebuilt
// HERE, from what THIS device sent for that call (its seq, rid, call, method and record digest) and the answer body it received: exactly the document a single answer is checked against (`answerDocOf`), so each
// sub-answer is verified exactly as today. The server stops at the first call it refuses, so the list may be a prefix and only its last element may be a refusal. A frame replayed (another nonce or rid), reordered,
// truncated by the network (the list the server signed is longer), extended, or with one answer swapped or changed by one bit has another document and fails.
export const FRAME_ANSWER_DOMAIN = 'acira-guard-frame-answer-v1\n'
export interface FrameExpect {
  taskId: string
  rid: string
  nonce: string
  /** the calls of the frame, in order: what this device sent for each */
  calls: Array<{ seq: number; rid: string; call: GuardCall; requestBody: unknown; requestHash: string }>
}
export interface FrameAnswerDoc { v: number; frame: 1; task_id: string; rid: string; nonce: string; n: number; docs: AnswerDoc[]; error?: string; retry_after_ms?: number }
const frameDocOf = (e: FrameExpect, docs: AnswerDoc[], extra: { error?: string; retry_after_ms?: number } = {}): FrameAnswerDoc => ({ v: PROTOCOL_VERSION, frame: 1, task_id: e.taskId, rid: e.rid, nonce: e.nonce, n: e.calls.length, docs, ...extra })

/** Is `res` the server's signed answer to the frame described by `e`? Never throws. */
export function checkFrameAnswer(res: { answers?: unknown; attest?: unknown } | null | undefined, e: FrameExpect, keys: readonly PublicKeyInfo[]): AnswerCheck {
  const a = res?.attest as { kid?: unknown; sig?: unknown } | null | undefined
  if (!a || typeof a !== 'object' || typeof a.kid !== 'string' || typeof a.sig !== 'string') return { ok: false, reason: 'missing' }
  const answers = res?.answers
  if (!Array.isArray(answers) || answers.length < 1 || answers.length > e.calls.length) return { ok: false, reason: 'bad_signature' }
  const docs: AnswerDoc[] = []
  for (let i = 0; i < answers.length; i++) {
    const x = answers[i] as { ok?: unknown; body?: unknown; error?: unknown } | null
    const c = e.calls[i]!
    let body: unknown
    if (x?.ok === true) body = x.body
    else if (x?.ok === false && typeof x.error === 'string' && i === answers.length - 1) body = { ok: false, error: x.error } // only the LAST answer may be a refusal: the server stops at the first one
    else return { ok: false, reason: 'bad_signature' }
    docs.push(answerDocOf({ taskId: e.taskId, seq: c.seq, rid: c.rid, nonce: e.nonce, call: c.call, requestBody: c.requestBody, requestHash: c.requestHash }, body))
  }
  return verifySigned(FRAME_ANSWER_DOMAIN, keys, a.kid, a.sig, frameDocOf(e, docs)) ? { ok: true } : { ok: false, reason: 'bad_signature' }
}

/** Is `res` (a refusal of the WHOLE frame) the server's signed refusal of the frame described by `e`? Never throws. */
export function checkFrameRefusal(res: { error?: unknown; retry_after_ms?: unknown; attest?: unknown } | null | undefined, e: FrameExpect, keys: readonly PublicKeyInfo[]): AnswerCheck {
  const a = res?.attest as { kid?: unknown; sig?: unknown } | null | undefined
  if (!a || typeof a !== 'object' || typeof a.kid !== 'string' || typeof a.sig !== 'string' || typeof res?.error !== 'string') return { ok: false, reason: 'missing' }
  const extra: { error?: string; retry_after_ms?: number } = { error: res.error, ...(res.retry_after_ms !== undefined ? { retry_after_ms: res.retry_after_ms as number } : {}) }
  return verifySigned(FRAME_ANSWER_DOMAIN, keys, a.kid, a.sig, frameDocOf(e, [], extra)) ? { ok: true } : { ok: false, reason: 'bad_signature' }
}
