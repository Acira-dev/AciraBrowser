// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side: the signed envelope (a DPoP-like proof by the install key). Mirrors the server's src/protocol/envelope.ts and src/crypto/proof.ts:
// canonical JSON (sorted keys, no whitespace), body_hash = base64url(sha256(canonical(body))), signature over `acira-guard-req-v1\n` + canonical(envelope without sig/body).
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto'
import type { InstallIdentity } from './install-key'
import { isPageTriggeredDecision } from '../page-triggered' // PERF3

export const PROTOCOL_VERSION = 1
export const REQUEST_SIG_PREFIX = 'acira-guard-req-v1\n'
export const OFFLINE_SIG_PREFIX = 'acira-guard-offline-v1\n'

export const GUARD_CALLS = ['register_install', 'permit', 'decide_ask', 'decide_step', 'decide_case', 'decide_request', 'decide', 'record_answer', 'end_task', 'keep_alive', 'tables', 'explain_site', 'report_offline', 'report_telemetry'] as const
export type GuardCall = (typeof GUARD_CALLS)[number]
/** Calls that belong to one task (task id + strictly increasing sequence number from 1). The others carry seq 0 and no task. */
export const TASK_CALLS: readonly GuardCall[] = ['permit', 'decide_ask', 'decide_step', 'decide_case', 'decide_request', 'decide', 'record_answer', 'end_task', 'keep_alive']

/** Canonical JSON: sorted keys, no whitespace, plain JSON values only; anything else throws. */
export function canonicalize(v: unknown): string {
  if (v === null) return 'null'
  switch (typeof v) {
    case 'boolean': return v ? 'true' : 'false'
    case 'number': if (!Number.isFinite(v)) throw new Error('canonical: non-finite number'); return JSON.stringify(v)
    case 'string': return JSON.stringify(v)
    case 'object': {
      if (Array.isArray(v)) return '[' + v.map(canonicalize).join(',') + ']'
      const rec = v as Record<string, unknown>
      const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort()
      return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(rec[k])).join(',') + '}'
    }
    default: throw new Error('canonical: unsupported type')
  }
}

export const bodyHash = (body: unknown): string => createHash('sha256').update(canonicalize(body), 'utf8').digest('base64url')

export interface EnvelopeFields {
  v: number; call: GuardCall; install_id: string; session_ref: string; task_id?: string; seq: number; nonce: string; ts: number; rid?: string
}
export type SignedEnvelope = EnvelopeFields & { body_hash: string; sig: string; body: unknown }

/** The exact bytes the install key signs. */
export function proofBytes(env: Record<string, unknown>): Buffer {
  const { sig: _s, body: _b, ...rest } = env
  return Buffer.from(REQUEST_SIG_PREFIX + canonicalize(rest), 'utf8')
}

export function signEnvelope(identity: InstallIdentity, fields: Omit<EnvelopeFields, 'v' | 'install_id'>, body: unknown): SignedEnvelope {
  const unsigned = { v: PROTOCOL_VERSION, install_id: identity.installId, ...fields, body_hash: bodyHash(body) }
  return { ...unsigned, sig: identity.sign(proofBytes(unsigned)), body }
}

/** Used by tests only (the server does the real check): the signature is by this public key AND the body matches its hash. */
export function verifyEnvelope(publicKeyB64u: string, env: Record<string, unknown>): boolean {
  try {
    if (typeof env.sig !== 'string' || typeof env.body_hash !== 'string') return false
    if (bodyHash(env.body) !== env.body_hash) return false
    const raw = Buffer.from(publicKeyB64u, 'base64url')
    const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' })
    return edVerify(null, proofBytes(env), key, Buffer.from(env.sig, 'base64url'))
  } catch { return false }
}

export type GuardErrorCode =
  | 'refused' | 'slow_down' | 'seq_conflict' | 'seq_stale' | 'task_unknown' | 'task_ended' | 'expired' | 'ceiling'
  | 'none_left' | 'too_many_running' | 'device_revoked' | 'late_cap' | 'task_exists' | 'scope_mismatch' | 'ledger_unreachable' | 'not_moved_yet' | 'sign_in_required' | 'second_step_required' | 'stale_nonce' | 'install_unknown' | 'internal' // FIX15: install_unknown = the server holds no registration for this install (its state was lost): register again, retry once
