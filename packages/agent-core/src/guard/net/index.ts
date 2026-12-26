// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side: the connection layer's one entry. `createGuardNet` is what the gate (and the desktop glue) holds: the install key, the shared link (away / back, the offline
// start counter) and a factory of one connection per task. Without `guard.endpoint` it is OFF: `openTask` answers a connection whose every call is `off`, the transport factory is never
// asked for anything, the install key is never even created.
import { createGuardConnection } from './connection'
import type { GuardConnection } from './connection'
import type { InstallIdentity, KeyWrap, InstallKeyFs } from './install-key'
import { createInstallKey } from './install-key'
import { createGuardLink } from './link'
import type { GuardLink, GuardSettings, StartVerdict } from './link'
import { createOfflineStore } from './offline-store'
import { createOpenTasksJournal } from './open-tasks' // ORPHAN1
import type { OpenTasksJournal } from './open-tasks'
import { createKeyChain } from './key-chain' // KEY1
import type { RootKey } from './key-chain'
import { createKeyChainStore } from './key-chain-store'
import type { TransportFactory } from './transport'
import type { PublicKeyInfo } from './signed' // FIX4

export { createInstallKey, installIdOf, INSTALL_KEY_FILE } from './install-key'
export { createOfflineStore, OFFLINE_STORE_FILE } from './offline-store'
export { createOpenTasksJournal, OPEN_TASKS_FILE, OPEN_TASK_MAX_AGE_MS } from './open-tasks' // ORPHAN1
export type { OpenTasksJournal, OpenTaskEntry } from './open-tasks'
export type { OfflineStore, OfflineState, OfflineEntry, AccountOffline } from './offline-store'
export { checkGrant, checkSettlement, grantShape, accountSlot, GRANT_DOMAIN, SETTLEMENT_DOMAIN } from './offline-grant' // FIX6 (R4-01); FIX10: accountSlot
export type { GrantDoc, StoredGrant, SettlementDoc, StoredSettlement } from './offline-grant'
export type { InstallIdentity, KeyWrap, InstallKeyFs } from './install-key'
export { signEnvelope, verifyEnvelope, canonicalize, bodyHash, proofBytes, GUARD_CALLS, TASK_CALLS, PROTOCOL_VERSION } from './envelope'
export type { GuardCall, GuardResponse, GuardErrorCode, SignedEnvelope, EnvelopeFields } from './envelope'
export { checkTypedFacts, checkTypedFactsCopy, FACT_KEYS } from './typed-facts'
export { createGuardLink, GUARD_MESSAGES, DEFAULT_GUARD_SETTINGS } from './link'
export type { GuardLink, GuardLinkEvent, GuardLinkState, GuardMessageId, GuardSettings, StartVerdict, OfflineReport } from './link'
export { createGuardConnection } from './connection'
export type { GuardConnection, GuardResult, GuardFailure } from './connection'
export { createHttpTransport, createWebSocketTransport, defaultTransportFactory } from './transport'
export type { GuardTransport, TransportFactory, WsCtor, WsLike, HttpDeps } from './transport'

export { createKeyChain, rootsOk, keysValidAt, KEY_PURPOSES, CERT_DOMAIN, REVOCATION_DOMAIN, DEFAULT_CERT_LIFE_MS, MAX_CERT_LIFE_MS } from './key-chain' // KEY1
export type { KeyChain, RootKey, ChainBundle, OfferResult, KeyPurpose } from './key-chain'
export { createKeyChainStore, KEY_CHAIN_FILE } from './key-chain-store'
export { createRegisteredMark, REGISTERED_FILE } from './registered-mark' // 24 Dec 2026
export type { RegisteredMark, RegisteredState } from './registered-mark'

import { createRegisteredMark, type RegisteredMark } from './registered-mark' // 24 Dec 2026

export interface GuardNetDeps {
  /** KEY1: the ROOT public keys that ship with the app (the build stamp). The device trusts a signing key only through a certificate one of them signed; none = nothing is ever trusted. */
  roots?: readonly RootKey[]
  /** `guard.endpoint` from configuration; absent in this build = off. */
  endpoint?: string | null
  /** The folder of the install key (the app's data folder, not a profile's). */
  dir: string
  keys?: KeyWrap | null
  fileSystem?: InstallKeyFs
  transportFactory: TransportFactory
  settings?: Partial<GuardSettings>
  now?: () => number
  /** FIX6 (R4-08): the clock of the throttles (monotonic; default `performance.now()`) */
  monotonic?: () => number
  link?: GuardLink
  /** PERF2: where the connections write their one line per kind of trouble (queue_full, deadline_in_queue, deadline_on_wire, slow_down_retried, slow_down_gave_up, held_cap; no content). Default `console.warn`. */
  log?: (line: string) => void
}

