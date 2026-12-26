// SPDX-License-Identifier: AGPL-3.0-only
// KEY1: the device tests' own helper for the chain (an INDEPENDENT implementation on node:crypto, so it also cross-checks the server's WebCrypto one): a test root, a signing key, certificates, revocation
// lists and bundles. Everything is made in memory per call; nothing is written, printed or committed. The roots are named `test-root-*` (the release gate refuses such a stamp).
import { generateKeyPairSync, sign as edSign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { canonicalize } from '../../src/guard/net/envelope'
import { CERT_DOMAIN, KEY_PURPOSES, REVOCATION_DOMAIN } from '../../src/guard/net/key-chain'
import type { ChainBundle, KeyPurpose, RootKey, SignedCert, SignedRevocation } from '../../src/guard/net/key-chain'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const rawOf = (k: KeyObject): string => k.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url')

export interface TestRoot { kid: string; pin: RootKey; privateKey: KeyObject }
export function makeRoot(kid = 'test-root-1'): TestRoot {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { kid, pin: { kid, public_key: rawOf(publicKey) }, privateKey }
}

export interface Signer { kid: string; public_key: string; privateKey: KeyObject; sign(domain: string, doc: unknown): string }
export function makeSigner(kid = 'k1'): Signer {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { kid, public_key: rawOf(publicKey), privateKey, sign: (domain, doc) => edSign(null, Buffer.from(domain + canonicalize(doc), 'utf8'), privateKey).toString('base64url') }
}

export interface CertOptions { serial?: number; notBefore?: number; notAfter?: number; purposes?: readonly KeyPurpose[]; now?: number }
export function certOf(root: TestRoot, signer: { kid: string; public_key: string }, o: CertOptions = {}): SignedCert {
  const now = o.now ?? Date.now()
  const not_before = o.notBefore ?? now - HOUR
  const cert = { v: 1 as const, kid: signer.kid, public_key: signer.public_key, purposes: [...(o.purposes ?? KEY_PURPOSES)], not_before, not_after: o.notAfter ?? not_before + HOUR + 30 * DAY, serial: o.serial ?? 1 }
  return { cert, root: root.kid, sig: edSign(null, Buffer.from(CERT_DOMAIN + canonicalize(cert), 'utf8'), root.privateKey).toString('base64url') }
}
export function revocationOf(root: TestRoot, o: { revoked?: number[]; sequence?: number; issued?: number; now?: number } = {}): SignedRevocation {
  const list = { v: 1 as const, revoked: [...(o.revoked ?? [])], issued: o.issued ?? (o.now ?? Date.now()) - HOUR, sequence: o.sequence ?? 1 }
  return { list, root: root.kid, sig: edSign(null, Buffer.from(REVOCATION_DOMAIN + canonicalize(list), 'utf8'), root.privateKey).toString('base64url') }
}
export function bundleOf(root: TestRoot, signers: Array<{ kid: string; public_key: string }>, o: CertOptions & { revoked?: number[]; sequence?: number; issued?: number } = {}): ChainBundle {
  return { certs: signers.map((s, i) => certOf(root, s, { ...o, serial: (o.serial ?? 1) + i })), revocation: revocationOf(root, o) }
}

/** A root, a signer certified for all four purposes and the bundle that presents them: what a device-test "server" needs (`chain` on its register / permit replies; the device pins `[trust.root.pin]`). */
export function makeTrust(o: CertOptions & { kid?: string } = {}) {
  const root = makeRoot()
  const signer = makeSigner(o.kid ?? 'k1')
  return { root, signer, chain: bundleOf(root, [signer], o), roots: [root.pin] }
}
export type Trust = ReturnType<typeof makeTrust>
