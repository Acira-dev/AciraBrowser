// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side: GuardConnection, ONE connection per task. Calls are numbered 1, 2, 3 ... (taskless calls carry seq 0), signed by the install key and answered in order.
// An unanswered request is sent again with the SAME sequence number after a reconnect (the server answers once and returns the same answer); a later call never overtakes it.
// Reconnect delays 1, 2, 5, 15 then 30 seconds (settings), at once on a network change. A call has a deadline (default 10 s): when it passes, the caller gets `deadline` (the
// caller fails closed), while the request itself stays at the head of the line and keeps being tried until the server answers, so the sequence never has a gap.
// Without `endpoint` (this build) the feature is off: every call answers `off` and NOTHING touches the network. A body that is not typed facts is refused before it is signed.
import { randomBytes } from 'node:crypto' // FIX4
import { FRAME_CALLS, FRAME_MAX_CALLS, TASK_CALLS, isHeldRequest, signEnvelope, signFrame } from './envelope'
import type { FrameResponse, GuardCall, GuardErrorCode, GuardResponse, SignedEnvelope } from './envelope'
import { ATTESTED_CALLS, checkAnswer, checkFrameAnswer, checkFrameRefusal, checkRefusal } from './signed' // FIX4 (R3-02); FIX7 (R4-03): checkRefusal; PERF2: the frame's answer
import type { PublicKeyInfo } from './signed'
import type { InstallIdentity } from './install-key'
import type { GuardLink, GuardSettings } from './link'
import { DEFAULT_GUARD_SETTINGS } from './link'
import { failureCause } from './cause'
import type { GuardTransport, TransportFactory } from './transport'
import { checkTypedFactsCopy, FACT_KEYS } from './typed-facts'
import { REPORT_FACT_KEYS } from '../telemetry/schema' // TELEM2 (U2)
import { type CallScope, currentCallScope } from '../abandoned-call' // LIMIT1 (f): the route that watches a call's clock is told when the call is in the line and when it is on the wire

export type GuardFailure = GuardErrorCode | 'held_cap' | 'off' | 'deadline' | 'deadline_in_queue' | 'queue_full' | 'not_typed' | 'closed' | 'bad_signature' // FIX4 (R3-02): bad_signature = a decision answer whose signature does not check against the pinned keys (device-only: the server never says it)
export type GuardResult =
  | { ok: true; call: GuardCall; seq: number; body: unknown; serverTime: number }
  | { ok: false; error: GuardFailure; seq: number; serverTime?: number }

export interface GuardConnectionDeps {
  /** `guard.endpoint`; absent = the feature is off. */
  endpoint?: string | null
  identity: InstallIdentity
  /** Opaque reference to the account's session (a getter: it can be renewed during a long task). WIRE2: the server IGNORES it; the account comes only from the verified credential. */
  sessionRef: () => string
  /** WIRE2: the account's access token (read at every send: the session manager renews it). Sent as `Authorization: Bearer` (HTTP header / WebSocket upgrade), NEVER inside a body; null = none. Never logged. */
  credential?: () => string | null | Promise<string | null>
  /** The task this connection belongs to; null for the app-level connection (register, tables, explain). */
  taskId: string | null
  link: GuardLink
  transportFactory: TransportFactory
  settings?: Partial<GuardSettings>
  now?: () => number
  randomId?: () => string
  /**
   * FIX4 (R3-02): the public keys that ship with the app. When given, every decision answer (net/signed.ts `ATTESTED_CALLS`) must carry the server's signature over (task, sequence, rid, nonce, method, the digest of
   * the record sent, the answer body) or it never leaves this connection: the call fails with `bad_signature`. The task lifecycle always gives it; only the bare transport tests leave it out.
   */
  answerKeys?: () => readonly PublicKeyInfo[]
  /** KEY1: hands a bundle the server presented (`chain` on a reply) to the key chain; `{ ok: false }` = refused (the reply is then a bad answer). */
  offerChain?: (chain: unknown) => { ok: boolean }
  /** FIX8: the clock the age of the pending nonce is read on (monotonic; default `performance.now()`) */
  monotonic?: () => number
  /** PERF2: one line per kind of trouble on this connection (queue_full, deadline_in_queue, deadline_on_wire, slow_down_retried, slow_down_gave_up, held_cap), no content; default `console.warn` */
  log?: (line: string) => void
  /**
   * FIX15 (RULED 10 Dec 2026 by the team): a server that restarted with its state lost answers a VERIFIED `install_unknown` (it does not know this computer). The connection then asks this hook to
   * register the install again (the task lifecycle: the same path as at start, proof of work and every check; bounded) and retries the call ONCE with a fresh nonce. No hook, an unverified word (no `answerKeys`),
   * a failed registration or a second `install_unknown` = no server: the link goes away and the call waits on the reconnect schedule like any network failure (the away rules decide meanwhile).
   */
  reRegister?: () => Promise<boolean>
  /**
   * FIX15: an answer whose signature does not check against the certified keys MAY be signed by a key this device has not seen certified yet (a server restarted after a key change: decision answers carry no
   * chain). This hook fetches the server's chain through a call that carries one (accepted only through the pinned roots) and the answer is checked ONCE more; nothing is believed that does not then verify.
   */
  refreshKeys?: () => Promise<boolean>
  /**
   * ORPHAN1 (RULED 14 Dec 2026 by the team): a connection that ends a task an earlier run of the app started numbers its calls on from the last number the old connection used (the server answers a task's calls only in
   * order). Absent = 0, the start of a task.
   */
  startSeq?: number
  /** ORPHAN1: told the number of every call the server ANSWERED (it advances its sequence only for those): the journal of open tasks keeps the last one. Never throws into the connection. */
  onSeq?: (seq: number) => void
}

