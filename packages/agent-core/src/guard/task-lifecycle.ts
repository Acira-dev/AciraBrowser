// SPDX-License-Identifier: AGPL-3.0-only
// WIRE1: the life of one agent task as far as Acira's guard server is concerned. The run manager calls `begin` when a task is about to start and `end` when it has ended (one line each).
//
//  begin: no account session = the task does not start (the panel shows the sign-in card from its own account state; this is the backstop for every other way a task can start);
//         the install registers once (small proof of work); a PERMIT is asked for, which makes the server's ledger take one task from the month's allowance;
//         `none_left` / `too_many_running` / `device_revoked` each refuse with their own typed reason; the permit is verified against public keys that SHIP WITH THE APP and kept for the task;
//         the server away at start: at most 5 tasks may start (the link counts them), they are reported once it is back (they are counted late), a 6th waits for the connection.
//  end:   the session is closed, the signed receipt is verified, `{decisions}` is kept for the receipt line of the panel, the account's allowance is refreshed.
//  Ceilings (150 server decisions a task by default: RULED 10 Dec 2026 by the team, services/acira-guard session.ts) end a task with the typed reason `guard.ceiling`; a task already running always finishes otherwise.
// Modes (`guard.mode`): off = nothing here runs (the module is not even constructed); shadow = the same calls are made and recorded, but a task is NEVER refused or stopped; enforce = the gate above.
// Fail closed: a missing key, a bad signature, a malformed answer is a refusal in enforce mode, never an allow. Nothing but typed facts and ids ever leaves the device (the connection checks it).
import { createHash } from 'node:crypto'
import type { GuardConnection, GuardNet, GuardResult } from './net'
import type { GuardCall } from './net/envelope'
import { isPersonWaiting } from './person-wait'
import { currentTask } from './task-context'
import type { PermitView } from './remote-decision-client'
import { registerInstall } from './net/register'
import type { LinkResult } from './device-link'
import { StartCancelled, createStartCancels } from './task-cancel' // FIX2 (R2)
import { accountSlot, checkGrant, checkSettlement } from './net/offline-grant' // FIX6 (R4-01); FIX10: accountSlot
import type { AwayTable } from './away-table' // GUARD U9
import { failureCause } from './net/cause' // CONN2
import { keysValidAt } from './net/key-chain' // KEY1
import { checkPermit, checkReceipt } from './net/signed'
import type { PermitFacts, PublicKeyInfo } from './net/signed'
import type { RemoteFailure } from './remote-decision-client'
import { parseEndCredits } from './credits'
import type { GuardCredits } from './credits'
import { noteTaskEnd, noteTelemetryGrant } from './telemetry/observer' // TELEM0

/** EFF-U1: the Continue voucher exactly as the server wrote it (opaque tokens: the device never reads inside it) */
export interface ContVoucherWire { ct: string; ca: string; cc: string; cu: number; ck: string; c1: string; c2: string }
export type GuardMode = 'off' | 'shadow' | 'enforce'
export const GUARD_RULES_VERSION = 'dev-1'

export type GuardRefusalReason = 'signin_required' | 'second_step_required' | 'none_left' | 'too_many_running' | 'device_revoked' | 'device_limit' | 'away_limit' | 'bad_permit' | 'unavailable' | 'no_server' /* CUT: no_server */ | 'no_profile' /* REVIEW */ | 'network_busy' // 24 Dec 2026: a new computer's registration slowed down by the network's budget

const REFUSAL_TEXT: Record<GuardRefusalReason, string> = {
  signin_required: 'Sign in to use your AI.',
  second_step_required: 'This account now uses a second sign-in step. Sign in again to continue.',
  none_left: 'You have used all your tasks for this month.',
  too_many_running: 'Too many tasks are running at once. Wait for one to finish.',
  device_revoked: 'This computer is no longer linked to your account.',
  device_limit: 'Your plan allows fewer linked computers. Remove one from your account, or upgrade.',
  // FIX14 (RULED 10 Dec 2026 by the team): true for a person who never started a task as well as for one whose few offline starts are used up (the old sentence said the few tasks "have started"); the panel words the card itself
  away_limit: 'Acira\'s safety server can\'t be reached, so this task did not start. Wait for the connection.',
  bad_permit: 'Acira could not verify the permit for this task, so it did not start.',
  unavailable: 'Acira\'s safety server isn\'t ready, so the task did not start.',
  no_server: 'This copy of Acira has no safety server to check tasks with, so the task did not start.', // CUT: a cut build without a server address or pinned keys
  no_profile: 'This task has no browser profile to run for, so it did not start. Start it from a browser window.', // REVIEW (ruled 17 Dec 2026 by the team)
  network_busy: 'Acira\'s safety server is busy on your network right now. Try again in a few minutes.', // 24 Dec 2026 (the team's words): a NEW computer whose registration the network's budget slowed down, twice; the server is up
}

/** The run does not start. `code` is `guard_<reason>`: the panel and any other caller can tell the cases apart. */
export class GuardTaskRefused extends Error {
  readonly code: string
  /**
   * FIX10 (WIRE-3d of the real-app tester), RULED 10 Dec 2026 by the team: a start refused because the server is away and no offline start is left (no grant, used up, expired, starts 0) is SHOWN IN THE CHAT as the
   * run's own events (the away line and this refusal sentence as the failure card), never a task that silently does nothing. The run manager reads this flag; every other refusal is still thrown before anything exists.
   */
  readonly shownInChat: boolean
  constructor(readonly reason: GuardRefusalReason) {
    super(REFUSAL_TEXT[reason])
    this.name = 'GuardTaskRefused'
    this.code = `guard_${reason}`
    this.shownInChat = reason === 'away_limit'
  }
}

export interface BeginInput {
  runId: string
  chatId?: string
  principal: string
  /** the run's posture as the runtime names it */
  posture: string
  homeProfileId: string
}
/** COUNT2: `stepsTaken` = the TOOL steps the run took (reads answered on this computer included), not the model's turns: the server gives a task back only when it saw no decision AND this is 0. Absent = 0 (a task that never started). */
export interface EndInput { state: 'done' | 'stopped' | 'error'; stepsTaken?: number; /** CREDIT12: steps that did not (all) happen, and a yes to a download; sent only to a Worker that said it reads it */ rep?: ReadonlyArray<{ r: 'no' | 'fail' | 'yes'; sid?: string; class?: string }> }

/** What the run manager sees. */
export interface GuardTaskHooks {
  begin(i: BeginInput): Promise<void>
  end(runId: string, i: EndInput): Promise<void>
  /** The receipt line of a finished task (null/undefined when the server did not sign one); read once. */
  receiptOf(runId: string): { decisions: number; /** CREDIT1: what the task cost, when the server said (display only) */ credits?: GuardCredits } | undefined
  /** FIX2 (R2): Stop. With a run id: that run's start / end wait ends at once. Without: every start that is waiting right now. */
  cancel?(runId?: string): void
}

export interface TaskLifecycleDeps {
  net: GuardNet
  mode: () => GuardMode
  account: {
    signedIn(): boolean
    /** The opaque session reference the envelope carries (`^[A-Za-z0-9._~+/=-]{1,128}$`). The server IGNORES it (WIRE2): a claimed account id counts for nothing. */
    sessionRef(): string | Promise<string>
    /** WIRE2: the account's access token (the session manager renews it). It travels as `Authorization: Bearer` on the HTTP calls and the WebSocket upgrade, never inside a body, and is never logged. The server verifies it and takes the account ONLY from it. */
    credential?(): string | null | Promise<string | null>
    /** Refresh the cached allowance (the panel reads it); never throws into the lifecycle. */
    refresh(): Promise<unknown>
    /** ACCT3: the browser profile the running code is for (undefined = none: signed out). Absent = one account for the whole app (tests, the older composition). */
    profileNow?(): string | undefined
    /** ACCT3: runs `fn` (and what it awaits) as that profile: every other member of this port then answers for it. */
    inProfile?<T>(profileId: string, fn: () => T): T
  }
  /** WIRE4 (part 3): links this install to the signed-in account (guard/device-link.ts); asked before every task, it asks the backend once per account. Absent = no accounts backend to link to. ACCT3: it answers for the profile it is asked in (`account.inProfile`). */
  deviceLink?: { ensure(): Promise<LinkResult> }
  /** Run events for the panel: the two status lines, the ceiling note. */
  /** `first` (FIX8): the "server is back" line of a task that START found the server again: no earlier "away" line was shown in its chat, the per-run filter lets that one line through */
  emit(runId: string, event: { type: 'notice'; level: 'info' | 'warn'; tpl: string; values?: Record<string, number> }, opts?: { first?: true; now?: true }): void
  /** Is the run known to the runtime yet (a notice for it can be recorded)? */
  runExists?(runId: string): boolean
  /** FIX2 (R2): how long a task that got its permit may stay without a registered run before it is released (ms; default 20 s). */
  startGraceMs?: number
  /** Stop a run (a ceiling ended it). */
  stopRun(runId: string, reason: string): void
  /** INS8 (I-M2): the server refused this session because the account has a second sign-in step it has not passed (turned on after this sign-in). Treated like a revoked session: the app signs out (Stop everything first), then asks for sign-in. */
  onSecondStep?(profileId?: string): void
  /** TELEM6: the person's usage-statistics choice is not "send" (the report setting is off / local, or the browser's own usage statistics are off): the permit says so and the server keeps NO row of the task (level T0). Absent = not stated (an older app: the server's default). */
  statsOff?(): boolean
  platform: 'win' | 'mac' | 'linux'
  appVersion: string
  now?: () => number
  log?: (what: string, error?: unknown) => void
  /** test seam: how often and how fast a notice waits for its run to exist */
  noticeRetry?: { tries: number; everyMs: number }
  /** deadline of the "is the server back" look at a task start while the link is away (ms, default 2000) */
  probeMs?: number
  /** CONN2: how long a task start waits for the look at the server it joins or makes while the link is away (ms, default `START_PROBE_MS`) */
  startProbeMs?: number
  /** UX2: how long a task start waits for the server when the LAST start already found it unreachable (default 2500 ms); a server believed healthy keeps the link's whole call deadline. */
  fastFailMs?: number
  /** UX2: how long after a start that found the server unreachable the next start counts as "known down" (default 60 s). */
  knownDownMs?: number
  /** WIRE4: seconds between the quiet looks for the server while the link is away and a task is open (default 1, 2, 5, 15, 30; the last repeats) */
  reconnectSchedule?: readonly number[]
  /** FIX6 (R4-08): the clock of the throttles (monotonic; default `performance.now()`). */
  monotonic?: () => number
  /** FIX7 (R4-04): how often (ms, default 5000) the open tasks are looked at for an expired permit (a decision looks too) */
  expiryCheckMs?: number
  /**
   * ORPHAN1: how many tool steps a task of an EARLIER run of the app took (the run's own record in the store). Undefined = the run is not known: the task is then ended with one step, so the server counts it (a doubtful
   * task is counted, never given back); a known run that did nothing says 0 and the server gives it back.
   */
  stepsOf?: (runId: string) => number | undefined
  /** ORPHAN1: the longest one pass of ending left-over tasks takes (ms, default 8000); a start waits no longer than that for it */
  orphanBudgetMs?: number
  /** CONN1: how long the server must have been away before the chat line says so (ms, default 5000; 0 = at once; the away rules decide at once either way) */
  awayShowMs?: number
  /** ORPHAN1: how long after the app starts the left-over tasks of the last run are ended in the background, without waiting for a task to start (ms, default 15000: the account's session has been restored by then) */
  launchPassMs?: number
  /** 24 Dec 2026: the pause before the one quiet second try of a registration the server slowed down (ms; default REGISTER_RETRY_MS). Tests shorten it. */
  registerRetryMs?: number
  /** TELEM9 (C): when (ms after the end) an end the server could not be told is tried again while the app stays open (default 4 s, 30 s, 2 min) */
  endRetryMs?: number[]
}

