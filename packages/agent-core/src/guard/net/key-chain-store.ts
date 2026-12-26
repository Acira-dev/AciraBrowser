// SPDX-License-Identifier: AGPL-3.0-only
// KEY1: the key chain's sealed file (`guard-keychain.json`, next to the install key and the offline store). It keeps the certificates and the HIGHEST-SEQUENCE revocation list the device has seen, so a list that
// revoked a key is not forgotten at a restart and an older list cannot be presented in its place. Sealed exactly like the offline store: wrapped by the operating system's protected storage when it exists AND
// signed by the install key (domain separated), so an edited, truncated or foreign file is not read (the chain then starts empty and the server presents it again: nothing is trusted from a damaged file).
// Everything in it is checked against the pinned roots again when it is loaded (key-chain.ts), so even a file this module signed cannot carry a key the roots did not certify.
// KNOWN LIMIT (the same as the offline store's, stated): putting an older copy of this file BACK cannot be detected without the computer's security chip; the chain then forgets the newer list until the
// server presents it again (the next permit, which is every task start).
import { createPublicKey, verify as edVerify } from 'node:crypto'
import * as nodeFs from 'node:fs'
import * as path from 'node:path'
import { canonicalize } from './envelope'
import type { InstallIdentity, InstallKeyFs, KeyWrap } from './install-key'
import type { KeyChainState, KeyChainStore } from './key-chain'

export const KEY_CHAIN_FILE = 'guard-keychain.json'
const VERSION = 1
const DOMAIN = 'acira-guard-keychain-store-v1\n'
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

export interface KeyChainStoreDeps {
  /** the install key's folder (`<userData>/guard`) */
  dir: string
  keys?: KeyWrap | null
  fileSystem?: InstallKeyFs
  /** the install's identity (null = the key cannot be read: nothing can be sealed or opened) */
  identity: () => InstallIdentity | null
}

function verifies(publicKeyB64u: string, data: string, sigB64u: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(publicKeyB64u, 'base64url')]), format: 'der', type: 'spki' })
    return edVerify(null, Buffer.from(data, 'utf8'), key, Buffer.from(sigB64u, 'base64url'))
  } catch { return false }
}

export function createKeyChainStore(deps: KeyChainStoreDeps): KeyChainStore & { readonly file: string } {
  const fsx: InstallKeyFs = deps.fileSystem ?? (nodeFs as unknown as InstallKeyFs)
  const file = path.join(deps.dir, KEY_CHAIN_FILE)
  const osProtects = (): boolean => { try { return Boolean(deps.keys?.available()) } catch { return false } }

  function load(): KeyChainState | null {
    const id = deps.identity()
    if (!id) return null
    try {
      const outer = JSON.parse(fsx.readFileSync(file, 'utf8')) as { v?: unknown; wrapped?: unknown; payload?: unknown; sig?: unknown }
      if (outer.v !== VERSION) return null
      let payload = outer.payload
      let sig = outer.sig
      if (typeof outer.wrapped === 'string') {
        if (!deps.keys) return null
        const inner = JSON.parse(Buffer.from(deps.keys.unwrap(Buffer.from(outer.wrapped, 'base64'))).toString('utf8')) as { payload?: unknown; sig?: unknown }
        payload = inner.payload; sig = inner.sig
      }
      if (typeof payload !== 'string' || typeof sig !== 'string' || !verifies(id.publicKey, DOMAIN + payload, sig)) return null
      const body = JSON.parse(payload) as { v?: unknown; installId?: unknown; revocation?: unknown; certs?: unknown }
      if (body.v !== VERSION || body.installId !== id.installId || !Array.isArray(body.certs)) return null
      return { revocation: (body.revocation ?? null) as KeyChainState['revocation'], certs: body.certs as KeyChainState['certs'] }
    } catch { return null }
  }

  function save(state: KeyChainState): boolean {
    const id = deps.identity()
    if (!id) return false
    try {
      const payload = canonicalize({ v: VERSION, installId: id.installId, revocation: state.revocation, certs: state.certs })
      const sig = id.sign(Buffer.from(DOMAIN + payload, 'utf8'))
      const blob = osProtects()
        ? { v: VERSION, wrapped: deps.keys!.wrap(Buffer.from(JSON.stringify({ payload, sig }), 'utf8')).toString('base64') }
        : { v: VERSION, payload, sig }
      fsx.mkdirSync(deps.dir, { recursive: true })
      const tmp = `${file}.tmp`
      fsx.writeFileSync(tmp, JSON.stringify(blob), { mode: 0o600 })
      fsx.renameSync(tmp, file)
      return true
    } catch { return false }
  }

  return { file, load, save }
}
