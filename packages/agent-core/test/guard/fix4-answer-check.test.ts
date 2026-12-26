// SPDX-License-Identifier: AGPL-3.0-only
// FIX4 item 1 (REVIEW3 R3-02): `checkAnswer` (net/signed.ts) field by field. A genuine answer (signed with a test key generated here) is accepted; changing ANY one thing the signature covers is refused:
// the task, the sequence number (replay of an old answer), the rid, the nonce, the call, the method, the digest of the record asked, the answer body (one bit), the key, a missing signature.
import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalize, bodyHash } from '../../src/guard/net/envelope'
import { ANSWER_DOMAIN, answerDocOf, checkAnswer } from '../../src/guard/net/signed'
import type { AnswerExpect } from '../../src/guard/net/signed'

const mk = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url')
  return { keys: [{ kid: 'k1', public_key: raw, purposes: ['answer'] }], sign: (doc: unknown) => sign(null, Buffer.from(ANSWER_DOMAIN + canonicalize(doc)), privateKey).toString('base64url') }
}
const record = { m: 'doubt', i: { reason: 'why.x', onlyC1: true } }
const expectOf = (over: Partial<AnswerExpect> = {}): AnswerExpect => ({ taskId: 'run-1', seq: 7, rid: 'rid-abc', nonce: 'nonce-1', call: 'decide', requestBody: record, requestHash: bodyHash(record), ...over })
const answer = { kind: 'block', facts: { a: 1 } }

describe('checkAnswer: every part of what is signed matters', () => {
  const k = mk()
  const genuine = (e = expectOf(), body: unknown = answer) => ({ body, attest: { kid: 'k1', sig: k.sign(answerDocOf(e, body)) } })

  it('the genuine answer is accepted', () => {
    expect(checkAnswer(genuine(), expectOf(), k.keys)).toEqual({ ok: true })
  })
  it.each([
    ['another task', { taskId: 'run-2' }],
    ['no task (an app-level call)', { taskId: null }],
    ['another sequence number (a replay of an old answer)', { seq: 6 }],
    ['another rid', { rid: 'rid-xyz' }],
    ['another nonce', { nonce: 'nonce-2' }],
    ['another call', { call: 'explain_site' as const }],
    ['another method', { requestBody: { ...record, m: 'heldDoubt' } }],
    ['the digest of another record', { requestHash: bodyHash({ ...record, i: { reason: 'why.y', onlyC1: true } }) }],
  ] as const)('refused when the answer was signed for %s', (_name, over) => {
    // the answer was signed for the call in `over`; the device asks about its own call
    const a = genuine(expectOf(over as Partial<AnswerExpect>))
    expect(checkAnswer(a, expectOf(), k.keys)).toEqual({ ok: false, reason: 'bad_signature' })
  })
  it('refused when the body changed by one bit', () => {
    const a = genuine()
    const text = JSON.stringify(a.body)
    const flipped = JSON.parse(text.replace('block', 'bloCk'))
    expect(checkAnswer({ ...a, body: flipped }, expectOf(), k.keys)).toEqual({ ok: false, reason: 'bad_signature' })
    expect(checkAnswer({ ...a, body: { ...answer, facts: { a: 2 } } }, expectOf(), k.keys)).toEqual({ ok: false, reason: 'bad_signature' })
  })
  it('refused: missing signature, unknown key id, another key, a damaged signature, garbage', () => {
    const a = genuine()
    expect(checkAnswer({ body: a.body }, expectOf(), k.keys)).toEqual({ ok: false, reason: 'missing' })
    expect(checkAnswer({ ...a, attest: { kid: 'k1' } }, expectOf(), k.keys)).toEqual({ ok: false, reason: 'missing' })
    expect(checkAnswer(null, expectOf(), k.keys)).toEqual({ ok: false, reason: 'missing' })
    expect(checkAnswer({ ...a, attest: { kid: 'k9', sig: a.attest.sig } }, expectOf(), k.keys)).toEqual({ ok: false, reason: 'bad_signature' })
    expect(checkAnswer(a, expectOf(), mk().keys)).toEqual({ ok: false, reason: 'bad_signature' }) // another key under the same id
    expect(checkAnswer({ ...a, attest: { kid: 'k1', sig: a.attest.sig.slice(0, 80) } }, expectOf(), k.keys)).toEqual({ ok: false, reason: 'bad_signature' })
    expect(checkAnswer(a, expectOf(), [])).toEqual({ ok: false, reason: 'bad_signature' }) // no pinned keys: nothing verifies
    expect(checkAnswer({ ...a, attest: { kid: 'k1', sig: 7 } }, expectOf(), k.keys)).toEqual({ ok: false, reason: 'missing' })
  })
  it('a signature made for the permit, receipt or tables domain is not an answer signature', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url')
    const doc = answerDocOf(expectOf(), answer)
    for (const domain of ['acira-guard-permit-v1\n', 'acira-guard-receipt-v1\n', 'acira-guard-tables-v1\n']) {
      const sig = sign(null, Buffer.from(domain + canonicalize(doc)), privateKey).toString('base64url')
      expect(checkAnswer({ body: answer, attest: { kid: 'k1', sig } }, expectOf(), [{ kid: 'k1', public_key: raw }])).toEqual({ ok: false, reason: 'bad_signature' })
    }
  })
})