interface TaskState { runId: string; /** ACCT3: the browser profile whose account this task runs under, from its start to its end */ profile?: string; conn: GuardConnection | null; permit?: PermitFacts; permitSig?: string; offline: boolean; ceiling: boolean; ended: boolean; stopped?: string; signedOutRefusals?: number; badAnswers?: number
  /** FIX19: the server lost this task's session (`task_unknown`, FIX15): its connection is set aside; the one end_task that lets the accounts count it down is sent when the task ends */
  lost?: boolean
  /** FIX7 (REVIEW4 R4-04): how long the permit lives (signed `expires_at - issued_at`) and when, on the MONOTONIC clock, the device stops the task if no verified answer renewed it (permit lifetime + `PERMIT_GRACE_MS`) */
  lifetimeMs?: number; deadline?: number
  /** FIX8: when (monotonic) the deadline was last renewed (the permit, a verified answer, a keep-alive) and whether a keep-alive is on its way */
  renewedAt?: number; keeping?: boolean
  /** EFF-U1: the chat the task belongs to (a Continue voucher of its ceiling pause is kept per chat) */
  chatId?: string
  /** ORPHAN1: when (wall clock) the task was noted in the journal of open tasks */
  openedAt?: number }

/** FIX8, RULED 10 Dec 2026 by the team: a run that waits for the PERSON is kept alive with one light signed keep-alive per this fraction of the permit's lifetime (about 6.7 minutes of 20) */
const KEEP_ALIVE_FRACTION = 3

/**
 * FIX7 (REVIEW4 R4-04), RULED 10 Dec 2026 by the team: the device enforces the permit's signed `expires_at` itself, measured with a MONOTONIC clock from the moment the permit was verified (never the wall clock:
 * a clock set back does not extend it, one set forward does not end it early), plus this grace. The server slides its own copy of the expiry with every call it admits (`service.ts`: now + the permit lifetime), so every
 * VERIFIED answer of the server renews the device's deadline by one lifetime (`noteAnswered`); a task whose server stops answering (or never answers again) runs out at expiry + grace and stops with the existing expired
 * sentence, exactly like the server's own `expired` refusal.
 */
export const PERMIT_GRACE_MS = 60_000
/** UX2: the short wait of a task start that gave up waiting for a server the last start already found unreachable. */
class GaveUpWaiting extends Error {}
/** a permit's signed lifetime is trusted up to a day (the server's is 20 minutes); a longer one is cut to it */
const MAX_PERMIT_LIFETIME_MS = 24 * 60 * 60_000
/**
 * FIX10 (E), RULED 10 Dec 2026 by the team (the REVIEW4 R4-04 rest): a task started offline, under a grant, has a time limit: the task time cap the grant carries (the server's `max_task_ms`, 2 hours), measured
 * on the MONOTONIC clock from its start, ends it with the existing expired sentence and closes any open card (the stop). A grant that names none is read as this default, never as no limit.
 */
const DEFAULT_OFFLINE_TASK_MS = 2 * 60 * 60_000
/** at most one ask for a replacement grant per this long (monotonic) when the device thinks its grant is due and the server does not agree (a PC clock that is far off) */
const DUE_ASK_GAP_MS = 10 * 60_000
/** FIX15: at most this many registrations again in this window (a server that keeps forgetting this computer does not make it solve proofs of work in a loop), the pause between them doubling from REREGISTER_PAUSE_MS */
const REREGISTER_MAX = 3
const REREGISTER_WINDOW_MS = 5 * 60_000
const REREGISTER_PAUSE_MS = 1000
/** FIX15: at most one fetch of the server's chain per this long for an answer signed by a key not seen certified yet */
const KEYS_REFRESH_GAP_MS = 30_000

/**
 * WIRE5 (REVIEW3 R3-04): the server's typed refusals of a DECISION call that end a RUNNING task: a computer or account that was revoked, a task the server has already ended, a permit that ran out (the server slides
 * it with every admitted call, so `expired` means the task was silent for a whole lifetime or reached the task cap: there is no renewal to wait for), a sign-in the server can no longer verify (twice in a row with no
 * answer between: a server whose verifier is momentarily unavailable gives the same word, so one refusal alone is not a verdict). The run stops with a typed reason (`stopRun`) and ONE plain chat line (`tpl`), never the
 * away mode and never "keep asking". `none_left` is not here on purpose: a task that runs out of tasks mid-way finishes normally, up to the ceiling.
 */
const STOP_FOR: Readonly<Record<string, { code: string; tpl: string; after: number }>> = {
  device_revoked: { code: 'guard_device_revoked', tpl: 'guard.revoked', after: 1 },
  task_ended: { code: 'guard_task_ended', tpl: 'guard.task_ended', after: 1 },
  expired: { code: 'guard_expired', tpl: 'guard.expired', after: 1 },
  sign_in_required: { code: 'guard_signed_out', tpl: 'guard.signed_out', after: 2 },
  second_step_required: { code: 'guard_second_step', tpl: 'guard.second_step', after: 1 }, // INS8 (I-M2)
  // FIX4 (REVIEW3 R3-02): three decision answers of one task whose signature did not check against the pinned keys (never forgiven by a good answer in between: an attacker alternating does not get further): the task stops
  bad_signature: { code: 'guard_bad_answer', tpl: 'guard.bad_answer', after: 3 },
}

/** 24 Dec 2026: the pause before the one quiet second try of a registration the server slowed down (its budget refills one registration per address every 10 s) */
export const REGISTER_RETRY_MS = 5_000
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const idOf = (raw: string, prefix: string): string => (ID_RE.test(raw) ? raw : `${prefix}${createHash('sha256').update(raw).digest('hex').slice(0, 24)}`)
const POSTURE: Record<string, 'ask_more' | 'standard' | 'hands_off'> = { read_only: 'ask_more', ask_first: 'standard', skip_confirmations: 'hands_off' }
const END_REASON: Record<EndInput['state'], 'done' | 'stopped' | 'failed'> = { done: 'done', stopped: 'stopped', error: 'failed' }