/**
 * FIX8 (the stale nonce, found by FIX7): the server accepts a nonce for 120 s (`crypto/nonce.ts`); the one an answer hands out (`next_nonce`) was kept with no age, so a call made after a longer silence (a person
 * deciding on a question, a slow page) was refused `refused` and cost one call. A pending nonce older than this (monotonic clock) is dropped and a fresh one is asked for before the call.
 */
export const NONCE_MAX_AGE_MS = 90_000

/**
 * PERF2 (RULED 10 Dec 2026 by the team): a VERIFIED `slow_down` is not a decision. The device keeps the call held and sends the SAME call again after the pause the server names (clamped to this range; a
 * refusal that names none gets 250 ms, doubling), at most SLOW_DOWN_TRIES times and never past the call's own deadline; only then does the caller get the strict answer (`slow_down`).
 */
export const SLOW_DOWN_TRIES = 3
/**
 * LIMIT1 (e2) (RULED 15 Dec 2026 by the team; real run REAL26: `queue_full` 517 times in one single-shop run, the 256 places taken by a page's passive requests, a step's own decision turned away and asked as a locked
 * "error" question): of the line's `maxQueue` places this many are kept for the decisions a step waits for. Held page requests may use the rest only; when that is full THEY get `queue_full` (the strict answer they always got
 * on a full line, with its own code), a step's decision gets it only when the whole line is full. The line is NOT longer: `maxQueue` is unchanged.
 */
export const STEP_RESERVE = 64
export const SLOW_DOWN_PAUSE_MIN_MS = 50
export const SLOW_DOWN_PAUSE_MAX_MS = 2000

interface Entry {
  call: GuardCall; body: unknown; seq: number; rid: string
  resolve(r: GuardResult): void
  settled: boolean
  timer: ReturnType<typeof setTimeout> | null
  /** PERF2: the size of the body as JSON (a frame is cut at a byte bound, the server refuses a message over 256 KB) */
  size: number
  /** PERF2: when (monotonic) the call was queued, and when it was first sent (null = still waiting in the line) */
  queuedAt: number
  sentAt: number | null
  /** PERF2: how many times the same call was sent again after a `slow_down` */
  slowTries: number
  /** PERF2: a held page request (own count and cap on the server) */
  held: boolean
  /** LIMIT1 (f): the watching route of the call (guard/abandoned-call.ts); told when the call is queued and when it first goes on the wire */
  scope?: CallScope
  /** PERF2: the caller has its answer (a bad one) but the server may have run this call: it stays in the line until the server answers it once more, so the sequence never has a gap */
  ghost?: boolean
}

/** PERF2: what one send of one or more calls produced. `answers` = one per call, in order, for a PREFIX of the batch (the server stops a frame at the first call it refuses); `bad` = a frame answer that does not verify. */
type BatchOut = { kind: 'answers'; items: Array<GuardResponse | BadAnswer> } | { kind: 'bad' }
/** PERF2: a frame stays under this many bytes of bodies (the server refuses a message over 256 KB before it parses it, and closes the socket). */
const FRAME_MAX_BYTES = 160_000

/** FIX4: the device's own per-call id: random bytes (a signed answer is bound to it), no longer Math.random. 12 characters of base64url = 72 random bits, inside the server's 32-character rid rule. */
const defaultRid = (): string => randomBytes(9).toString('base64url')
type BadAnswer = { ok: false; error: 'bad_signature'; server_time: number }