export function createGuardNet(deps: GuardNetDeps) {
  const enabled = typeof deps.endpoint === 'string' && deps.endpoint.length > 0
  const key = createInstallKey({ dir: deps.dir, keys: deps.keys, fileSystem: deps.fileSystem, now: deps.now })
  let identity: InstallIdentity | null = null
  // WIRE5 (R3-01): the offline start counter and the unreported ids live in the install's own store, next to the install key (same folder, same protection, offline-store.ts). It is made empty only together
  // with a brand-new install key; a store that is missing for an install whose key exists counts as the limit reached.
  const store = enabled ? createOfflineStore({ dir: deps.dir, keys: deps.keys, fileSystem: deps.fileSystem, identity: () => ident() }) : null
  // ORPHAN1: the note of the tasks this install started and has not ended at the server (next to the install key; a note to self, never a limit)
  const openTasks: OpenTasksJournal | null = enabled ? createOpenTasksJournal({ dir: deps.dir, ...(deps.fileSystem ? { fileSystem: deps.fileSystem } : {}), ...(deps.now ? { now: deps.now } : {}) }) : null
  // 24 Dec 2026: whether this install has registered with this server (next to the install key; never a limit, never about a person)
  const registration: RegisteredMark | null = enabled ? createRegisteredMark({ dir: deps.dir, endpoint: deps.endpoint, ...(deps.fileSystem ? { fileSystem: deps.fileSystem } : {}) }) : null
  const link = deps.link ?? createGuardLink({ now: deps.now, ...(deps.monotonic ? { monotonic: deps.monotonic } : {}), settings: deps.settings, ...(store ? { store } : {}) })
  function ident(): InstallIdentity | null {
    if (!enabled) return null
    if (!identity) {
      const r = key.ensure()
      identity = r.state === 'ready' ? r.identity : null
      if (r.state === 'ready' && r.created) { store?.initFresh(); registration?.pending(r.identity.installId) } // 24 Dec 2026: a key made here has never registered
    }
    return identity
  }
  // KEY1: the chain of certified signing keys. Only the pinned roots start it; the server's certificates arrive on its answers (`offerChain`) and are kept sealed next to the install key.
  const keyChain = createKeyChain({ roots: deps.roots ?? [], store: enabled ? createKeyChainStore({ dir: deps.dir, keys: deps.keys, fileSystem: deps.fileSystem, identity: () => ident() }) : null, now: deps.now, ...(deps.monotonic ? { monotonic: deps.monotonic } : {}) })
  // FIX15: how a connection recovers from a server that restarted (registers again on a verified `install_unknown`; fetches the chain again for a key it has not seen certified). Set by the task lifecycle.
  let recovery: { reRegister?: () => Promise<boolean>; refreshKeys?: () => Promise<boolean> } = {}
  const dead = (taskId: string | null): GuardConnection => createGuardConnection({
    endpoint: null, identity: null as unknown as InstallIdentity, sessionRef: () => '', taskId, link, transportFactory: deps.transportFactory,
  })
  let logSink: ((line: string) => void) | undefined = deps.log // CONN3: where the connections' content-free failure lines go (the app's own log once `setLog` has been called; the console before)
  return {
    enabled, link, openTasks,
    /** 24 Dec 2026: has this install registered with this server (registered / pending / unknown); null when off */
    registration,
    /** CONN3 (RULED 14 Dec 2026 by the team; the real launch of a CONN2 build wrote no `guard.net` cause line to agent.log: they went to console.warn): the app hands its logger over; every connection opened from now on writes its failure lines (phase + cause, never a message, address or token) there. */
    setLog(log: (line: string) => void): void { logSink = log },
    /** KEY1: the pinned roots, the certified signing keys the server presented, and the revocation list: what every signature is checked against (`publicKeys()` / `publicKeysAt()`). */
    keyChain,
    /** The configured `guard.endpoint` (null when off) and the transport factory: the registration and the lifecycle use them. */
    endpoint: enabled ? (deps.endpoint as string) : null,
    transportFactory: deps.transportFactory,
    /** The install's identity (made on first use); null when off or when the key cannot be read (then nothing is sent). */
    identity: ident,
    /** A task is about to start: may it, given the link? (Always yes when off.) */
    tryStartTask: (taskId: string, account?: string, opts?: { serverCannot?: boolean }): StartVerdict => (enabled ? link.tryStartTask(taskId, account, opts) : { ok: true, offline: false }),
    /** The connection of one task (taskId null = app level: register, tables, explain). Close it when the task ends. */
    openTask(taskId: string | null, sessionRef: () => string, credential?: () => string | null | Promise<string | null>, answerKeys?: () => readonly PublicKeyInfo[] /* FIX4 (R3-02) */, plain?: boolean /* FIX15: no recovery hooks (the recovery's own calls) */, own?: { startSeq?: number; onSeq?: (seq: number) => void } /* ORPHAN1 */): GuardConnection {
      const id = ident()
      if (!enabled || !id) return dead(taskId)
      return createGuardConnection({ endpoint: deps.endpoint, identity: id, sessionRef, ...(credential ? { credential } : {}), ...(answerKeys ? { answerKeys } : {}), offerChain: (c: unknown) => keyChain.offer(c), taskId, link, transportFactory: deps.transportFactory, settings: deps.settings, now: deps.now, ...(deps.monotonic ? { monotonic: deps.monotonic } : {}), log: (line: string) => { (logSink ?? ((l: string) => console.warn(l)))(line) }, /* CONN3: the app's logger, set after creation (`setLog`) */ ...(plain ? {} : recovery), ...(own?.startSeq ? { startSeq: own.startSeq } : {}), ...(own?.onSeq ? { onSeq: own.onSeq } : {}) })
    },
    /** FIX15: the task lifecycle hands its two recovery steps to every connection opened after this */
    setRecovery(r: { reRegister?: () => Promise<boolean>; refreshKeys?: () => Promise<boolean> }): void { recovery = { ...r } },
  }
}
export type GuardNet = ReturnType<typeof createGuardNet>