export function createTaskLifecycle(deps: TaskLifecycleDeps) {
  const { net } = deps
  const now = deps.now ?? Date.now
  // KEY1: every signature is checked against the CERTIFIED keys of the net's chain (net/key-chain.ts): the pinned roots certify, the server's chain arrives on its answers. Nothing else can be handed in.
  const publicKeys = (): readonly PublicKeyInfo[] => net.keyChain.publicKeys()
  const publicKeysAt = (at: number): readonly PublicKeyInfo[] => net.keyChain.publicKeysAt(at)
  // FIX6 (R4-01): the link accepts an offline start only with a grant that verifies against the keys that ship with the app and names THIS install
  net.link.setGrantVerifier((g) => { const id = net.identity(); return id !== null && checkGrant(g, { keys: publicKeysAt, installId: id.installId }).ok }) // KEY1: a stored grant is judged by the certificate's window at its own issue time
  const tasks = new Map<string, TaskState>()
  const receipts = new Map<string, { decisions: number; credits?: GuardCredits }>()
  // EFF-U1 (RULED 14 Dec 2026 by the team): when the SERVER stopped a task at its step ceiling, its end answer carries a signed Continue voucher (services/acira-guard permit/continue.ts). It is kept here in memory, per profile and chat, for the
  // person's Continue (the next task of that chat), and brought back ONCE inside the next permit. The device decides nothing with it: the server checks the signature, the install, the account, the age and the single use, and a task it does not
  // accept is simply started the normal way (with its start charge). A voucher that is missing, forged or used before gains nothing; an older server never issues one.
  const vouchers = new Map<string, { v: ContVoucherWire; at: number }>()
  const VOUCHER_KEEP_MS = 30 * 60_000
  const voucherKey = (profile: string | undefined, chat: string | undefined): string | undefined => (chat ? `${profile ?? ''}|${chat}` : undefined)
  const keepVoucher = (profile: string | undefined, chat: string | undefined, body: unknown): void => {
    const k = voucherKey(profile, chat)
    const c = (body as { cont?: unknown } | null)?.cont as Partial<ContVoucherWire> | null | undefined
    if (!k || !c || typeof c !== 'object' || typeof c.ct !== 'string' || typeof c.ca !== 'string' || typeof c.cc !== 'string' || typeof c.cu !== 'number' || typeof c.ck !== 'string' || typeof c.c1 !== 'string' || typeof c.c2 !== 'string') return
    if (vouchers.size >= 20) vouchers.delete(vouchers.keys().next().value as string)
    vouchers.set(k, { v: { ct: c.ct, ca: c.ca, cc: c.cc, cu: c.cu, ck: c.ck, c1: c.c1, c2: c.c2 }, at: performance.now() })
  }
  /** the voucher of this chat, once (taken out whatever the permit answers), and only while it is young */
  const takeVoucher = (profile: string | undefined, chat: string | undefined): ContVoucherWire | undefined => {
    const k = voucherKey(profile, chat)
    const e = k ? vouchers.get(k) : undefined
    if (k) vouchers.delete(k)
    return e && performance.now() - e.at < VOUCHER_KEEP_MS ? e.v : undefined
  }
  const cancels = createStartCancels() // FIX2 (R2)
  // ORPHAN1 (RULED 14 Dec 2026 by the team): the note of the tasks this install has open at the server (net/open-tasks.ts), and the ends that run in the background after Stop. Without it a window closed right after
  // Stop (or a crash) left the task counted as running at the accounts and every start of the next launch was refused `too_many_running`.
  const journal = net.openTasks ?? null
  const backgroundEnds = new Set<Promise<unknown>>()
  const inBackground = (p: Promise<unknown>): void => { const q: Promise<unknown> = p.catch(() => undefined).finally(() => { backgroundEnds.delete(q) }); backgroundEnds.add(q) }
  /**
   * REVIEW: how many ends of this install's OWN tasks (an ordinary end, Stop's end told in the background, a lost session's end) the server has confirmed in this run of the app; the left-over tasks of an earlier run are
   * `orphansEnded` (TELEM9 E). A start compares both before and after its permit: an end that landed after the server judged the permit freed a place the refusal does not know about.
   */
  let endsTold = 0
  const confirmedSeq = new Map<string, number>()
  let seqTimer: ReturnType<typeof setTimeout> | null = null
  const SEQ_NOTE_MS = 400
  const writeSeqs = (): void => {
    if (seqTimer) { clearTimeout(seqTimer); seqTimer = null }
    for (const [id, n] of [...confirmedSeq]) {
      const s = tasks.get(id)
      if (s && !s.ended && journal && s.openedAt !== undefined) { try { journal.put({ id, p: s.profile ?? '', s: n, at: s.openedAt }) } catch { /* a note to self */ } }
    }
    confirmedSeq.clear()
  }
  const noteSeq = (runId: string, n: number): void => {
    confirmedSeq.set(runId, Math.max(n, confirmedSeq.get(runId) ?? 0))
    if (!seqTimer) { seqTimer = setTimeout(writeSeqs, SEQ_NOTE_MS); (seqTimer as { unref?: () => void }).unref?.() }
  }
  let launchPassDone = false
  let registered = false
  let beginning = 0
  let pendingBack = false // FIX8: a "server is back" line with no open task to tell, kept for the task that is starting
  let idReports = 0 // FIX8: reports that carried task ids made so far: a start that flushed one before its permit does not ask again at its end (a refusal that is not final waits for the NEXT chance)
  const sessionRef = async (): Promise<string> => String(await deps.account.sessionRef())
  // ACCT3: the session reference, the token and the account slot belong to the BROWSER PROFILE the task runs for (one account per profile; two profiles may hold two accounts on this one computer)
  const profileKey = (): string => deps.account.profileNow?.() ?? ''
  const within = <T,>(profile: string | undefined, fn: () => T): T => (profile && deps.account.inProfile ? deps.account.inProfile(profile, fn) : fn())
  const refs = new Map<string, string>()
  // without per-profile accounts (inProfile absent) every profile collapses to the one slot, as before ACCT3
  const slotKey = (p: string): string => (deps.account.inProfile ? p : '')
  const getRef = (p: string = profileKey()): string => refs.get(slotKey(p)) ?? ''
  const setRef = (v: string, p: string = profileKey()): void => { refs.set(slotKey(p), v) }
  const refGetterFor = (p: string): (() => string) => () => getRef(p)
  const refGetter = (): string => getRef()
  /** the connection reads the token at every send (the session manager renews it); a failure is "no token", the server then refuses the permit */
  const credGetterFor = (p: string): (() => Promise<string | null>) => async () => { try { return (await within(p, () => deps.account.credential?.())) ?? null } catch { return null } }
  const credGetter = async (): Promise<string | null> => credGetterFor(profileKey())()
  /** WIRE4 (part 3): a RUNNING task finishes after a sign-out: its connection keeps the last access token it was given (in memory, this task only, never the refresh token) while the session is gone.
   *  The next task starts the normal way: no session = no task. */
  const taskCredential = (p: string = profileKey()): (() => Promise<string | null>) => {
    let last: string | null = null
    return async () => { const c = await credGetterFor(p)(); if (c) last = c; return c ?? last }
  }

  const noticeSoon = (runId: string, level: 'info' | 'warn', tpl: string, opts?: { first?: true; now?: true }, values?: Record<string, number>): void => {
    const retry = deps.noticeRetry ?? { tries: 40, everyMs: 100 }
    let left = retry.tries
    const attempt = (): void => {
      if (deps.runExists && !deps.runExists(runId)) { if (--left > 0) setTimeout(attempt, retry.everyMs); return }
      try { deps.emit(runId, { type: 'notice', level, tpl, ...(values ? { values } : {}) }, ...(opts ? [opts] as const : [])) } catch (e) { deps.log?.('guard.notice', e) }
    }
    attempt()
  }

  // WIRE4 (part 4): while the link is away and a task is open (one that started without the server holds no connection, and the asking mode sends nothing), NOTHING would look for the server again until the next
  // task starts: the "back" line never reached the running task and the late report waited for a task start. A quiet look at the server on the reconnect schedule (1, 2, 5, 15, 30 s, the last repeating) while
  // the link is away and a task is open; the first success tells the link (`back`, the status line, the late report). It stops by itself when the link is up or no task is open.
  let backWatch: ReturnType<typeof setTimeout> | null = null
  const watchBack = (n = 0): void => {
    if (backWatch || deps.mode() === 'off') return
    const schedule = deps.reconnectSchedule ?? REPROBE_SCHEDULE
    backWatch = setTimeout(() => {
      backWatch = null
      // CONN2 (RULED 14 Dec 2026 by the team; live29: the app said "can't be reached" for five minutes and worked at once after a relaunch): the look goes on for as long as the app runs and the link is away (or an offline
      // start is still unreported), with or without a task open: a start that was refused left no task, and nothing looked for the server again until the person pressed Send.
      if (net.link.state() !== 'away' && net.link.startedOfflineAll().length === 0) return
      void probe({ force: true }).then((back) => { if (!back) watchBack(n + 1) }, () => watchBack(n + 1))
    }, (schedule[Math.min(n, schedule.length - 1)] ?? 30) * 1000)
    ;(backWatch as { unref?: () => void }).unref?.()
  }

  const slotNow = (): string => accountSlot(getRef()) // FIX10 (C): the signed-in account's slot in the sealed store
  /** UX2: (monotonic) when a task start last found Acira's server unreachable (deadline, no answer). Cleared by the first answer to a permit. Read only by `hooks.begin` to give up early; never by a decision. */
  let lastUnreachableAt = Number.NEGATIVE_INFINITY
  const startOffline = (s: TaskState, enforce: boolean, serverCannot = false): void => {
    if (!serverCannot) lastUnreachableAt = mono() // REVIEW: a server that ANSWERED is not unreachable (the next start asks it again at once)
    watchBack() // CONN2: even a start that is REFUSED here (no grant, the limit) leaves the link away: the look at the server goes on (1, 2, 4, 8, then every 10 s) with no task open, until it answers
    const v = net.tryStartTask(s.runId, slotNow(), serverCannot ? { serverCannot: true } : undefined)
    if (!v.ok) { if (enforce) throw new GuardTaskRefused('away_limit'); return }
    s.offline = true
    // FIX10 (E): the time limit of a task started under a grant (never renewed: there is no permit and no verified answer to renew it)
    s.deadline = mono() + Math.min(MAX_PERMIT_LIFETIME_MS, Math.max(60_000, v.taskMs ?? DEFAULT_OFFLINE_TASK_MS))
    tasks.set(s.runId, s)
    armExpiry()
    watchBack()
    // this task starts without the server's checks: say so in ITS chat (the one status line of the link is per minute and may have been shown elsewhere)
    noticeSoon(s.runId, 'warn', 'guard.away', { now: true }) // CONN1: a task that starts WITHOUT the server's checks says so at once, whatever the gap so far
  }

  // FIX6 (REVIEW4 R4-08): a throttle is measured on a MONOTONIC clock (`performance.now()`), never as a difference of wall-clock readings: a PC clock set back made `now() - lastProbeAt` negative and every look at the
  // server was skipped until the clock caught up (the app stayed "away" and refused starts at the offline limit). Tests inject `monotonic`.
  const mono = deps.monotonic ?? (() => performance.now())
  /** CONN2: while away the server is looked for after 1, 2, 4, 8 s and then every 10 s, for as long as the app runs; each phase of a look (connect, nonce) gets PROBE_STEP_MS; a start waits for a look at most START_PROBE_MS */
  const REPROBE_SCHEDULE: readonly number[] = [1, 2, 4, 8, 10]
  const PROBE_STEP_MS = 4_000
  const START_PROBE_MS = 10_000
  const FORCED_LOOK_GAP_MS = 300 // a Send / a scheduled look is not held off by the 1.5 s throttle; only a look made a moment ago (a double press) is joined or skipped
  let lastProbeAt = Number.NEGATIVE_INFINITY
  /** Is the server reachable again? A nonce request with a short deadline; a success tells the link (`back`). At most one look every 1.5 s. */
  // CONN2: ONE look at a time (a caller that comes while one is in flight joins it, never skips); `force` (the scheduled look, a task start) keeps only a 300 ms gap instead of the 1.5 s one between two looks. A failed look logs its phase and cause as
  // content-free codes (dns / refused / reset / tls / timeout / http:<status> / ...), at most one line per kind a half minute.
  let probing: Promise<boolean> | null = null
  let lastProbeLog = { code: '', at: Number.NEGATIVE_INFINITY }
  function probe(opts?: { force?: boolean }): Promise<boolean> {
    if (probing) return probing
    if (mono() - lastProbeAt < (opts?.force === true ? FORCED_LOOK_GAP_MS : 1500)) return Promise.resolve(false)
    lastProbeAt = mono()
    probing = probeOnce().finally(() => { probing = null })
    return probing
  }
  async function probeOnce(): Promise<boolean> {
    const t = net.transportFactory(net.endpoint as string)
    const within = <T,>(p: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => { const x = setTimeout(() => reject(new Error('timeout')), deps.probeMs ?? PROBE_STEP_MS); p.then((v) => { clearTimeout(x); resolve(v) }, (e) => { clearTimeout(x); reject(e) }) })
    let phase = 'connect'
    try {
      await within(t.connect())
      phase = 'nonce'
      await within(t.nonce())
      net.link.noteSuccess()
      return true
    } catch (e) {
      const cause = failureCause(e), code = `${phase}:${cause}`
      if (code !== lastProbeLog.code || mono() - lastProbeLog.at >= 30_000) { lastProbeLog = { code, at: mono() }; deps.log?.(`guard.net probe_failed phase=${phase} cause=${cause}`) }
      return false
    } finally { try { t.close() } catch { /* already closed */ } }
  }
  /** a task start while the link is away: the look in flight is joined, else one is made now; the start waits for it at most START_PROBE_MS (the look has deadlines of its own). */
  async function probeForStart(): Promise<boolean> {
    const look = probe({ force: true })
    return await Promise.race([look, new Promise<boolean>((resolve) => { const x = setTimeout(() => resolve(false), deps.startProbeMs ?? START_PROBE_MS); (x as { unref?: () => void }).unref?.(); look.finally(() => clearTimeout(x)).catch(() => undefined) })])
  }

  const reportingBy = new Map<string, Promise<void>>()
  /** one report in flight at a time PER ACCOUNT PROFILE (the "back" event and the end of a task start can ask for it together): the same ids are never sent twice. ACCT3: asked from inside a profile it reports that
   *  profile's account; asked from no profile (the link came back) it reports every profile this run has seen, each under its own account (the store is keyed by account slot, so nothing crosses). */
  function reportOffline(): Promise<void> {
    const now = profileKey()
    const ps = now ? [now] : refs.size > 0 ? [...refs.keys()] : ['']
    return Promise.all(ps.map((p) => {
      let r = reportingBy.get(p)
      if (!r) { r = within(p, () => reportOfflineNow(p)).finally(() => { reportingBy.delete(p) }); reportingBy.set(p, r) }
      return r
    })).then(() => undefined)
  }
  /** WIRE4 (SRVFIX): the server's reasons for NOT counting an offline start that are final: the id is dropped, never offered again (a retry could only be refused again). Anything else (a network failure, `ledger_unreachable`) is retried at the next chance.
   *  RULED 10 Dec 2026 by the team: offline tasks are charged by count; the allowance is a server-signed grant (REVIEW4 R4-01 / R4-02): `bad_time` and `late_cap` are NOT final any more (an id the server did not count is
   *  never forgotten: it waits and is offered again; the server no longer judges the device's date at all). `task_exists` (counted already) and `device_revoked` (its grant is charged in full by the server) are. */
  const FINAL_OFFLINE_REFUSALS: ReadonlySet<string> = new Set(['task_exists', 'device_revoked'])
  const OFFLINE_REPORT_MAX = 5 // the server takes at most five per request
  const renewedSlots = new Set<string>() // the accounts whose grant this run has brought back to the server (it keeps it alive there)
  const dueAskedAt = new Map<string, number>() // FIX10: when (monotonic) an account's grant was last brought back only because it was due
  /** FIX6 (R4-01): the install needs the server (a report with or without ids) for the signed-in account when it has ids to report, holds no grant that verifies (a new install, a lost store: the server issues the next) or has not
   *  brought it back this run. FIX10 (A): and when the grant is due (less than half of its life left, past its end, or its starts used up): the server settles it and issues a new one. */
  const grantNeeded = (slot: string): boolean => {
    if (!net.link.hasGrant(slot) || !renewedSlots.has(slot)) return true
    if (!net.link.grantDue(slot)) return false
    const last = dueAskedAt.get(slot)
    return last === undefined || mono() - last >= DUE_ASK_GAP_MS
  }
  const needsServer = (slot: string): boolean => net.link.startedOffline(slot).length > 0 || grantNeeded(slot)
  async function reportOfflineNow(profile: string): Promise<void> {
    if (net.link.state() === 'away') return
    try {
      if (!deps.account.signedIn()) return // FIX10 (C): a report is the signed-in account's own (its token, its grant, its tasks)
      setRef(await sessionRef(), profile)
      const slot = accountSlot(getRef(profile))
      if (!needsServer(slot)) return
      dueAskedAt.set(slot, mono())
      const conn = net.openTask(null, refGetterFor(profile), credGetterFor(profile), publicKeys /* FIX4 */)
      try {
        // chunks of at most five (`{ tasks: [{ task_id, started_at }], have }`: the start time this device recorded, and the grant it holds); a chunk that is not settled for good stops the loop: the next 'back' / task
        // start tries again. With nothing to report the call only brings the grant back (or asks for the first one).
        for (let round = 0; round < 4; round++) {
          const tasksNow = net.link.startedOfflineAt(slot).slice(0, OFFLINE_REPORT_MAX)
          if (tasksNow.length === 0 && round > 0) return
          if (tasksNow.length > 0) idReports++
          const have = net.link.grantId(slot)
          const r = await conn.call('report_offline', { tasks: tasksNow, ...(have ? { have } : {}) })
          if (!r.ok) {
            if (r.error === 'device_revoked') net.link.markReported(tasksNow.map((t) => t.task_id)) // this computer was revoked: nothing of it is counted, ever
            deps.log?.(`guard.reportOffline:${r.error}`)
            return
          }
          const body = (r.body ?? {}) as { counted?: unknown; refused?: unknown; grant?: unknown; settlement?: unknown }
          if (!Array.isArray(body.counted)) { deps.log?.('guard.reportOffline:bad_answer'); return }
          const sent = new Set(tasksNow.map((t) => t.task_id))
          const done = body.counted.filter((x): x is string => typeof x === 'string' && sent.has(x))
          if (Array.isArray(body.refused)) {
            for (const f of body.refused as unknown[]) {
              const id = (f as { task_id?: unknown } | null)?.task_id
              const why = (f as { reason?: unknown } | null)?.reason
              if (typeof id === 'string' && sent.has(id) && typeof why === 'string' && FINAL_OFFLINE_REFUSALS.has(why)) done.push(id)
            }
          }
          if (done.length > 0) { net.link.markReported(done); void Promise.resolve(deps.account.refresh()).catch(() => undefined) /* FIX8: the meter shows the offline tasks counted */ }
          // FIX6: the grant the server signed (and the settlement of the one it closed) are checked against the pinned keys and THIS install before anything is kept; the offline counter restarts only with a new grant
          const id = net.identity()
          const keys = publicKeys()
          if (id && body.grant !== undefined && body.grant !== null) {
            const g = checkGrant(body.grant, { keys: (at) => keysValidAt(keys, at), installId: id.installId }) // KEY1: a grant that has just arrived needs a key valid now AND at its issue time
            const s = body.settlement !== undefined && body.settlement !== null ? checkSettlement(body.settlement, { keys, installId: id.installId }) : null
            if (g.ok) { if (net.link.acceptGrant(g.grant, s && s.ok ? s.settlement : undefined, slot)) renewedSlots.add(slot) } else deps.log?.(`guard.grant_refused:${g.reason}`)
          }
          if (tasksNow.length === 0) return // only the grant was brought back
          if (done.length === 0) return // nothing settled in this chunk: do not spin
          if (done.length < tasksNow.length) return // some are left to retry (unreachable ledger, a cap): later
        }
      } finally { conn.close() }
    } catch (e) { deps.log?.('guard.reportOffline', e) }
  }

  /** 24 Dec 2026: ONE registration at a time: a task start and a background call that both find the install unregistered share it (never two registrations of one install) */
  type Registration = Awaited<ReturnType<typeof registerNow>>
  let registeringNow: { done: Promise<Registration>; waiters: Set<() => boolean> } | null = null
  /** 24 Dec 2026: a task has started in this run of the app (until then no background call reaches the server) */
  let taskStarted = false
  // GH-1 (security review, 24 Dec 2026): the shared registration belongs to nobody in particular. It stops only when EVERY caller waiting for it has been stopped (one chat's Stop never refuses another chat's start or a
  // background call). Each caller's own Stop ends its own wait at once (within a quarter second); a caller that was not stopped but got the answer of a registration everybody else gave up on starts it again.
  const registerShared = async (identity: NonNullable<ReturnType<GuardNet['identity']>>, cancelled: () => boolean): Promise<Registration> => {
    for (let round = 0; ; round++) {
      if (!registeringNow) {
        const waiters = new Set<() => boolean>()
        const everybodyStopped = (): boolean => waiters.size > 0 && [...waiters].every((w) => { try { return w() } catch { return false } })
        const done = registerNow(identity, everybodyStopped).finally(() => { if (registeringNow?.done === done) registeringNow = null })
        registeringNow = { done, waiters }
      }
      const shared = registeringNow
      shared.waiters.add(cancelled)
      let poll: ReturnType<typeof setInterval> | undefined
      const ownStop = new Promise<Registration>((resolve) => { poll = setInterval(() => { if (cancelled()) resolve({ ok: false, error: 'cancelled' }) }, 250) })
      const out = await Promise.race([shared.done, ownStop]).finally(() => { if (poll) clearInterval(poll) })
      if (!out.ok && out.error === 'cancelled' && !cancelled() && round < 2) continue // the others gave up; this caller did not
      return out
    }
  }
  /** the registration of this install: ONE path, used at the first task start and (FIX15) again when a restarted server says it does not know this computer. Nothing in it is skipped either time. */
  const registerNow = (identity: NonNullable<ReturnType<GuardNet['identity']>>, cancelled: () => boolean) =>
    registerInstall({ endpoint: net.endpoint as string, identity, transportFactory: net.transportFactory, link: net.link, sessionRef: refGetter, platform: deps.platform, appVersion: deps.appVersion.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 32) || '0', now, cancelled, answerKeys: publicKeys /* FIX7 (R4-03): a refusal of the registration is honoured only when signed */, offerChain: (c) => net.keyChain.offer(c) /* KEY1 */ })

  // FIX15 (G4 of DEPLOY1), RULED 10 Dec 2026 by the team: a guard server that restarted with its state lost answers a VERIFIED `install_unknown`; the connection asks for this. The install registers again by
  // the same path as at start (fresh nonce, proof of work, the signed answer through the pinned roots) and the connection retries its call once. Bounded: one registration at a time, at most REREGISTER_MAX in
  // REREGISTER_WINDOW_MS, with a growing pause between them; past that, false = no server (the away rules until the server answers again).
  let reRegistering: Promise<boolean> | null = null
  const reRegisterTimes: number[] = []
  function reRegister(): Promise<boolean> {
    return (reRegistering ??= (async (): Promise<boolean> => {
      if (deps.mode() === 'off' || !net.enabled) return false
      const identity = net.identity()
      if (!identity) return false
      const t0 = mono()
      while (reRegisterTimes.length > 0 && t0 - reRegisterTimes[0]! > REREGISTER_WINDOW_MS) reRegisterTimes.shift()
      if (reRegisterTimes.length >= REREGISTER_MAX) { deps.log?.('guard.reregister_throttled'); return false }
      const last = reRegisterTimes[reRegisterTimes.length - 1]
      const gap = last === undefined ? 0 : REREGISTER_PAUSE_MS * 2 ** (reRegisterTimes.length - 1)
      if (last !== undefined && t0 - last < gap) await new Promise((r) => setTimeout(r, gap - (t0 - last)))
      reRegisterTimes.push(mono())
      try { setRef(await sessionRef()) } catch { /* the registration does not depend on it */ }
      net.registration?.forget(identity.installId) // 24 Dec 2026: the server said (verified) it does not know this install: until it answers a registration, the install is `pending`
      const reg = await registerNow(identity, () => false)
      if (!reg.ok) { deps.log?.(`guard.reregister_failed:${reg.error}`); return false }
      registered = true
      net.registration?.remember(identity.installId)
      deps.log?.('guard.reregistered')
      void reportOffline()
      return true
    })().catch(() => false).finally(() => { reRegistering = null }))
  }
  // FIX15: a server restarted after a key change signs with a key this device has not seen certified yet (a decision answer carries no chain). The chain is fetched again with a light call that carries it
  // (`tables`), accepted only through the pinned roots; at most once per KEYS_REFRESH_GAP_MS. The answer that started it is then checked once more by the connection.
  let refreshingKeys: Promise<boolean> | null = null
  let keysRefreshedAt = Number.NEGATIVE_INFINITY
  function refreshKeys(): Promise<boolean> {
    return (refreshingKeys ??= (async (): Promise<boolean> => {
      if (deps.mode() === 'off' || !net.enabled || mono() - keysRefreshedAt < KEYS_REFRESH_GAP_MS) return false
      keysRefreshedAt = mono()
      const keyProfile = profileKey()
      const conn = net.openTask(null, refGetterFor(keyProfile), credGetterFor(keyProfile), publicKeys, true /* no recovery hooks: this IS the recovery */)
      try { return (await conn.call('tables', {})).ok } finally { conn.close() }
    })().catch(() => false).finally(() => { refreshingKeys = null }))
  }
  net.setRecovery?.({ reRegister, refreshKeys })

  const offLink = net.link.on((e) => {
    if (e.type === 'away') watchBack() // WIRE4: someone looks for the server while a task is open
    if (e.type === 'back') deps.log?.(`guard.net back after_s=${Math.max(0, Math.round((Number(e.awayMs) || 0) / 1000))}`) // CONN3: the first success after away: one line, the seconds the link was away (a number, nothing else)
    if (e.type === 'away' && e.messageId) for (const s of tasks.values()) if (!s.ended) noticeSoon(s.runId, 'warn', 'guard.away')
    if (e.type === 'back') {
      let told = false
      // the link's own one-line-a-minute throttle (no messageId) only keeps a line from being shown to the tasks that are already open
      if (e.messageId) for (const s of tasks.values()) if (!s.ended) { noticeSoon(s.runId, 'info', 'guard.back'); told = true }
      // FIX8 (OURS-4 of E2E1): the server was found again by the look a task START makes, with no task open to tell: the line is for the task that is starting (once; see `begin`), never lost.
      // GUARD FIX26 (item 4, real app E2E7a B4): ALSO when the link's throttle held the line back (a "back" line had been shown less than a minute before, to an earlier task): the starting task is a new chat message that has
      // said nothing yet, the person's last status line may be "away" (a task that started while away), and a one-line-a-minute throttle must not leave them thinking the checks are still down. The route's per-run filter
      // still never shows the same line twice in a row in one task.
      if (!told && beginning > 0) pendingBack = true // (CONN1: the route shows that line only when an away line was shown during the gap: guard/away-wiring.ts)
      // WIRE2: while a task is starting, the late report waits until its permit is answered (the new task is judged on its own, then the offline ones are counted late): the order no longer depends on timing
      if (registered && beginning === 0) void reportOffline() // (an install that is not registered yet reports right after it registers)
    }
  })

  /** REVIEW: the starts that have entered their home profile's scope already (a scope that does not take is entered once, never again) */
  const pinnedStarts = new WeakSet<BeginInput>()
  const hooksCore: GuardTaskHooks = {
    async begin(i) {
      if (deps.account.inProfile && (typeof i.homeProfileId !== 'string' || i.homeProfileId === '')) {
        // REVIEW (ruled 17 Dec 2026 by the team): one account per profile, and this start names none: refused at once, plainly (it re-entered itself without end inside another task's context). Shadow and off stop nothing.
        if (deps.mode() === 'enforce' && net.enabled) throw new GuardTaskRefused('no_profile')
        return
      }
      // ACCT3: the whole start (sign-in check, device link, permit) runs as the task's HOME profile: its account, its token, its slot, never another profile's
      if (deps.account.inProfile && profileKey() !== i.homeProfileId && !pinnedStarts.has(i)) { pinnedStarts.add(i); return deps.account.inProfile(i.homeProfileId, () => hooksCore.begin(i)) }
      const mode = deps.mode()
      if (mode === 'off' || !net.enabled) return
      taskStarted = true // 24 Dec 2026: from here the background calls (the signed tables) may go to the server
      if (tasks.has(i.runId)) return // REVIEW: this run's task is open already: its start stands; a second start would replace its state and leave its connection open
      const enforce = mode === 'enforce'
      const refuse = (r: GuardRefusalReason): void => { if (enforce) throw new GuardTaskRefused(r) }
      if (!deps.account.signedIn()) return refuse('signin_required')
      const identity = net.identity()
      if (!identity) return refuse('unavailable')
      if (enforce && net.keyChain.pinned() === 0) return refuse('bad_permit') // KEY1: no pinned root = nothing a permit could ever be verified against: fail closed (the certified keys arrive with the server's first answer)
      const s: TaskState = { runId: i.runId, profile: i.homeProfileId, conn: null, offline: false, ceiling: false, ended: false, ...(i.chatId ? { chatId: i.chatId } : {}) }
      try { setRef(await sessionRef(), i.homeProfileId) } catch { return refuse('signin_required') }
      // the link is away: ONE quick look whether the server is back (nothing else would notice while no task holds a connection); not back = one of the few offline starts
      if (net.link.state() === 'away' && !(await probeForStart())) return startOffline(s, enforce)

      // WIRE4 (part 3): the computer is linked to the account that is signed in now (once per account); a computer the plan has no room for, or one that was removed, does not start a task. Any other
      // failure (the backend not answering) is not a verdict: the server's own task start refuses an unlinked computer (`device_revoked`) and answers for itself.
      if (deps.deviceLink && net.link.state() !== 'away') {
        const linked = await deps.deviceLink.ensure()
        if (!linked.ok) {
          if (linked.reason === 'device_limit') return refuse('device_limit')
          if (linked.reason === 'device_revoked' || linked.reason === 'key_mismatch') return refuse('device_revoked')
          if (linked.reason === 'sign_in_required') return refuse('signin_required')
        }
      }

      if (!registered) {
        // 24 Dec 2026 (the team, before the public Beta 15): the install registers ONCE with this server (net/registered-mark.ts), not at the first task of every run of the app: everybody behind one network
        // address shares the server's registration budget, and ordinary restarts used it up (a new computer in a school or an office then could not start a task). Again only after a verified install_unknown (reRegister).
        const mark = net.registration?.state(identity.installId) ?? 'unknown'
        if (mark === 'registered') { registered = true; void reportOffline() }
        else {
          const cancelled = () => cancels.isCancelled(i.runId) /* FIX2 (R2) */
          let reg = await registerShared(identity, cancelled)
          // the server slowed the registration down (the network's budget): ONE quiet second try after a short pause, before anything is said
          if (!reg.ok && reg.error === 'slow_down' && !cancelled()) {
            let left = Math.max(0, deps.registerRetryMs ?? REGISTER_RETRY_MS) // counted in its own steps (a test's monotonic clock may stand still); Stop ends the wait within a quarter second
            while (left > 0 && !cancelled()) { const step = Math.min(250, left); await new Promise((r) => setTimeout(r, step)); left -= step }
            if (!cancelled()) reg = await registerShared(identity, cancelled)
          }
          if (reg.ok) { registered = true; net.registration?.remember(identity.installId); void reportOffline() }
          else if (reg.error === 'network') return startOffline(s, enforce)
          // REVIEW: a signed `slow_down` is no verdict on an install the server may know already (one from before the mark: the permit answers for itself, `install_unknown` never becomes a task). An install whose key
          // was MADE here and has never registered (`pending`) is certainly unknown to the server: it is told the truth, the server is busy on this network (not "can't be reached"), and the next start tries again.
          else if (reg.error === 'slow_down') { if (mark === 'pending') return refuse('network_busy') }
          else return refuse(reg.error === 'device_revoked' ? 'device_revoked' : 'unavailable')
        }
      }

      // FIX8 (OURS-4 of E2E1), RULED 10 Dec 2026 by the team: the tasks that ran while the server was away are reported (and counted) BEFORE a permit is asked, so the accounts have their numbers when they judge the
      // new task (and the meter shows them counted). One report: the one in flight, if any, is awaited; a report that fails is not a verdict (the permit below answers for itself). Nothing here runs when there is
      // nothing to report (the grant-only report still follows in the background, as before), and nothing polls while no task starts.
      if (net.link.startedOffline(accountSlot(getRef(i.homeProfileId))).length > 0 && net.link.state() !== 'away') await reportOffline()
      // ORPHAN1: the first start of this run of the app ends what an earlier run left open at the server BEFORE a permit is asked (nothing waits when there is nothing to end)
      // CONN2: ... but NEVER in front of the person's start: the left-over clean-up runs beside it (below, once the permit has been asked), bounded by its own budget
      const conn = net.openTask(i.runId, refGetterFor(i.homeProfileId), taskCredential(i.homeProfileId), publicKeys /* FIX4 (R3-02): every decision answer of this task is checked against the pinned keys */, undefined, journal ? { onSeq: (n) => noteSeq(i.runId, n) } : undefined)
      const permitBody = {
        intent_kind: 'unknown', principal: i.principal === 'mcp' || i.principal === 'schedule' ? i.principal : 'agent', posture: POSTURE[i.posture] ?? 'standard',
        profile_id: idOf(i.homeProfileId, 'p_'), home_profile_id: idOf(i.homeProfileId, 'p_'),
        ...(i.chatId ? { chat_id: idOf(i.chatId, 'c_') } : {}),
        follow_up: false, sites: [], apps_count: 0, rule_rows: [], lease_sites: [], rules_version: GUARD_RULES_VERSION,
        ...((): { stats_off?: true } => { try { return deps.statsOff?.() === true ? { stats_off: true } : {} } catch { return { stats_off: true } } })(), // TELEM6: said at the task's start; a failing read means "off"
        ...((): { cont?: ContVoucherWire } => { const v = takeVoucher(i.homeProfileId, i.chatId); return v ? { cont: v } : {} })(), // EFF-U1: the Continue of a ceiling pause, once
      }
      const endedBefore = orphansEnded // TELEM9 (E)
      const toldBefore = endsTold // REVIEW
      if (journal && !launchPassDone) { launchPassDone = true; void settleOrphans() } // CONN2: the clean-up of what an earlier run left open runs BESIDE the permit (bounded, joined by the `too_many_running` retry below), never in front of the person's start
      let res = await conn.call('permit', permitBody)
      // START3: no second permit here. The first connection already tried up to three fresh attempts inside the one 10 s deadline (guard/net/connection.ts ensureOpen), so a retry on top would only double the wait
      // of a person whose server is really away; a refusal at once is answered at once (connection.ts, `startRefused`).
      // ORPHAN1: refused because the account's running tasks are all used: the ones THIS install left open (and no longer runs) are ended first, then the start is asked ONCE more. Tasks of another computer are never touched
      // (only this install's own note is read, and the server answers only for the install and account that started a task).
      // TELEM9 (E): the pass that ran BESIDE the permit may have ended the old task and finished before this answer was handled (then settleOrphans() finds nothing and says 0): what it ended counts too. Asked once, the server decides.
      // REVIEW: so do the ends of this install's OTHER tasks that landed after the server judged the permit (Stop's end told in the background: an edited plan card starts its next task at once); the ends still on their way are
      // waited for within the pass's own budget
      if (!res.ok && res.error === 'too_many_running') {
        const ended = await settleOrphans()
        if (backgroundEnds.size > 0) await Promise.race([Promise.allSettled([...backgroundEnds]), new Promise<void>((resolve) => { const t = setTimeout(resolve, deps.orphanBudgetMs ?? 8_000); (t as { unref?: () => void }).unref?.() })])
        if (ended > 0 || orphansEnded > endedBefore || endsTold > toldBefore) res = await conn.call('permit', permitBody)
      }
      if (res.ok) lastUnreachableAt = Number.NEGATIVE_INFINITY // UX2: the server answered: not known down any more
      if (!res.ok) {
        // REVIEW: a permit that reached the server with no answer the device can take (none in time, or one that does not verify) may have been TAKEN there: the accounts would count it as running for the permit's whole
        // lifetime (20 minutes), and every start of a Free plan meanwhile is refused "too many running". The same connection keeps sending the permit until the server answers it (net/connection.ts); the end goes right
        // behind it (`stopped`, no step: the server gives a task with no decision back), in the background, bounded by the end's own deadline, waited for by a close (`flush`). A typed, signed refusal took nothing: closed at once.
        if ((res.error === 'deadline' || res.error === 'bad_signature') && conn.reachedWire()) inBackground(conn.call('end_task', { reason: 'stopped', steps_taken: 0 }).finally(() => conn.close()))
        else conn.close()
        if (res.error === 'none_left' || res.error === 'too_many_running' || res.error === 'device_revoked') return refuse(res.error)
        if (res.error === 'second_step_required') { try { deps.onSecondStep?.(i.homeProfileId) } catch (e) { deps.log?.('guard.secondStep', e) } return refuse('second_step_required') } // INS8 (I-M2)
        if (res.error === 'sign_in_required') return refuse('signin_required') // the server could not verify the account's token (absent, expired, forged, wrong audience): no permit
        if (net.link.state() === 'away') return startOffline(s, enforce) // the server could not be reached: the few offline starts
        // REVIEW (19 Dec 2026, guard area): the server answered, VERIFIED (an unsigned word is `bad_signature`), that its accounts cannot be asked now (`ledger_unreachable`): it cannot count the task, exactly as when it
        // cannot be reached at all. The task takes one of the grant's offline starts (counted on this device, reported and charged later, the strict away rules decide its steps); no grant or none left = refused as
        // before. Every other word stays final (the person's limits, a revoked device, a sign-in problem, `internal`, which also covers a server whose signing key was revoked).
        if (res.error === 'ledger_unreachable') {
          try { return startOffline(s, enforce, true) } catch (e) { if (e instanceof GuardTaskRefused && e.reason === 'away_limit') return refuse('unavailable'); throw e }
        }
        lastUnreachableAt = mono() // UX2: no answer and the link has not said away yet: the next start does not wait the whole deadline again
        return refuse('unavailable')
      }
      const check = checkPermit(res.body, { keys: publicKeys(), now: now() + (net.link.clockOffset?.() ?? 0) /* O2: the signed window read in the server's time */, taskId: i.runId, installId: identity.installId })
      if (check.ok) net.keyChain.observeServerTime(check.permit.issued_at) // KEY1: the verified permit's signed time is a floor under the key windows' clock
      if (!check.ok) {
        deps.log?.(`guard.permit_refused:${check.reason}`)
        // the server took the task: close its session at once (best effort) so it is not left "running" until the permit expires
        try { await conn.call('end_task', { reason: 'failed', steps_taken: 0 }) } catch { /* best effort */ }
        conn.close()
        return refuse('bad_permit')
      }
      // RULED 10 Dec 2026 by the team: offline tasks are charged by count; the allowance is a server-signed grant (REVIEW4 R4-01 / R4-02): a permit no longer resets the offline counter (it used to: 5 free offline tasks
      // per paid one); only a new grant, signed by the server, restarts the count (see the report above). A permit is the moment the install asks for / brings back its grant (`reportOffline` after `begin`).
      s.conn = conn
      s.conn.setReport?.((res.body as { credits_rep?: unknown } | null)?.credits_rep === true) // CREDIT12: only a Worker that said it reads the end report is sent one
      s.conn.setApMarker?.((res.body as { credits_ap?: unknown } | null)?.credits_ap === true) // CREDIT10: only a Worker that said it reads the approval marker is sent one
      s.conn.setStepIds?.((res.body as { credits_on?: unknown } | null)?.credits_on === true) // CREDIT3: only a Worker that said it reads the step identity is sent one
      s.conn.setPageLinkKey?.((res.body as { plk_on?: unknown } | null)?.plk_on === true) // EFF-U5: only a Worker that said (in its signed answer) it takes the page-link fact is sent one; an older Worker says nothing = none
      s.permit = check.permit
      noteTelemetryGrant(i.runId, check.permit.telemetry) // TELEM2 (U2): the level and token the signed permit carried (none = nothing is sent)
      s.permitSig = String((res.body as { sig?: unknown } | null)?.sig ?? '')
      s.lifetimeMs = Math.max(0, Math.min(MAX_PERMIT_LIFETIME_MS, check.permit.expires_at - check.permit.issued_at)) // FIX7 (R4-04): a duration of the signed permit, never a difference with the device's own clock
      renew(s)
      tasks.set(i.runId, s)
      if (journal) { s.openedAt = now(); try { journal.put({ id: i.runId, p: s.profile ?? '', s: conn.lastSeq(), at: s.openedAt }) } catch { /* a note to self */ } } // ORPHAN1
      armExpiry()
      if (pendingBack) { pendingBack = false; noticeSoon(i.runId, 'info', 'guard.back', { first: true }) } // FIX8: the line the start's own look at the server could not show to anyone
      watchStart(i.runId, s) // FIX2 (R2)
      void Promise.resolve(deps.account.refresh()).catch(() => undefined) // the allowance changed (one task taken): the panel's count follows
      // FIX10 (the team's check with WIRE-3d), RULED 10 Dec 2026: an install that is online holds its offline grant BEFORE the first outage. The grant used to be asked for once, in the background, when the install registered; a
      // report that failed then (a refusal, a slow answer) left the install without one until the next restart. Every permit that is answered is a moment to ask again (a report in flight is joined, never doubled).
      if (net.link.state() !== 'away' && grantNeeded(slotNow())) void reportOffline()
    },

    async end(runId, i) {
      const s = tasks.get(runId)
      if (!s || s.ended) return
      s.ended = true
      let told = false // ORPHAN1: the server has this task ended (its note is gone)
      try {
        if (s.conn && s.permit && net.link.state() !== 'away') {
          const r = await s.conn.call('end_task', { reason: s.ceiling ? 'ceiling' : END_REASON[i.state], steps_taken: Math.max(0, Math.min(10_000, Math.floor(i.stepsTaken ?? 0))), ...(s.conn.repMarker?.() && i.rep?.length ? { rep: i.rep.slice(0, 16) } : {}) })
          if (r.ok || r.error === 'task_ended') endsTold++ // REVIEW
          if (journal && (r.ok || r.error === 'task_ended')) { told = true; try { journal.remove(runId) } catch { /* a note to self */ } } // ORPHAN1: the server has it ended; any other answer leaves the note for the next launch
          const id = net.identity()
          if (r.ok && id) {
            const c = checkReceipt(r.body, { keys: publicKeys(), taskId: runId, installId: id.installId })
            if (c.ok) { const cr = parseEndCredits(r.body); receipts.set(runId, { decisions: c.receipt.decisions, ...(cr ? { credits: cr } : {}) }); if (s.ceiling) keepVoucher(s.profile, s.chatId, r.body) /* EFF-U1 */ }
            else deps.log?.(`guard.receipt_refused:${c.reason}`)
          }
        } else endLost(runId, s, i) // FIX19: a task whose server session was lost
      } catch (e) {
        deps.log?.('guard.end', e)
      } finally {
        if (journal && !told && s.openedAt !== undefined && s.conn) { const last = confirmedSeq.get(runId); if (last !== undefined) { try { journal.put({ id: runId, p: s.profile ?? '', s: last, at: s.openedAt }) } catch { /* a note to self */ } } } // ORPHAN1: an end that was not told keeps the latest number
        if (journal && !told && s.openedAt !== undefined && s.conn) armEndRetry(runId, 0) // TELEM9 (C)
        confirmedSeq.delete(runId)
        noteTaskEnd(runId, s.conn, s.ceiling) // TELEM0: the connection's own counters are read (never changed) before it closes
        try { s.conn?.close() } catch { /* already closed */ }
        tasks.delete(runId)
        // ACCT3: the end of a task belongs to its own profile's account (the allowance it refreshes, the grant it brings back)
        if (s.conn) void Promise.resolve(within(s.profile, () => deps.account.refresh())).catch(() => undefined)
        // FIX10: and the settlement of an online task is the second moment (the first permit's report may have been lost): the grant, or its replacement when it is due, is asked for again
        if (s.conn && net.link.state() !== 'away') within(s.profile, () => { if (deps.account.signedIn() && grantNeeded(slotNow())) void reportOffline() })
      }
    },

    receiptOf(runId) {
      const r = receipts.get(runId)
      receipts.delete(runId)
      return r
    },
  }
  /** FIX2 (R2): a task the server counted whose run never got registered (the start failed after the permit) is released: its server session and ledger entry do not wait for the 21-minute alarm. */
  function watchStart(runId: string, s: TaskState): void {
    if (!deps.runExists) return
    const t = setTimeout(() => {
      try { if (!s.ended && tasks.get(runId) === s && !deps.runExists?.(runId)) { deps.log?.('guard.start_released'); void hooksCore.end(runId, { state: 'error', stepsTaken: 0 }).catch(() => undefined) } } catch { /* the run lookup failed: leave it to the alarm */ }
    }, deps.startGraceMs ?? 20_000)
    ;(t as { unref?: () => void }).unref?.()
  }
  const hooks: GuardTaskHooks = {
    ...hooksCore,
    async begin(i) {
      beginning++
      const reportsBefore = idReports
      // FIX2 (R2): the wait for the server ends AT ONCE on Stop (shadow too); an abandoned start that later got a permit releases it (end_task 'stopped', connection closed), so nothing is left half open
      const inner = hooksCore.begin(i)
      // UX2: when the last start already found the server unreachable, this one waits only fastFailMs for its permit instead of the link's whole call deadline (10 s) again, then refuses like an unreachable server
      // does ("task did not start", the same card). A permit that arrives after that is released at once (the same route as an abandoned start), and any answer clears the "known down". The deadline of a
      // server believed healthy is never shortened; no task starts without its permit.
      // START2: a start the PERSON makes (a task they typed, or Try again) is always a full, real attempt; the short wait is only for automatic starts (a schedule, an outside app)
      const automatic = i.principal === 'schedule' || i.principal === 'mcp'
      const knownDown = automatic && mono() - lastUnreachableAt < (deps.knownDownMs ?? 60_000)
      let gaveUp = false
      const raced: Promise<void> = knownDown
        ? new Promise<void>((resolve, reject) => {
            const x = setTimeout(() => { gaveUp = true; reject(new GaveUpWaiting()) }, deps.fastFailMs ?? 2_500)
            inner.then((v) => { clearTimeout(x); resolve(v) }, (err) => { clearTimeout(x); reject(err) })
          })
        : inner
      try { return await cancels.race(i.runId, raced) } catch (e) {
        if (e instanceof GaveUpWaiting && gaveUp) {
          lastUnreachableAt = mono()
          inBackground(inner.then(() => { lastUnreachableAt = Number.NEGATIVE_INFINITY; return hooksCore.end(i.runId, { state: 'stopped', stepsTaken: 0 }) }, () => undefined)) // REVIEW: counted, so a close waits for it (`flush`)
          if (deps.mode() === 'enforce') throw new GuardTaskRefused('unavailable')
          return
        }
        if (!(e instanceof StartCancelled)) throw e
        // REVIEW: the release of an abandoned start is counted with the ends that run in the background: the quit (Stop everything, then the close waits on `flush`) used to end the process before the late permit was
        // released, and the next launch found the task "running" at the accounts with no note of it (the journal is written only once a permit is verified)
        inBackground(inner.then(() => hooksCore.end(i.runId, { state: 'stopped', stepsTaken: 0 }), () => undefined).finally(() => cancels.forget(i.runId)))
        if (deps.mode() === 'enforce') throw new GuardTaskRefused('unavailable')
      } finally { beginning--; if (beginning === 0) pendingBack = false; if (beginning === 0 && registered && idReports === reportsBefore) void reportOffline() }
    },
    async end(runId, i) {
      // FIX2 (R2): after Stop nothing waits for the server: the end is reported in the background (no receipt line for a stopped task), `finalize` goes on at once
      if (cancels.isCancelled(runId)) { inBackground(hooksCore.end(runId, i).catch(() => undefined).finally(() => { receipts.delete(runId); cancels.forget(runId) })); return } // ORPHAN1: counted, so a close can wait for it (`flush`)
      return hooksCore.end(runId, i)
    },
    cancel(runId) { cancels.cancel(runId) },
  }

  /** WIRE3: typed counters of the routing (numbers only): decisions that could not be tied to an open task. `noContext` = the call named no task and ran in no task's context; `notOpen` = the task it named / ran in has no open permitted session (ended, never opened, started offline). */
  const routing = { noContext: 0, notOpen: 0 }
  /**
   * Which open task a decision belongs to, ONLY when that is certain: the task the call names (`taskId` on its input), else the task whose context the call runs in (task-context.ts: the run's own, set at every entry of the run:
   * its loop, every tool call of every worker, the step decision of a page event, the quarantine gate). NEVER a guess ("the only open one", "the newest"): with parallel tasks that would count a decision on, and check it
   * against the permit of, the wrong task. Not certain = undefined: the caller's wrapper fails closed (ask / refuse / keep, never allow) and a counter records why.
   */
  /**
   * FIX7 (R4-04): every open task whose permit ran out (lifetime + grace on the monotonic clock) with no verified answer since is stopped, with the existing expired sentence and the typed reason `guard_expired`
   * (the same path as the server's own `expired` refusal, once). Looked at every few seconds while a task holds a permit, and by every decision.
   */
  let expiryTimer: ReturnType<typeof setInterval> | null = null
  function expireDue(): void {
    if (tasks.size === 0) { disarmExpiry(); return }
    if (deps.mode() !== 'enforce') return
    const t = mono()
    for (const [id, s] of [...tasks]) {
      if (s.deadline !== undefined && !s.ended && s.stopped === undefined && t >= s.deadline) stopFor(id, 'expired')
    }
  }
  /** the permit's lifetime starts again from now: the deadline and the time of the last renewal (the keep-alive's clock) */
  function renew(s: TaskState): void {
    if (s.lifetimeMs === undefined) return
    const t = mono()
    s.deadline = t + s.lifetimeMs + PERMIT_GRACE_MS
    s.renewedAt = t
  }
  /**
   * FIX8: a task whose run waits for the PERSON (a question card is open: guard/person-wait.ts, nothing else) is kept alive with a light signed keep-alive, one per third of the permit's lifetime. It is not a decision:
   * the server counts it nowhere (not the decision ceiling, not the plan). A verified answer renews the deadline here and the expiry there. A verified refusal that stops a task (`expired` when the server's own cap
   * of the task ran out, `task_ended`, `device_revoked`, `sign_in_required`, an answer that does not verify) goes through the same stop table as every other (the run stops, its open question is closed with it, the person
   * reads the existing expired sentence). The server out of reach: nothing is sent (the away rules and the monotonic deadline of `expireDue` apply: the wait ends at expiry + grace with the same sentence). A run that is
   * not waiting gets none.
   */
  function keepAliveDue(): void {
    const t = mono()
    for (const [id, s] of [...tasks]) {
      if (!s.conn || !s.permit || s.lifetimeMs === undefined || s.renewedAt === undefined || s.keeping || s.ended || s.stopped !== undefined) continue
      if (!isPersonWaiting(id) || net.link.state() === 'away') continue
      if (t - s.renewedAt < s.lifetimeMs / KEEP_ALIVE_FRACTION) continue
      void keepAlive(id, s)
    }
  }
  async function keepAlive(id: string, s: TaskState): Promise<void> {
    s.keeping = true
    try {
      const r = await s.conn!.call('keep_alive', {})
      if (r.ok) { if (!s.ended && s.stopped === undefined) { s.signedOutRefusals = 0; renew(s) } return }
      if (deps.mode() === 'enforce' && STOP_FOR[r.error] !== undefined) stopFor(id, r.error as RemoteFailure)
    } catch (e) {
      deps.log?.('guard.keepAlive', e)
    } finally {
      s.keeping = false
    }
  }
  function tick(): void { expireDue(); keepAliveDue() }
  function armExpiry(): void {
    if (expiryTimer) return
    expiryTimer = setInterval(tick, deps.expiryCheckMs ?? 5000)
    ;(expiryTimer as { unref?: () => void }).unref?.() // never keeps the app alive
  }
  function disarmExpiry(): void { if (expiryTimer) { clearInterval(expiryTimer); expiryTimer = null } }

  /** one typed failure of a task: the stop table (WIRE5 / FIX4 / FIX7). Nothing else decides to stop a running task from here. */
  function stopFor(id: string, reason: RemoteFailure): void {
    const s = tasks.get(id)
    if (!s || s.ceiling || s.stopped !== undefined || s.ended) return
    if (reason === 'ceiling') {
      s.ceiling = true
      // CREDIT1: the same stop, the same word from the server; when the server noted it was the credits running out, the run ends with its own typed reason and sentence (an older server never says it)
      const out = s.conn?.creditsOut?.() === true
      // STOP1 (RULED 14 Dec 2026): the notice carries two COUNTS (never content): the decisions the task's own steps asked and the ones a held page request asked, so a real run says which of them used the 150
      const st = s.conn?.stats?.()
      noticeSoon(id, 'warn', out ? 'guard.credits_out' : 'guard.ceiling', undefined, st && !out ? { own: st.own_calls, held: st.held_calls } : undefined)
      try { deps.stopRun(id, out ? 'guard_credits_out' : 'guard_ceiling') } catch (e) { deps.log?.('guard.ceilingStop', e) }
      return
    }
    const stop = STOP_FOR[reason]
    if (!stop) return
    if (reason === 'sign_in_required') { s.signedOutRefusals = (s.signedOutRefusals ?? 0) + 1; if (s.signedOutRefusals < stop.after) return }
    if (reason === 'bad_signature') { s.badAnswers = (s.badAnswers ?? 0) + 1; deps.log?.('guard.bad_answer'); if (s.badAnswers < stop.after) return } // FIX4 (R3-02): counted per task, typed word only in the log
    s.stopped = stop.code
    noticeSoon(id, 'warn', stop.tpl)
    try { deps.stopRun(id, stop.code) } catch (e) { deps.log?.('guard.refusalStop', e) }
    if (reason === 'second_step_required') { try { deps.onSecondStep?.(s.profile) } catch (e) { deps.log?.('guard.secondStep', e) } } // INS8 (I-M2): then the sign-in step
  }

  /**
   * FIX15: a VERIFIED `task_unknown` for a task that holds a permit = the server lost this task's session (a restart whose durable state was lost). Its permit cannot be asked for again (the accounts hold the
   * task id), so the task goes on under the AWAY rules: its connection is set aside (`connectionFor` = null, the decisions answer `no_task`, which the away route decides and announces with its away line),
   * and the permit's own deadline (lifetime + grace, monotonic) still ends it with the expired sentence. Never an allow the server did not give, never a task left waiting.
   */
  function loseSession(id: string): void {
    const s = tasks.get(id)
    if (!s || s.ended || s.stopped !== undefined || !s.conn || !s.permit) return
    deps.log?.('guard.session_lost')
    try { s.conn.close() } catch { /* already closed */ }
    s.conn = null // the away line is the away route's own, shown when this task first decides by the away rules (guard/away-wiring.ts)
    s.lost = true // FIX19: the end of this task still tells the accounts (endLost)
  }

  /**
   * FIX19, RULED 10 Dec 2026 by the team: a task that lost its server session sends ONE end_task for itself when it ends, so the accounts do not keep it "running" for the 120-minute sweep (the next start used to be
   * refused with "Three tasks are already running"). The server settles it as `session_lost` for this computer and this account only (services/acira-guard `endLost`). Best effort and never in the person's way:
   * it runs in the background on a fresh connection of its own (the task's old one was closed when the session was lost; no recovery hooks: a refusal here is not a second loss), is not awaited, is never repeated, and is
   * skipped while the server is away (nothing to send it to; the sweep is the net under that).
   */
  function endLost(runId: string, s: TaskState, i: EndInput): void {
    if (!s.lost || !s.permit || net.link.state() === 'away') return
    let conn: GuardConnection
    try { conn = net.openTask(runId, refGetterFor(s.profile ?? ''), taskCredential(s.profile ?? ''), publicKeys, true) } catch (e) { deps.log?.('guard.lost_end', e); return }
    inBackground((async () => {
      try {
        const r = await conn.call('end_task', { reason: s.ceiling ? 'ceiling' : END_REASON[i.state], steps_taken: Math.max(0, Math.min(10_000, Math.floor(i.stepsTaken ?? 0))) })
        if (r.ok || r.error === 'task_ended') endsTold++ // REVIEW
        if (journal && (r.ok || r.error === 'task_ended')) { try { journal.remove(runId) } catch { /* a note to self */ } } // ORPHAN1
      } catch (e) { deps.log?.('guard.lost_end', e) } finally { try { conn.close() } catch { /* already closed */ } }
    })())
  }

  /**
   * ORPHAN1 (RULED 14 Dec 2026 by the team): ends, for real, the tasks THIS install started at the server and no longer runs: a window closed right after Stop, a crash, a power cut, an end the server could not be told
   * (the journal of open tasks, net/open-tasks.ts, holds the id, the profile and the last call number each used). The end is the ordinary `end_task` on a connection of its own numbered on from the note's last
   * number (the server answers calls in order, so a note a few calls behind is walked up: each `seq_stale` / `seq_conflict` moves on to the next number, a bounded few), signed by this install and carrying the owning
   * account's token: the server refuses every other install and account, so no task of another computer can be touched. What it costs is the server's own rule for an end in time: a task that took steps is counted with
   * the real number (the run's own record; unknown = one, counted), one that did none is given back. Never a task that is running here; never more than a few per pass, never longer than the budget; one pass at a time
   * (a start joins the one in flight). Returns how many the server ended.
   */
  const ORPHAN_PROBES = 24
  const ORPHAN_MAX_PER_PASS = 8
  let orphanPass: Promise<number> | null = null
  let orphansEnded = 0 // TELEM9 (E): how many left-over tasks this process really ended (a start reads it before and after its permit)
  function settleOrphans(): Promise<number> {
    if (!journal) return Promise.resolve(0)
    if (!orphanPass) orphanPass = runOrphans().catch((e) => { deps.log?.('guard.orphans', e); return 0 }).finally(() => { orphanPass = null })
    return orphanPass
  }
  async function runOrphans(): Promise<number> {
    const list = (journal?.list() ?? []).filter((e) => !tasks.has(e.id)).slice(0, ORPHAN_MAX_PER_PASS)
    if (list.length === 0) return 0
    const deadline = mono() + (deps.orphanBudgetMs ?? 8_000)
    let ended = 0
    for (const e of list) {
      if (mono() >= deadline) break
      if (await endOrphan(e, deadline)) ended++
    }
    return ended
  }
  /**
   * TELEM9 (C): an end the server could not be told (the network was down, a call number out of step) left a note and waited for the NEXT LAUNCH or a refused start; live data: tasks that did nothing, stopped at a card,
   * were freed by the server's own expiry 21 minutes later. The note is now tried again a few times while the app stays open (the same ordinary end, the same numbering walk; nothing new is asked of the server).
   */
  const endRetries = new Set<ReturnType<typeof setTimeout>>()
  function armEndRetry(runId: string, attempt: number): void {
    const waits = deps.endRetryMs ?? [4_000, 30_000, 120_000]
    if (attempt >= waits.length) return
    const t = setTimeout(() => {
      endRetries.delete(t)
      try {
        if (!journal?.list().some((e) => e.id === runId) || tasks.has(runId)) return // told meanwhile (the launch pass, a refused start), or running again
        void settleOrphans().finally(() => { try { if (journal?.list().some((e) => e.id === runId)) armEndRetry(runId, attempt + 1) } catch { /* a note to self */ } })
      } catch { /* a note to self */ }
    }, waits[attempt]!)
    ;(t as { unref?: () => void }).unref?.()
    endRetries.add(t)
  }
  let launchPass: ReturnType<typeof setTimeout> | null = null
  if (journal) { // ORPHAN1: "on launch": the account's count of running tasks is right again without waiting for the person's next task
    launchPass = setTimeout(() => { launchPass = null; try { if (journal.list().some((e) => !tasks.has(e.id))) void settleOrphans() } catch { /* a note to self */ } }, deps.launchPassMs ?? 15_000)
    ;(launchPass as { unref?: () => void }).unref?.()
  }
  function endOrphan(e: { id: string; p: string; s: number }, deadline: number): Promise<boolean> {
    return within(e.p || undefined, async () => {
      if (!deps.account.signedIn()) return false // nothing can be said for an account that is not signed in here: the note stays
      try { setRef(await sessionRef(), e.p) } catch { return false }
      const steps = deps.stepsOf?.(e.id)
      const body = { reason: 'stopped' as const, steps_taken: Math.max(0, Math.min(10_000, Math.floor(steps ?? 1))) } // unknown = one: counted, never given back on a doubt
      const conn = net.openTask(e.id, refGetterFor(e.p), taskCredential(e.p), publicKeys, true, { startSeq: e.s })
      try {
        for (let k = 0; k < ORPHAN_PROBES; k++) {
          if (mono() >= deadline) return false
          const r = await conn.call('end_task', body)
          if (r.ok || r.error === 'task_ended') { journal?.remove(e.id); deps.log?.('guard.orphan_ended'); orphansEnded++; return true }
          if (r.error === 'seq_stale' || r.error === 'seq_conflict') continue // the note is a few calls behind: the next number
          return false // anything else (no network, signed out, ...): the note stays for the next time
        }
        journal?.remove(e.id) // the server's numbers are beyond what the note can reach: the server's own expiry is the net
        return false
      } finally { try { conn.close() } catch { /* already closed */ } }
    })
  }

  const pick = (runId: string | undefined): TaskState | undefined => {
    const id = runId || currentTask()
    if (!id) { routing.noContext++; return undefined }
    const s = tasks.get(id)
    if (s && !s.ended && s.permit && s.conn) return s
    routing.notOpen++
    return undefined
  }

  return {
    ...hooks,
    /** The connection of a task that holds a permit (the decisions go through it); null for a task without one. */
    connectionFor(runId: string | undefined): GuardConnection | null {
      const s = pick(runId)
      return s ? s.conn : null
    },
    /** WIRE2: the verified permit of a task (the limit numbers ride in it). Same task choice as `connectionFor`. */
    permitOf(runId: string | undefined): PermitView | null {
      expireDue() // FIX7 (R4-04): a decision looks at every permit's deadline first
      const s = pick(runId)
      if (!s || !s.permit) return null
      const p = s.permit
      return { permitId: p.permit_id, issuedAt: p.issued_at, expiresAt: p.expires_at, limits: p.limits ?? {}, signature: s.permitSig ?? '' }
    },
    /** WIRE2: one call that belongs to no task (the signed tables): a one-shot connection with the account's credential. */
    async appCall(call: GuardCall, body: unknown): Promise<GuardResult> {
      // WIRE1: a call outside a task is the signed-in account's own (the panel's site rules, the signed tables, the decision report). Nobody signed in = the server could only refuse it: the session reference of nobody
      // is empty (a malformed envelope: the generic `refused`), and an install the server never saw is told `refused` too (SRV2 R6-08: `install_unknown` only goes to a signed-in sender). The device then read
      // that `refused` as "the server refused my record as malformed" (guard/refusal-log.ts) and a decision report waiting to be sent was dropped as final. Nothing is sent; the answer is the typed one the server gives.
      if (!deps.account.signedIn()) return { ok: false, error: 'sign_in_required', seq: 0 }
      // 24 Dec 2026 (the team, before the public Beta 15: "AI and an account only if you want them"): the signed tables are not fetched on their own (the agent's runtime asks for them when it is built, before
      // anybody used the agent): until the first task START of this run nothing of them leaves this computer, no install key is made and nothing registers. The strict built-in tables stand until then (nothing reads
      // them outside a task) and every task start fetches the server's tables (guard/wiring.ts). A call the person makes (a site's rules on the rules page) is not held.
      if (call === 'tables' && !taskStarted) return { ok: false, error: 'closed', seq: 0 }
      // 24 Dec 2026: an install that has NEVER registered (its key was made here): a background call (the signed tables, a site's rules) waits for THE registration (shared with a task start, made by whichever
      // comes first) and then goes ahead. Before, it went first, was told install_unknown and made the install register twice. Nothing else changes for the person: the call is answered as before.
      const callProfile = profileKey()
      setRef(await sessionRef().catch(() => getRef(callProfile)), callProfile) // first: the registration below signs with this session reference too (an empty one is a malformed envelope: the generic `refused`)
      if (!registered) {
        const me = net.identity()
        if (me && net.registration?.state(me.installId) === 'pending') {
          const reg = await registerShared(me, () => false)
          if (reg.ok) { registered = true; net.registration?.remember(me.installId); void reportOffline() }
          else return { ok: false, error: reg.error === 'slow_down' ? 'slow_down' : 'closed', seq: 0 } // not registered yet: this call has no answer (a task start says why)
        }
      }
      const conn = net.openTask(null, refGetterFor(callProfile), credGetterFor(callProfile), publicKeys /* FIX4 */)
      try { return await conn.call(call, body) } finally { conn.close() }
    },
    /** The remote client reports every typed failure here: a ceiling ends the task with a clear note. */
    noteFailure(runId: string | undefined, reason: RemoteFailure): void {
      if (deps.mode() !== 'enforce') return
      const id = runId ?? currentTask() // WIRE5: a decision record names no task; the run it was decided for is the one whose context it runs in (never a guess: no context = nothing is stopped)
      if (!id) return
      if (reason === 'task_unknown') return loseSession(id) // FIX15
      stopFor(id, reason)
    },
    /** GUARD U9: the away table of the signed-in account's grant (null = no valid grant: the away rules refuse every changing step). Read at the moment of each away decision, never cached. */
    awayTable(): AwayTable | null {
      try { return net.link.awayTable(slotNow()) } catch { return null }
    },
    /** FIX7 (R4-04): the task is out of away decisions (the decision ceiling): it stops like a task whose permit ran out (the existing expired sentence). */
    noteAwayCeiling(runId: string): void {
      if (deps.mode() !== 'enforce') return
      stopFor(runId, 'expired')
    },
    /** WIRE5: the server answered a decision call of this task: "a sign-in the server cannot verify" is no longer a run of refusals. FIX7 (R4-04): a VERIFIED answer of the server renews the permit (the server slid its expiry by one lifetime with the call it admitted). */
    noteAnswered(runId: string | undefined): void {
      const id = runId ?? currentTask()
      const s = id ? tasks.get(id) : undefined
      if (!s) return
      s.signedOutRefusals = 0
      if (!s.ended && s.stopped === undefined) renew(s)
    },
    /** WIRE3: how many decisions could not be tied to an open task (typed counters, see `routing` above). */
    routing: (): { noContext: number; notOpen: number } => ({ ...routing }),
    /** For tests and the status of the app: how many tasks are open, how many started without the server. */
    /**
     * ORPHAN1: after Stop, a task's end is told to the server in the background (Stop is never held up). A window that closes right after would end the process before it left the computer. The close (compose.ts
     * `stopAll`) waits here, for at most `maxMs`, until every end that Stop started has been answered. Resolves at once when there is nothing to wait for.
     */
    async flush(maxMs = 2_500): Promise<void> {
      writeSeqs()
      const until = mono() + Math.max(0, maxMs)
      const waiting = (): boolean => backgroundEnds.size > 0 || [...tasks.entries()].some(([id, t]) => !t.ended && t.permit !== undefined && cancels.isCancelled(id))
      while (waiting() && mono() < until) await new Promise<void>((resolve) => { const t = setTimeout(resolve, 20); (t as { unref?: () => void }).unref?.() })
    },
    /** ORPHAN1: end what an earlier run left open at the server (see `settleOrphans` above); resolves with how many the server ended. Never rejects. */
    settleOrphans,
    open: (): { tasks: number; offline: number } => ({ tasks: tasks.size, offline: [...tasks.values()].filter((t) => t.offline).length }),
    dispose(): void {
      if (launchPass) { clearTimeout(launchPass); launchPass = null } // ORPHAN1
      for (const t of endRetries) clearTimeout(t); endRetries.clear() // TELEM9 (C)
      writeSeqs()
      disarmExpiry()
      offLink()
      for (const s of tasks.values()) { try { s.conn?.close() } catch { /* already closed */ } }
      tasks.clear()
    },
  }
}
export type TaskLifecycle = ReturnType<typeof createTaskLifecycle>