export function createGuardConnection(deps: GuardConnectionDeps) {
  const settings = { ...DEFAULT_GUARD_SETTINGS, ...deps.link.settings, ...deps.settings }
  const now = deps.now ?? Date.now
  /** O2: `ts` is signed in the server's time (this computer's clock plus the offset its nonce answers gave: guard/net/link.ts), so a clock that is off does not get every call refused */
  const stamp = (): number => now() + (deps.link.clockOffset?.() ?? 0)
  const noteTime = (t: GuardTransport): void => { try { deps.link.noteServerTime?.(t.serverTime?.()) } catch { /* a clock note never breaks a call */ } }
  const newRid = deps.randomId ?? defaultRid
  const enabled = typeof deps.endpoint === 'string' && deps.endpoint.length > 0
  const queue: Entry[] = []
  let transport: GuardTransport | null = null
  let pendingNonce: string | null = null
  const mono = deps.monotonic ?? (() => performance.now())
  let pendingAt = 0 // FIX8: when (monotonic) the pending nonce was handed out
  let phase: 'idle' | 'connect' | 'nonce' | 'send' = 'idle' // CONN2: where the call that failed was (for the log line of a failure: a code, never content)
  let lastFailLog = { code: '', at: Number.NEGATIVE_INFINITY }
  let abortOpen: (() => void) | null = null // START2: ends a first connection that is still being opened (close())
  let wireReached = false // START1: a call was handed to the transport's send (before that, nothing of this task can have reached the server)
  let everOpened = false // CONN1: this connection had a socket open once (a closed one is then a dropped one, not a server that cannot be reached)
  let seq = Number.isInteger(deps.startSeq) && (deps.startSeq as number) > 0 ? (deps.startSeq as number) : 0 // ORPHAN1
  let closed = false
  let draining = false
  let fails = 0
  let wake: (() => void) | null = null

  const waitSpans: Array<[number, number]> = [] // TELEM8: the time spans calls waited for their answer: stats().wait_ms is their UNION (two calls waiting at once count once), never the sum
  const waitUnion = (): number => { const s = waitSpans.slice().sort((a, b) => a[0] - b[0]); let tot = 0; let end = Number.NEGATIVE_INFINITY; for (const [a, b] of s) { if (b <= end) continue; tot += b - Math.max(a, end); end = b } return Math.round(tot) }
  const settle = (e: Entry, r: GuardResult): void => { if (e.settled) return; e.settled = true; if (e.seq > 0) { const t1 = mono(); waitSpans.push([e.queuedAt, Math.max(e.queuedAt, t1)]); if (waitSpans.length > 4000) { const u = waitUnion(); waitSpans.length = 0; waitSpans.push([0, u]) } counters.wait_ms += Math.max(0, Math.round(t1 - e.queuedAt)); if ((r as { ok?: boolean; error?: unknown }).ok === false && (r as { error?: unknown }).error === 'sign_in_required') counters.sign_in++ } /* TELEM3: how long the task waited for checks, and a refused sign-in: counted, never read by a decision */ if (e.timer) clearTimeout(e.timer); e.timer = null; e.resolve(r) }
  const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => {
    const t = setTimeout(() => { wake = null; resolve() }, ms)
    wake = () => { clearTimeout(t); wake = null; resolve() }
  })
  const delayFor = (n: number): number => (settings.reconnectSchedule[Math.min(n, settings.reconnectSchedule.length - 1)] ?? 30) * 1000
  const dropTransport = (): void => { try { transport?.close() } catch { /* already closed */ } transport = null; pendingNonce = null }
  const withDeadline = <T>(p: Promise<T>): Promise<T> => withBound(p, settings.callTimeoutMs)
  const withBound = <T>(p: Promise<T>, ms: number): Promise<T> => new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })

  /** CONN2 (RULED 14 Dec 2026 by the team; live29: five minutes of "can't be reached" with no cause in the log): ONE line per failure kind, at most one a half minute: the phase (connect / nonce / send) and the cause as a code. Never a message, an address or a header. */
  function logFailed(err: unknown): void {
    const cause = failureCause(err)
    const code = `${phase}:${cause}`
    const t = mono()
    if (code === lastFailLog.code && t - lastFailLog.at < 30_000) return
    lastFailLog = { code, at: t }
    try { (deps.log ?? ((l: string) => console.warn(l)))(`guard.net failed task=${deps.taskId ?? '-'} phase=${phase} cause=${cause}`) } catch { /* a log never breaks a call */ }
  }

  /** Runs `step` until it succeeds, reporting every failure to the link and waiting by the schedule. Null when closed meanwhile. */
  async function persist<T>(step: () => Promise<T>, giveUp?: (err: unknown) => boolean): Promise<T | null> {
    let reopened = false
    while (!closed) {
      try {
        const out = await step()
        if (closed) return null
        fails = 0; deps.link.noteSuccess()
        return out
      } catch (err) {
        if (closed) return null
        // CONN1 (RULED 14 Dec 2026 by the team): a socket the server or the network closed while it sat idle is not an outage. The next send found it closed and the link went "away" for the second of the
        // pause and the reconnect (three such gaps of 1.6 to 2.9 s in one day's real runs, with no deadline and no refusal behind them). ONE immediate reopen and the same call again, no failure noted, no pause:
        // the call is the same request id and sequence number with a fresh nonce, and a call the server already took is answered again from its stored copy (it never decides twice). A second drop, a connect that
        // fails or a timeout is the outage it always was. Nothing here lets a step run: the decision is still awaited.
        if (!reopened && everOpened && err instanceof Error && err.message === 'closed') { reopened = true; dropTransport(); note('socket_reopened'); continue }
        logFailed(err)
        deps.link.noteFailure(); dropTransport()
        if (giveUp?.(err)) return null // START3: the caller answers the waiting call at once instead of waiting out the schedule
        await sleep(delayFor(fails++))
      }
    }
    return null
  }

  const credentialNow = async (): Promise<string | null> => { try { const c = deps.credential ? await deps.credential() : null; return typeof c === 'string' && c.length > 0 ? c : null } catch { return null } }

  /**
   * START1 / START2 (RULED 15 Dec 2026 by the team; real run on live42: the first task sent right after the app opened waited its whole 10 s on a first connection that hung, then "the task did not start"
   * while the server answered in 0.4 s): the FIRST connection of a task starts a second attempt BESIDE the first when the first has not finished after settings.firstConnectMs (3 s), and a third after 6 s; the first
   * attempt that has its credential, its socket and its first one-time token wins and the others are closed. A slow line is never worse off than before: the first attempt is NOT stopped (it keeps the whole call
   * deadline, as before), the others are only extra chances. NOTHING has been sent by then (`wireReached` stays false), so a replacement can never make a decision twice. A refused or failed attempt (not a hang) is
   * the outage it always was. Later (re)connects keep the whole call deadline and one attempt.
   */
  async function ensureOpen(): Promise<GuardTransport> {
    if (transport) return transport
    const first = !everOpened
    phase = 'connect'
    if (!first) {
      const tr = deps.transportFactory(deps.endpoint as string, { taskId: deps.taskId })
      transport = tr; pendingNonce = null
      await withDeadline(tr.connect(await credentialNow()))
      everOpened = true
      return tr
    }
    const step = settings.firstConnectMs ?? 3000
    const open = async (tr: GuardTransport): Promise<{ tr: GuardTransport; nonce: string }> => {
      const cred = await credentialNow()
      await tr.connect(cred)
      const nonce = await tr.nonce()
      noteTime(tr) // O2
      return { tr, nonce }
    }
    const made: GuardTransport[] = []
    let winner: { tr: GuardTransport; nonce: string }
    try {
    winner = await new Promise<{ tr: GuardTransport; nonce: string }>((resolve, reject) => {
      let live = 0, started = 0, done = false
      let lastErr: unknown = new Error('timeout')
      const timers: Array<ReturnType<typeof setTimeout>> = []
      const finish = (f: () => void): void => { if (done) return; done = true; for (const t of timers) clearTimeout(t); f() }
      const start = (): void => {
        if (done || closed || started >= 3) return
        started++; live++
        const tr = deps.transportFactory(deps.endpoint as string, { taskId: deps.taskId })
        made.push(tr)
        void withBound(open(tr), settings.callTimeoutMs).then(
          (v) => finish(() => resolve(v)),
          (err) => {
            live--; lastErr = err
            // a fast refusal / failure is the outage it always was; only a hang (timeout) leaves room for another attempt
            if (!(err instanceof Error && err.message === 'timeout')) { if (live === 0) finish(() => reject(Object.assign(err instanceof Error ? err : new Error(String(err)), { startRefused: true }))); return }
            if (live === 0 && started >= 3) finish(() => reject(lastErr))
            else if (live === 0) start()
          },
        )
      }
      start()
      for (const n of [1, 2]) timers.push(setTimeout(start, step * n))
      abortOpen = () => finish(() => reject(new Error('closed')))
      if (closed) abortOpen()
    })
    } catch (err) {
      for (const tr of made) { try { tr.close() } catch { /* already closed */ } }
      throw err
    } finally { abortOpen = null }
    for (const tr of made) if (tr !== winner.tr) { try { tr.close() } catch { /* already closed */ } }
    if (closed) { try { winner.tr.close() } catch { /* already closed */ } throw new Error('closed') }
    transport = winner.tr
    pendingNonce = winner.nonce; pendingAt = mono()
    everOpened = true
    return winner.tr
  }

  async function sendEntry(e: Entry): Promise<GuardResponse | BadAnswer> {
    const first = await attemptOnce(e, false)
    // FIX8 / PERF2 item 5 (R5-05, RULED 10 Dec 2026 by the team): ONE retry, and only for the verified refusal that says the one-time token went stale (`stale_nonce`: a PC that slept, a clock the age above could
    // not see). The call is made once more with a fresh nonce: the same request id and sequence number (the server advanced nothing for a refusal and holds nothing for this call), a new envelope. A second refusal is a
    // normal failure. NEVER another word: `refused` (a record the server's core would not take, an unknown or reused token, ...) is an answer, so a call the server already paid for is not paid for twice. (`slow_down`
    // has its own bounded re-send in the line below, `drain`.)
    if (!first.ok && first.error === 'stale_nonce') return attemptOnce(e, true)
    if (!first.ok && first.error === 'install_unknown' && canReRegister()) { // FIX15: verified (attemptOnce checked the refusal's signature): register again, then this call once more
      await reRegisterOrAway()
      const again = await attemptOnce(e, true)
      if (!again.ok && again.error === 'install_unknown') throw new Error('install_unknown') // still not known: no server (the away path), tried again on the schedule
      return again
    }
    return first
  }
  /** FIX15: only a word the device could verify (answer keys given) ever starts a registration */
  const canReRegister = (): boolean => !!deps.reRegister && !!deps.answerKeys
  async function reRegisterOrAway(): Promise<void> {
    let ok = false
    try { ok = await deps.reRegister!() } catch { ok = false }
    if (!ok) throw new Error('install_unknown') // a failed / refused / throttled registration: no server for now (persist() notes the failure, the link goes away, the schedule tries again)
  }
  /** FIX15: one more look after the server's chain was fetched again (a key this device had not seen certified yet); false = still not verified */
  async function verifiesAfterRefresh(check: (keys: readonly PublicKeyInfo[]) => boolean): Promise<boolean> {
    if (!deps.refreshKeys || !deps.answerKeys) return false
    let ok = false
    try { ok = await deps.refreshKeys() } catch { ok = false }
    return ok && check(deps.answerKeys())
  }

  async function attemptOnce(e: Entry, fresh: boolean): Promise<GuardResponse | BadAnswer> {
    const t = await ensureOpen()
    phase = 'nonce'
    const age = mono() - pendingAt
    const nonce = !fresh && pendingNonce !== null && age >= 0 && age <= NONCE_MAX_AGE_MS ? pendingNonce : await withDeadline(t.nonce()).then((n) => { noteTime(t); return n })
    pendingNonce = null
    const taskId = TASK_CALLS.includes(e.call) ? deps.taskId : null
    const env = signEnvelope(deps.identity, { call: e.call, session_ref: deps.sessionRef(), ...(taskId ? { task_id: taskId } : {}), seq: e.seq, nonce, ts: stamp(), rid: e.rid }, e.body)
    phase = 'send'
    wireReached = true // START1: from here a server may have run the call
    const res = await withDeadline(t.send(env, e.rid, await credentialNow()))
    // KEY1: the server's certificates and revocation list ride on the answers that open a session (register, permit, tables, report, keep-alive, end) and on refusals of them; they are accepted ONLY through the pinned
    // roots, BEFORE the signature below is checked (a rotated key's first answer carries its own certificate). A bundle that is refused (not signed by a pinned root, no revocation list, a list OLDER than the one held)
    // makes this reply a bad answer: nothing in it is trusted, its next nonce included.
    if (deps.offerChain && (res as { chain?: unknown }).chain !== undefined) {
      const offered = deps.offerChain((res as { chain?: unknown }).chain)
      if (offered && offered.ok === false) return { ok: false, error: 'bad_signature', server_time: now() }
    }
    // FIX4 (R3-02): a decision answer is checked against the pinned keys HERE, before anything else reads it (the validator, the caller, the link). What a failure means: the call failed closed (`bad_signature`); it is NOT a
    // network failure (the link does not go away: an attacker who can change answers must not be able to buy the asking mode by it), and nothing in the unverified answer (its next nonce included) is trusted.
    const expectA = { taskId, seq: e.seq, rid: e.rid, nonce, call: e.call, requestBody: e.body, requestHash: env.body_hash }
    if (res.ok && deps.answerKeys && ATTESTED_CALLS.includes(e.call)) {
      const c = checkAnswer(res, expectA, deps.answerKeys())
      if (!c.ok && !(await verifiesAfterRefresh((k) => checkAnswer(res, expectA, k).ok))) return { ok: false, error: 'bad_signature', server_time: now() } // FIX15: once more after a key refresh
    }
    // FIX7 (R4-03): a REFUSAL is checked the same way, for every call: the server signs every reply. An unsigned or wrongly signed refusal is a bad answer (never its word: not a fallback, an away verdict, a stop or a
    // lifted stop); only a verified refusal's word is returned. A reply that never arrived (timeout, closed connection) never reaches here: it stays a network failure (the away mode), as before.
    if (!res.ok && deps.answerKeys) {
      const c = checkRefusal(res, expectA, deps.answerKeys())
      if (!c.ok && !(await verifiesAfterRefresh((k) => checkRefusal(res, expectA, k).ok))) return { ok: false, error: 'bad_signature', server_time: now() } // FIX15: once more after a key refresh
    }
    if (typeof res.next_nonce === 'string') { pendingNonce = res.next_nonce; pendingAt = mono() }
    return res
  }

  /** PERF2: the run of calls at the head of the line that may go in ONE frame (the head alone when it cannot, or when the head is the only one waiting). */
  function nextBatch(): Entry[] {
    const head = queue[0]!
    if (!framing(head)) return [head]
    const batch = [head]
    let bytes = head.size
    for (let i = 1; i < queue.length && batch.length < FRAME_MAX_CALLS; i++) {
      const e = queue[i]!
      if (!framing(e) || bytes + e.size > FRAME_MAX_BYTES) break
      bytes += e.size; batch.push(e)
    }
    return batch
  }
  const framing = (e: Entry): boolean => typeof deps.taskId === 'string' && deps.taskId.length > 0 && !!deps.answerKeys && FRAME_CALLS.includes(e.call)

  /** PERF2: one frame for `batch` (two or more calls), checked as a whole before anything in it is believed. */
  async function attemptFrame(batch: Entry[], fresh: boolean): Promise<BatchOut | { kind: 'refusal'; res: Extract<GuardResponse, { ok: false }> }> {
    const t = await ensureOpen()
    const age = mono() - pendingAt
    const nonce = !fresh && pendingNonce !== null && age >= 0 && age <= NONCE_MAX_AGE_MS ? pendingNonce : await withDeadline(t.nonce()).then((n) => { noteTime(t); return n })
    pendingNonce = null
    counters.frames += 1; counters.framed_calls += batch.length
    const taskId = deps.taskId as string
    const ts = stamp() // O2
    const calls: SignedEnvelope[] = batch.map((e) => signEnvelope(deps.identity, { call: e.call, session_ref: deps.sessionRef(), task_id: taskId, seq: e.seq, nonce, ts, rid: e.rid }, e.body))
    const frame = signFrame(deps.identity, { task_id: taskId, nonce, ts, rid: newRid() }, calls)
    wireReached = true // START1
    const res = (await withDeadline(t.send(frame, frame.rid, await credentialNow()))) as unknown as FrameResponse | Extract<GuardResponse, { ok: false }>
    const expect = { taskId, rid: frame.rid, nonce, calls: batch.map((e, i) => ({ seq: e.seq, rid: e.rid, call: e.call, requestBody: e.body, requestHash: calls[i]!.body_hash })) }
    const keys = deps.answerKeys!()
    if (res.ok) {
      if (!Array.isArray((res as FrameResponse).answers)) return { kind: 'bad' }
      if (!checkFrameAnswer(res as FrameResponse, expect, keys).ok && !(await verifiesAfterRefresh((k) => checkFrameAnswer(res as FrameResponse, expect, k).ok))) return { kind: 'bad' } // FIX15: once more after a key refresh
      const fr = res as FrameResponse
      if (typeof fr.next_nonce === 'string') { pendingNonce = fr.next_nonce; pendingAt = mono() }
      const items = fr.answers.map((a, i): GuardResponse => {
        const e = batch[i]!
        return a.ok
          ? { ok: true, call: e.call, seq: e.seq, rid: e.rid, body: a.body, next_nonce: fr.next_nonce, server_time: fr.server_time }
          : { ok: false, error: a.error, rid: e.rid, next_nonce: fr.next_nonce, server_time: fr.server_time, ...(a.credits_out === true ? { credits_out: true as const } : {}) }
      })
      return { kind: 'answers', items }
    }
    // the WHOLE frame was refused: a refusal is the server's only if it signed it (FIX7); an unsigned or wrongly signed one is a bad answer, never its word
    if (!checkFrameRefusal(res, expect, keys).ok && !(await verifiesAfterRefresh((k) => checkFrameRefusal(res, expect, k).ok))) return { kind: 'bad' }
    if (typeof res.next_nonce === 'string') { pendingNonce = res.next_nonce; pendingAt = mono() }
    return { kind: 'refusal', res }
  }

  /** PERF2: send the head of the line, with as many of the calls behind it as one frame may carry. A single call goes as it always did. */
  async function sendBatch(batch: Entry[]): Promise<BatchOut> {
    if (batch.length > 1) {
      const t = await ensureOpen()
      if (t.frames === true) {
        let out = await attemptFrame(batch, false)
        if (out.kind === 'refusal' && out.res.error === 'stale_nonce') out = await attemptFrame(batch, true) // FIX8 / PERF2 item 5: the one retry with a fresh nonce, for a stale one-time token only
        else if (out.kind === 'refusal' && out.res.error === 'install_unknown' && canReRegister()) { // FIX15: a verified frame refusal (checked above): register again, then the frame once more
          await reRegisterOrAway()
          out = await attemptFrame(batch, true)
          if (out.kind === 'refusal' && out.res.error === 'install_unknown') throw new Error('install_unknown')
        }
        if (out.kind === 'refusal') { const refusal = out.res; return { kind: 'answers', items: batch.map(() => refusal) } } // nothing was run: every call of the frame is refused with the word
        return out
      }
    }
    return { kind: 'answers', items: [await sendEntry(batch[0]!)] }
  }

  async function drain(): Promise<void> {
    if (draining) return
    draining = true
    try {
      while (queue.length > 0 && !closed) {
        const batch = nextBatch()
        for (const e of batch) markSent(e)
        // START3 (RULED 15 Dec 2026 by the team; the person with the server really away): a start (permit) whose FIRST connection is refused at once (refused, no network: not a silence) is answered at once,
        // never held until the call deadline. Nothing was sent. A silence still waits (the attempts beside each other, within the one deadline). Every other call keeps the schedule.
        let refusedAtOnce = false
        const out = await persist(() => sendBatch(batch), (err) => (refusedAtOnce = batch.every((e) => e.call === 'permit') && !wireReached && (err as { startRefused?: boolean } | null)?.startRefused === true))
        if (refusedAtOnce) {
          for (const e of batch) {
            const at = queue.indexOf(e)
            if (at >= 0) queue.splice(at, 1)
            if (e.seq > 0) { seq = Math.max(0, seq - 1); for (const x of queue) if (x.seq > e.seq) x.seq -= 1 }
            settle(e, failed('deadline', e.seq))
          }
          continue
        }
        if (!out) break
        if (out.kind === 'bad') {
          // a frame answer that does not verify: nothing in it is believed. The callers fail closed now; the calls stay once more (the server may have run some: its stored answers come back) so the sequence has no gap
          for (const e of batch) settle(e, failed('bad_signature', e.seq))
          if (batch.every((e) => e.ghost)) { for (const e of batch) { const k = queue.indexOf(e); if (k >= 0) queue.splice(k, 1) } } else for (const e of batch) e.ghost = true
          continue
        }
        // PERF2: a verified `slow_down` (of the whole frame, or of the single call) is not a decision: the calls stay held and the SAME calls are sent again after the pause the server named
        const kept = new Set<Entry>()
        let pause = 0
        if (out.items.length > 0 && out.items.every((r) => !r.ok && r.error === 'slow_down')) {
          const named = (out.items[0] as { retry_after_ms?: unknown }).retry_after_ms
          const first = batch[0]!
          pause = Math.min(SLOW_DOWN_PAUSE_MAX_MS, Math.max(SLOW_DOWN_PAUSE_MIN_MS, typeof named === 'number' && Number.isFinite(named) ? named : 250 * 2 ** first.slowTries))
          for (const e of batch.slice(0, out.items.length)) {
            if (!e.settled && e.slowTries < SLOW_DOWN_TRIES && mono() + pause < deadlineAt(e)) { e.slowTries++; kept.add(e); note('slow_down_retried') }
            else if (!e.settled) note('slow_down_gave_up')
          }
        }
        for (let i = 0; i < out.items.length; i++) {
          const head = batch[i]!
          const res = out.items[i]!
          if (kept.has(head)) continue
          queue.splice(queue.indexOf(head), 1)
          // WIRE1: the server advances its sequence only when it ANSWERED a call. A refusal (ceiling, expired, slow_down, refused ...) leaves it where it was, so the number is given back and the calls
          // behind this one are renumbered: the task goes on (the next call, usually `end_task`) with the next sequence instead of every later call being "stale". A sequence error itself is never "given back".
          // FIX4: a `bad_signature` is not given back either: the server DID answer (its sequence moved on); only the answer we got is not trusted
          if (!res.ok && head.seq > 0 && res.error !== 'seq_stale' && res.error !== 'seq_conflict' && res.error !== 'bad_signature') { seq = Math.max(0, seq - 1); for (const e of queue) if (e.seq > head.seq) e.seq -= 1 }
          // PERF2: a verified `ceiling` on a HELD page request is the held cap, not the task's ceiling: the word `held_cap` (the lifecycle does not end the task on it; the request is held strictly)
          const capped = !res.ok && res.error === 'ceiling' && head.held
          if (!res.ok && res.error === 'ceiling' && !head.held && (res as { credits_out?: unknown }).credits_out === true) creditsOutSeen = true // CREDIT1: the server's additive note that this `ceiling` is the credits running out (never a reason to act by itself)
          if (capped) { heldCapped = true; note('held_cap') }
          settle(head, res.ok
            ? { ok: true, call: res.call, seq: head.seq, body: res.body, serverTime: res.server_time }
            : { ok: false, error: capped ? 'held_cap' : res.error, seq: head.seq, serverTime: res.server_time })
          if (res.ok && head.seq > 0 && deps.onSeq) { try { deps.onSeq(head.seq) } catch { /* a note to self never breaks a call */ } } // ORPHAN1
        }
        if (heldCapped) sweepHeld()
        if (kept.size > 0 && !closed) await sleep(pause)
      }
      // Nothing waiting but the link is away: keep trying to reach the server so `back` is reported without waiting for the next call.
      if (!closed && deps.link.state() === 'away') await persist(async () => { const t = await ensureOpen(); pendingNonce = await withDeadline(t.nonce()); pendingAt = mono() })
      if (!closed && queue.length > 0) { draining = false; void drain() }
    } finally { draining = false }
  }

  const failed = (error: GuardFailure, s = 0): GuardResult => ({ ok: false, error, seq: s })
  /**
   * LIMIT1 (e) (RULED 15 Dec 2026 by the team; real run REAL25: a page that sent 800 requests in 20 s put its passive held-request decisions in front of the agent's own step decisions, which then waited out the line).
   * The number a call carries is the server's order of answering, and it is only bound to a call when the call is SENT (the signature is made then; a call that never left the device gives its number back, below). So a
   * decision a step waits for (anything that is not a held page request) goes ahead of the held page requests that have NOT yet been sent: it takes the number of the first of them and every unsent call behind it moves
   * one place back. A call that was sent (or may have been run: a ghost) never moves, calls of the same kind keep their order, and a held request is never moved ahead of anything. Counted (`jumped`).
   */
  function enqueue(entry: Entry): void {
    if (entry.seq > 0 && !entry.held) {
      const at = queue.findIndex((x) => x.held && x.seq > 0 && x.sentAt === null && !x.ghost && !x.settled)
      if (at >= 0) {
        entry.seq = queue[at]!.seq
        for (let i = at; i < queue.length; i++) if (queue[i]!.seq > 0) queue[i]!.seq += 1 // LIMIT2 (SEC-R28): a call with no task (seq 0) is not part of the task's numbers
        queue.splice(at, 0, entry)
        counters.jumped += 1
        return
      }
    }
    queue.push(entry)
  }
  /**
   * PERF2 (RULED 10 Dec 2026 by the team): a call's deadline starts when it is SENT, not when it is queued (a heavy page queues 100 calls at once; their time in the line is not the server's). While it waits
   * in the line it has its own bound, the same length: a call that would wait longer than that fails with its own word (`deadline_in_queue`), is taken out of the line and gives its sequence number back (it was never
   * sent, so the server never saw it). Once sent, the deadline is on the wire: the caller fails (`deadline`, as before) and the call stays at the head of the line until the server answers it, so the sequence has no gap.
   */
  function markSent(e: Entry): void {
    if (e.sentAt !== null) return
    e.sentAt = mono()
    try { e.scope?.onSent?.() } catch { /* a note to the watching route never breaks a call */ }
    if (e.timer) clearTimeout(e.timer)
    e.timer = e.settled ? null : setTimeout(() => onWireDeadline(e), settings.callTimeoutMs)
  }
  function onWireDeadline(e: Entry): void {
    e.timer = null
    if (e.settled) return
    note('deadline_on_wire')
    settle(e, failed('deadline', e.seq))
  }
  function onQueueDeadline(e: Entry): void {
    e.timer = null
    if (e.settled || e.sentAt !== null) return
    const at = queue.indexOf(e)
    if (at >= 0) {
      queue.splice(at, 1)
      if (e.seq > 0) { seq = Math.max(0, seq - 1); for (const x of queue) if (x.seq > e.seq) x.seq -= 1 } // never sent: the number is given back and the calls behind it are renumbered
    }
    note('deadline_in_queue')
    settle(e, failed(fails > 0 || deps.link.state() === 'away' ? 'deadline' : 'deadline_in_queue', e.seq)) // a line that is failing is "no server" (the away rules read `deadline`); one that is only busy is not
  }
  /** PERF2: when (monotonic) a call's own deadline passes: callTimeoutMs after it was SENT (a call still waiting in the line has not started its clock) */
  const deadlineAt = (e: Entry): number => (e.sentAt ?? e.queuedAt) + settings.callTimeoutMs
  /** PERF2: the server answered `ceiling` to a held page request of this task: the held count never goes down, so every later held request has the same answer */
  let heldCapped = false
  /** CREDIT1: a verified `ceiling` of this task carried the note that it was the credits running out */
  let creditsOutSeen = false
  /** CREDIT3: the Worker said (permit answer `credits_on`) that it reads a step identity; only then does a `decide` body carry `sid` */
  let stepIdsOn = false
  /** CREDIT10: the Worker said (permit answer `credits_ap`) that it reads the approval marker `ap` on a `decide` body */
  let apOn = false
  /** CREDIT12: the Worker said (permit answer `credits_rep`) that it reads the `rep` of an end report */
  let repOn = false
  /** EFF-U5: the Worker said (the note `plk_on` of its signed permit answer) that its records take the page-link provenance fact; only then is one sent. Nothing a page or the model writes can set it. */
  let pageLinkOn = false
  /** the held requests still waiting (never answered by the server: a frame stops at its first refusal) get the same answer at once, with their sequence numbers given back; calls the server may have run (ghosts) are left to be answered */
  function sweepHeld(): void {
    for (const e of [...queue]) {
      if (!e.held || e.settled || e.ghost) continue
      queue.splice(queue.indexOf(e), 1)
      if (e.seq > 0) { seq = Math.max(0, seq - 1); for (const x of queue) if (x.seq > e.seq) x.seq -= 1 }
      note('held_cap')
      settle(e, failed('held_cap', e.seq))
    }
  }
  /** PERF2: what this connection did to the calls (counted, never their content) */
  const counters = { frames: 0, framed_calls: 0, queue_full: 0, deadline_in_queue: 0, deadline_on_wire: 0, slow_down_retried: 0, slow_down_gave_up: 0, held_cap: 0, socket_reopened: 0, wait_ms: 0, sign_in: 0, own_calls: 0, held_calls: 0, jumped: 0, queue_full_own: 0, queue_full_held: 0 }
  // STOP1 (RULED 14 Dec 2026): own_calls = decision calls the task's OWN steps made (the 150 the server counts), held_calls = decision calls a held page request made (the server's own cap of 600). Counts only: what a task that
  // ended at the decision ceiling asked is told on the ceiling notice, so a real run can say which of the two ate the 150 (the record of the founder's run could not).
  type CounterKind = Exclude<keyof typeof counters, 'frames' | 'framed_calls' | 'wait_ms' | 'sign_in' | 'own_calls' | 'held_calls' | 'jumped' | 'queue_full_own' | 'queue_full_held'>
  const logged = new Set<CounterKind>()
  /** one counter up, and one log line the first time a kind happens on this connection (no content: the kind and the task id only) */
  function note(kind: CounterKind): void {
    counters[kind] += 1
    if (!logged.has(kind)) { logged.add(kind); try { (deps.log ?? ((l: string) => console.warn(l)))(`guard.net ${kind} task=${deps.taskId ?? '-'}`) } catch { /* a log never breaks a call */ } }
  }

  return {
    enabled,
    /** One call. Resolves with the server's answer, or a typed failure (the caller fails closed on anything not `ok`). Never rejects. */
    call(call: GuardCall, body: unknown): Promise<GuardResult> {
      if (!enabled) return Promise.resolve(failed('off'))
      if (closed) return Promise.resolve(failed('closed'))
      const typed = checkTypedFactsCopy(body, call === 'report_telemetry' ? REPORT_FACT_KEYS : FACT_KEYS) // TELEM2: the one call with its own closed key list (the decision report's); FIX2 (L2): what is queued, signed and sent is the checked DEEP COPY, never the caller's object
      if (!typed.ok) return Promise.resolve(failed('not_typed'))
      body = typed.copy
      if (heldCapped && isHeldRequest(call, body)) { note('held_cap'); return Promise.resolve(failed('held_cap')) } // the server has said this task's held requests are over their cap: it is the same answer again, not sent
      const heldCall = isHeldRequest(call, body)
      // LIMIT1 (e2): a held page request leaves the step reserve free; counted apart (own / held) so a real run can say which of the two the full line turned away
      const reserve = Math.min(STEP_RESERVE, Math.floor(settings.maxQueue / 4))
      if (queue.length >= settings.maxQueue || (heldCall && queue.reduce((n, e) => n + (e.held ? 1 : 0), 0) >= settings.maxQueue - reserve)) { counters[heldCall ? 'queue_full_held' : 'queue_full_own'] += 1; note('queue_full'); return Promise.resolve(failed('queue_full')) }
      const isTask = TASK_CALLS.includes(call)
      const entry: Entry = { call, body, seq: isTask ? ++seq : 0, rid: newRid(), resolve: () => {}, settled: false, timer: null, size: JSON.stringify(body)?.length ?? 0, queuedAt: mono(), sentAt: null, slowTries: 0, held: isHeldRequest(call, body) }
      const scope = currentCallScope()
      if (scope) entry.scope = scope
      const done = new Promise<GuardResult>((resolve) => { entry.resolve = resolve })
      if (call === 'decide' || call.startsWith('decide_')) { if (entry.held) counters.held_calls += 1; else counters.own_calls += 1 } // STOP1: counts only
      entry.timer = setTimeout(() => onQueueDeadline(entry), settings.callTimeoutMs)
      enqueue(entry)
      try { entry.scope?.onQueued?.(queue.length) } catch { /* a note to the watching route never breaks a call */ }
      void drain()
      return done
    },
    /** The device's network changed: try again at once, not at the next step of the schedule. */
    networkChanged(): void { fails = 0; wake?.() },
    /** The task ended: nothing more is sent; waiting calls answer `closed`. */
    close(): void {
      if (closed) return
      closed = true
      if (logged.size > 0) { try { (deps.log ?? ((l: string) => console.warn(l)))(`guard.net summary task=${deps.taskId ?? '-'} ${Object.entries(counters).map(([k, v]) => `${k}=${v}`).join(' ')}`) } catch { /* a log never breaks a close */ } }
      for (const e of queue.splice(0)) settle(e, failed('closed', e.seq))
      wake?.(); abortOpen?.(); dropTransport()
    },
    /** START1: true once any call of this connection was handed to the wire; false = nothing could have reached the server, so a start that failed before may safely be tried again on a fresh connection */
    reachedWire: (): boolean => wireReached,
    pending: (): number => queue.length,
    /** PERF2: the counters of this connection (read by tests and by the run's diagnostics) */
    stats: (): Readonly<typeof counters> => ({ ...counters, wait_ms: waitSpans.length ? waitUnion() : 0 }),
    lastSeq: (): number => seq,
    /** CREDIT1: the task's `ceiling` was the credits running out (the server's additive note); false on every older server */
    creditsOut: (): boolean => creditsOutSeen,
    /** CREDIT3 */
    /** AWAY3: the live connection gave no answer in time: drop the socket so the next send opens a fresh one (no call is lost: the line keeps its calls; nothing is answered or decided by this) */
    reopen: (): void => { if (!closed) { dropTransport(); note('socket_reopened') } },
    setStepIds: (on: boolean): void => { stepIdsOn = on },
    stepIds: (): boolean => stepIdsOn,
    setReport: (on: boolean): void => { repOn = on },
    repMarker: (): boolean => repOn,
    setApMarker: (on: boolean): void => { apOn = on },
    apMarker: (): boolean => apOn,
    /** EFF-U5 */
    setPageLinkKey: (on: boolean): void => { pageLinkOn = on },
    pageLinkKey: (): boolean => pageLinkOn,
  }
}
export type GuardConnection = ReturnType<typeof createGuardConnection>