export type GuardResponse =
  | { ok: true; call: GuardCall; seq: number; rid?: string; body: unknown; next_nonce: string; server_time: number; attest?: { kid: string; sig: string }; chain?: unknown } // FIX4 (R3-02): the signature of a decision answer; KEY1: `chain` = the server's certificates + revocation list (net/key-chain.ts)
  | { ok: false; error: GuardErrorCode; rid?: string; next_nonce?: string; server_time: number; retry_after_ms?: number; /** CREDIT1: additive and unsigned, display only: the `ceiling` was the credits running out */ credits_out?: true; attest?: { kid: string; sig: string }; chain?: unknown } // PERF2: a `slow_down` names its pause (inside the signed body); KEY1: chain

// ---- PERF2: one frame for many calls (the server's twin: services/acira-guard/src/protocol/envelope.ts) -------------------------------------------------------------------------------------------
// The calls waiting in the queue (at most FRAME_MAX_CALLS) go in ONE frame: `{ frame: 1, v, install_id, task_id, nonce, ts, rid, sig, calls: [envelope, ...] }`. Each envelope is today's signed envelope (its own seq, rid, body
// hash and install-key signature) and carries the frame's nonce. The frame's `sig` covers the header and the ORDERED list of the envelopes' signatures: nothing can be dropped, reordered or swapped in transit.
export const FRAME_MAX_CALLS = 16
export const FRAME_SIG_PREFIX = 'acira-guard-frame-req-v1\n'
/** The calls that may ride a frame (the ones whose answer is signed per call); permit, end_task and every call without a task go alone. */
export const FRAME_CALLS: readonly GuardCall[] = ['decide_ask', 'decide_step', 'decide_case', 'decide_request', 'decide', 'record_answer', 'keep_alive']
/**
 * PERF2 (RULED 10 Dec 2026 by the team): a HELD PAGE REQUEST, read from the call itself (nothing new is sent; the server reads the same marks in the signed body): `decide_request`, the generic `decide` with
 * method `request`, or the sentinel's `decide_ask` (point `sentinel` or `held`). It has its own count and cap on the server (default 600 a task).
 */
export function isHeldRequest(call: string, body: unknown): boolean {
  const b = body as { m?: unknown; point?: unknown } | null
  if (call === 'decide_request') return true
  if (call === 'decide') return !!b && (b.m === 'request' || isPageTriggeredDecision(call, body)) // PERF3: + the click-effect answer and the observed-egress case of a held request (guard/page-triggered.ts)
  if (call === 'decide_ask') return !!b && (b.point === 'sentinel' || b.point === 'held')
  return false
}
export interface FrameHead { frame: 1; v: number; install_id: string; task_id: string; nonce: string; ts: number; rid: string }
export type SignedFrame = FrameHead & { sig: string; calls: SignedEnvelope[] }
export function frameProofBytes(head: Record<string, unknown>, subSigs: readonly string[]): Buffer {
  const { sig: _s, calls: _c, ...rest } = head
  return Buffer.from(FRAME_SIG_PREFIX + canonicalize({ ...rest, subs: subSigs }), 'utf8')
}
export function signFrame(identity: InstallIdentity, head: Omit<FrameHead, 'frame' | 'v' | 'install_id'>, calls: SignedEnvelope[]): SignedFrame {
  const h: FrameHead = { frame: 1, v: PROTOCOL_VERSION, install_id: identity.installId, ...head }
  return { ...h, sig: identity.sign(frameProofBytes(h as unknown as Record<string, unknown>, calls.map((c) => c.sig))), calls }
}
/** The answer to a frame: one signed document over the list of the per-call answer documents (net/signed.ts `checkFrameAnswer`). */
export type FrameSubAnswer = { ok: true; call?: string; seq?: number; rid?: string; body: unknown } | { ok: false; error: GuardErrorCode; rid?: string; credits_out?: true }
export interface FrameResponse { ok: true; frame: 1; rid: string; answers: FrameSubAnswer[]; next_nonce: string; server_time: number; attest: { kid: string; sig: string } }
