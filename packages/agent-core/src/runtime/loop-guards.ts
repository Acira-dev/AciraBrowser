// SPDX-License-Identifier: AGPL-3.0-only
// EXEC2 port A + EXEC4 A1/A2: model-facing nudges BEFORE the engine's own pause (runtime/loop-breaker.ts and the same-call guard in runtime/dispatcher.ts) ends the run, and the
// two guards that END a run (5 failed calls in a row, 3 no-effect steps on the same target), after which the loop runs ONE salvage turn.
//
// VENDOR2: the counting is done by nanobrowser's own src/agent/guards.ts (Apache-2.0, https://github.com/nanobrowser/nanobrowser), placed as a file under vendor/nanobrowser-agent and
// called through runtime/step-verdicts.ts (`Guards.record`: the repeat window 6 / limit 3, the no-effect nudge 2 / stop 3 per target, the error stop 5). What stays ours here: the
// sentences (fixed engine text, no page words), the page-aware signature (LONGRUN5: the same click on a NEW page is not a repeat), the no-effect key (tab + kind + role + name: survives a
// re-snapshot), the safety layer answering is never a fault, the "same call twice in a row" nudge, the cycle detector and the tolerant-tool rules below. A nudge is a short note on the very
// tool result that caused it. Our pause stays the last resort (page-aware).
//
// The sentences are fixed engine text: they name the kind of step and the fixed effect word, never a page's words, a target's name or any value. Nothing here allows,
// grants or runs anything.

import { NO_EFFECT_KINDS } from '../tools/act-evidence'
import { ERROR_STOP, NO_EFFECT_NUDGE, NO_EFFECT_STOP, REPEAT_LIMIT, REPEAT_WINDOW, WorkerGuard } from './step-verdicts'

/** The vendored limits (nanobrowser guards.ts: REPEAT_WINDOW 6, REPEAT_LIMIT 3, NO_EFFECT_NUDGE 2, NO_EFFECT_STOP 3, ERROR_STOP 5), re-exported for the sentences and the tests. */
export { NO_EFFECT_NUDGE, NO_EFFECT_STOP, REPEAT_LIMIT, REPEAT_WINDOW }
/** After this many failed calls in a row the model is told to wrap up with what it has, and the run's one salvage turn follows (nanobrowser ERROR_STOP). */
export const ERROR_STREAK_WRAP_UP = ERROR_STOP
/**
 * EXEC5b item 4: identical-cycle detector. A cycle of 2..CYCLE_MAX_PERIOD different calls repeated again and again (A B A B ..., A B C A B C ...) resets every "same call twice"
 * counter, so the model used to run to the budget. Constants follow hermes-agent agent/tool_guardrails.py (`_STALL_GUARD_MAX_CYCLE_PERIOD` 4, `_STALL_GUARD_CYCLE_HISTORY` 64,
 * notice at `STALL_GUARD_IDENTICAL_CALL_THRESHOLD` 3 laps, stop at `no_progress_block_after` 5 laps). The nudge comes first, the salvage stop last.
 *
 * DEMO-C2 (real demo run dm-main, a helper went navigate A / read / navigate B / read, again and again, 11 steps): (1) the signature of a call used to carry the page-state COUNTER of runtime/loop-breaker.ts
 * (how many times the page had changed so far), which grows with every lap, so no two laps were ever equal and this detector never saw the loop; the signature is now tool + arguments (without the stated
 * reason) + a hash of the RESULT, exactly what hermes compares ("identical arguments AND identical results"). (2) The laps are 2 (the nudge) and 3 (the stop): the model is told once at the first repeat
 * and the run of that worker ends at the second full repeat, not after eight redundant looks. hermes' own numbers are 3 and 5 laps; a navigate+read loop is a cycle of 4 calls, so 3 laps were 12 calls.
 */
export const CYCLE_MAX_PERIOD = 4
export const CYCLE_HISTORY = 64
export const CYCLE_NUDGE_LAPS = 2
export const CYCLE_STOP_LAPS = 3
/** Pollers (hermes STALL_GUARD_REPEATABLE_TOOLS): a cycle that contains one is waiting, not going round in circles (stricter than hermes, which exempts a cycle made ONLY of pollers). */
export const CYCLE_POLLER_TOOLS: ReadonlySet<string> = new Set(['wait'])

/** Errors that are the safety layer answering (a rule, the person, a limit, Stop), not the step failing: they are not a streak of faults. */
const NOT_A_FAULT = new Set(['blocked_by_policy', 'denied_by_user', 'cancelled', 'budget_exceeded', 'user_has_control', 'run_not_running', 'page_not_in_task', 'approval_expired'])

export const NUDGE_REPEAT =
  'Note: you made this same call twice in a row and nothing new came of it. Do not make it a third time: try a different element or route, or tell the person what is stopping you.'
export const NUDGE_NO_EFFECT =
  'Note: the same step on the same element had no effect twice in a row (Effect: no change). Try a different way (another element, a key press, scrolling it into view, or looking at the page again), or say plainly what is blocking you.'
export const NUDGE_ERRORS =
  `Note: ${ERROR_STREAK_WRAP_UP} tool calls in a row have failed, so Acira is ending this attempt. Next you report: say exactly what you tried (each different route and what it returned), what the evidence says went wrong, what is still missing, and what the person could do. Do not say the task is complete.`
export const NUDGE_CYCLE =
  `Note: you are going round in a circle: the same few calls have now been made ${CYCLE_NUDGE_LAPS} times over with the same arguments and the same results. Stop repeating that sequence. Use what you have already read and the notes you saved (they are in front of you), or put one question to the page with extract to get the fact you still need, or try a clearly different route; or tell the person what is stopping you. If it goes round once more, Acira ends this attempt and asks you to report what you have.`
/** hermes `_IDENTICAL_CYCLE_NOTICE` in our words: it names the calls that repeat (tool names only, never a page's words or a value). */
export const cycleNudge = (tools: readonly string[]): string => {
  const names = [...new Set(tools)].filter((t) => /^[a-z_]{1,40}$/.test(t))
  return names.length ? NUDGE_CYCLE.replace('the same few calls', `the same ${tools.length} calls (${names.join(', ')})`) : NUDGE_CYCLE
}
export const NUDGE_REPEAT_WINDOW =
  `Note: you made this same call with the same outcome ${REPEAT_LIMIT} times in your last ${REPEAT_WINDOW} calls. Do not make it again: try a different element or route, or tell the person what is stopping you.`

/** Which guard ended the run (the one salvage turn says it in fixed words). */
export type GuardStop = 'errors' | 'no_effect' | 'cycle'
export const SALVAGE_REASON: Record<GuardStop, string> = {
  errors: `${ERROR_STREAK_WRAP_UP} tool calls in a row failed`,
  no_effect: `the same step on the same element had no effect ${NO_EFFECT_STOP} times`,
  cycle: `the same few calls kept repeating in a cycle (${CYCLE_STOP_LAPS} laps)`,
}
/** The salvage turn's instruction (engine text, a trailing user message; no tools are offered). */
export const salvageNote = (stop: GuardStop): string =>
  `<stop_notice>\nAcira is stopping this task because ${SALVAGE_REASON[stop]}. Do not call any tools. Give the person the partial result you have: what you found or did (with evidence), what failed, what is still missing, and what they could do next. Do not say the task is complete.\n</stop_notice>`

interface WorkerGuards {
  /** the vendored guards of this worker (failure streak, no-effect counts per target, the last REPEAT_WINDOW signatures) */
  guard: WorkerGuard
  errorNudged: boolean
  /** EXEC5b: the last CYCLE_HISTORY call signatures (the cycle detector's view) */
  history: string[]
  /** DEMO-C2: the tool of each history entry (the nudge names them; a poller in a cycle exempts it) */
  tools: string[]
}

export interface GuardStep {
  tool: string
  /** the step's kind (click, type ...) and target, from the engine's own facts (never model text) */
  kind?: string
  target?: { role?: string; name?: string }
  tabId?: string
  ok: boolean
  /** the error code when !ok */
  code?: string
  /** act's fixed effect word (data.effect) when the step is an act step that reported one */
  effect?: string
  /** VENDOR2: the facts the vendored rules read (tools/act.ts data): the step's own check of what the page should show, a dialog waiting, the delivery word */
  expect?: 'met' | 'not_met' | 'not_checked'
  delivery?: 'done' | 'unknown' | 'not_sent'
  dialogPending?: boolean
  /** the same call was just made in two turns in a row (decided by the dispatcher's own call log): its signature */
  repeatSig?: string
  /** the call's page-aware signature without the stated reason (the dispatcher builds it before the call); the outcome is added here */
  windowSig?: string
  /** DEMO-C2: tool + arguments (no stated reason) + a hash of the result: what the cycle detector compares; no page-state counter in it (the dispatcher builds it after the call) */
  cycleSig?: string
}

export interface GuardVerdict {
  nudge?: string
  /** the run must stop now: the dispatcher marks it and the loop runs its one salvage turn */
  stop?: GuardStop
}

/**
 * EXEC5b item 4 (copied from hermes-agent agent/tool_guardrails.py `_detect_identical_cycle`, MIT, Nous Research; the signature is ours: tool, arguments, page state, outcome): the
 * smallest period 2..CYCLE_MAX_PERIOD whose trailing laps are identical reaches CYCLE_NUDGE_LAPS laps. A lap of one repeated signature is period 1 (the repeat guards' business).
 */
export function detectCycle(history: readonly string[], pollers?: readonly boolean[]): { period: number; laps: number } | null {
  for (let period = 2; period <= CYCLE_MAX_PERIOD; period++) {
    if (history.length < period * CYCLE_NUDGE_LAPS) continue
    let laps = 1
    for (;;) {
      const base = history.length - period * (laps + 1)
      if (base < 0) break
      let equal = true
      for (let i = 0; i < period; i++) if (history[base + i] !== history[history.length - period + i]) equal = false
      if (!equal) break
      laps++
    }
    if (laps < CYCLE_NUDGE_LAPS) continue
    const tail = history.slice(history.length - period)
    if (tail.every((x) => x === tail[0])) continue // a constant lap is the single-call repeat
    if (pollers && pollers.slice(pollers.length - period).some(Boolean)) continue // DEMO-C2: a lap with a poller (wait) in it is waiting, not a loop
    return { period, laps }
  }
  return null
}

export class LoopGuards {
  private readonly workers = new WeakMap<object, Map<string, WorkerGuards>>()
  private readonly repeatNudged = new WeakMap<object, Set<string>>()

  private of(run: object, workerId: string): WorkerGuards {
    let map = this.workers.get(run)
    if (!map) this.workers.set(run, (map = new Map()))
    let w = map.get(workerId)
    if (!w) map.set(workerId, (w = { guard: new WorkerGuard(), errorNudged: false, history: [], tools: [] }))
    return w
  }

  /** Start over for a worker / all workers of the run (the person said go on after the stop). */
  reset(run: object, workerId?: string): void {
    const map = this.workers.get(run)
    if (!map) return
    if (workerId) map.delete(workerId)
    else map.clear()
  }

  /** The nudge sentence (one) for this finished step, or undefined. Each kind of nudge is given once (the error one once per streak). */
  record(run: object, workerId: string, step: GuardStep): string | undefined {
    return this.recordStep(run, workerId, step).nudge
  }

  /** The nudge and, when a guard ends the run (5 failed calls in a row, 3 no-effect steps on one target), the stop. */
  recordStep(run: object, workerId: string, step: GuardStep): GuardVerdict {
    const w = this.of(run, workerId)
    const nudges: string[] = []
    let stop: GuardStop | undefined

    // the vendored guards: errors in a row, the same target acted on with no observed effect, the same call REPEAT_LIMIT times in the last REPEAT_WINDOW calls. The safety layer answering
    // (a rule, the person, a limit, Stop) is not a fault of the step.
    const noEffectKey = step.ok && step.kind && NO_EFFECT_KINDS.has(step.kind) && step.effect ? `${step.tabId ?? ''}|${step.kind}|${String(step.target?.role ?? '').toLowerCase()}|${String(step.target?.name ?? '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 80)}` : undefined
    const outcome = w.guard.record(
      {
        tool: step.tool,
        kind: step.kind ?? step.tool,
        ok: step.ok,
        ...(step.code ? { errorCode: step.code } : {}),
        ...(step.delivery ? { delivery: step.delivery } : {}),
        ...(step.effect !== undefined ? { effect: step.effect } : {}),
        ...(step.expect ? { expect: step.expect } : {}),
        ...(step.dialogPending ? { dialogPending: true } : {}),
        ...(noEffectKey ? { noEffectKey } : {}),
        ...(step.windowSig ? { signature: step.windowSig } : {}),
      },
      NOT_A_FAULT.has(step.code ?? ''),
    )
    if (step.ok) w.errorNudged = false
    if (outcome.stop === 'errors') {
      stop = 'errors'
      if (!w.errorNudged) {
        w.errorNudged = true
        nudges.push(NUDGE_ERRORS)
      }
    } else if (outcome.stop === 'no_effect') stop = 'no_effect'
    if (outcome.noEffectNudge) nudges.push(NUDGE_NO_EFFECT)
    // JOB0 W1: `unclear` (the region keeps changing by itself) neither counts nor resets: nanobrowser guards.ts counts only the verdict `none`

    // the same call twice in a row (once per distinct call and page state: the dispatcher's own call log decides `repeatSig`)
    if (step.repeatSig && !nudges.length) {
      const seen = this.repeatNudged.get(run) ?? new Set<string>()
      this.repeatNudged.set(run, seen)
      const k = `${workerId}|${step.repeatSig}`
      if (!seen.has(k)) {
        seen.add(k)
        nudges.push(NUDGE_REPEAT)
      }
    }

    // the same call (tool, arguments, page state, outcome) REPEAT_LIMIT times within the last REPEAT_WINDOW calls (the vendored verdict, at every repeat from the 3rd: A B A B A B is caught)
    if (!nudges.length && outcome.repeatWindowNudge) nudges.push(NUDGE_REPEAT_WINDOW)

    // EXEC5b item 4: a cycle of 2..4 different calls (A B C A B C A B C): nudge at 3 laps (once per cycle), the salvage stop at 5 laps
    if (step.cycleSig || step.windowSig) {
      const sig = step.cycleSig ?? `${step.windowSig}→${step.ok ? (step.effect ?? 'ok') : (step.code ?? 'error')}`
      w.history = [...w.history, sig].slice(-CYCLE_HISTORY)
      w.tools = [...w.tools, step.tool].slice(-CYCLE_HISTORY)
      const cycle = detectCycle(w.history, w.tools.map((t) => CYCLE_POLLER_TOOLS.has(t)))
      if (cycle) {
        const k = `${workerId}|c|${cycle.period}|${[...w.history.slice(-cycle.period)].sort().join('¦')}` // the same cycle whichever call it is at
        const seen = this.repeatNudged.get(run) ?? new Set<string>()
        this.repeatNudged.set(run, seen)
        if (!nudges.length && !seen.has(k)) {
          seen.add(k)
          nudges.push(cycleNudge(w.tools.slice(-cycle.period)))
        }
        if (cycle.laps >= CYCLE_STOP_LAPS) stop ??= 'cycle'
      }
    }
    return { ...(nudges[0] ? { nudge: nudges[0] } : {}), ...(stop ? { stop } : {}) }
  }
}

// ---------------------------------------------------------------------------------------------
// EXEC3 port 5: what the nudges above do not cover (Hermes Agent, MIT, Nous Research: agent/tool_guardrails.py `ToolCallGuardrailController`, `classify_tool_failure`,
// `IDENTICAL_RESULT_STUB_MIN_CHARS`; re-implemented, not copied).
//   - a failure streak of ONE tool with CHANGING arguments (the model keeps guessing inputs): a hint at the 3rd failure ("read the error, diagnose, narrower or different
//     approach"), a stop at the 6th: the run is paused with a plain sentence and the model is told to give the partial result (the same pause as the loop breaker);
//     a success of that tool, or of anything that changed the page state (a successful write), starts the count over; the safety layer answering is never a fault;
//   - a large read result identical to one of the last two results of the same tool and arguments is replaced by a short stub (its content is still in the context: the
//     person's context is not filled twice with the same page); never a result that has not been shown, never a write, never a short one.
// Fixed engine words: a tool name and counts, never a page's words or a value.
// ---------------------------------------------------------------------------------------------

/** Failures of one tool in a row (different arguments each time counts; the same arguments are the repeat guard's) before the hint, and before the stop. */
export const TOOL_FAIL_HINT = 3
export const TOOL_FAIL_STOP = 6
/**
 * JOB0 T1 (hermes-agent agent/tool_guardrails.py, MIT: ToolCallGuardrailConfig, FAILURE_TOLERANT_TOOL_NAMES, PROGRESS_RESET_TOOL_NAMES, after_call 363-420):
 * - an ATTENDED run (a person is watching: chat, MCP agent) is only warned, never halted by a failing tool: at TOOL_FAIL_HINT the hint, at TOOL_FAIL_STOP a second, firmer one (hermes keeps
 *   `hard_stop_enabled` off for interactive platforms; same_tool_failure_warn_after 3);
 * - an UNATTENDED run (a schedule) is halted at TOOL_FAIL_HALT failures of one tool (hermes same_tool_failure_halt_after 8), or at EXACT_FAIL_HALT identical failing calls with no progress
 *   between them (exact_failure_block_after 5); an identical failing call is warned at EXACT_FAIL_WARN (exact_failure_warn_after 2);
 * - a tool whose failure is normal work (a page that times out, an empty search, a wait that ran out) is FAILURE_TOLERANT: warned, never halted for distinct inputs;
 * - a successful call of a PROGRESS_RESET tool (a click, typing, navigation, a file written...) makes the next retry a new experiment: the same-tool counts clear and every identical
 *   failing call counted so far starts over;
 * - a throttled call (code rate_limited) is not a replay: it stays out of the identical-call streak (it still counts per tool, so a dead endpoint is bounded).
 */
export const TOOL_FAIL_HALT = 8
export const EXACT_FAIL_WARN = 2
export const EXACT_FAIL_HALT = 5
export const FAILURE_TOLERANT_TOOLS: ReadonlySet<string> = new Set(['navigate', 'read', 'search', 'grep', 'wait', 'history_search', 'bookmarks_search'])
export const PROGRESS_RESET_TOOLS: ReadonlySet<string> = new Set(['act', 'navigate', 'tabs', 'upload', 'download', 'create_file', 'handle_dialog', 'vault_fill', 'fill_mailed_code'])
/** Results shorter than this are never replaced by a stub (hermes-agent `IDENTICAL_RESULT_STUB_MIN_CHARS`: 512; EXEC5b item 6 aligned ours from 1,500). */
export const STUB_MIN_CHARS = 512
/** The stub keeps WHAT was called, as a short preview of the arguments (hermes-agent `_RESULT_STUB_ARGS_PREVIEW_CHARS`). */
export const STUB_ARGS_PREVIEW_CHARS = 120
/** The identical result must be this recent (calls of the same worker) to count as "still in the context". */
const STUB_RECENCY = 2
/**
 * EXEC5b item 6: hermes-agent stubs the identical result of ANY non-failed tool; here every tool that did not change anything may be stubbed (the call below says so), except pollers
 * (a repeated wait is waiting, not a loop; hermes `STALL_GUARD_REPEATABLE_TOOLS`). A write is never stubbed: its result (the effect word, a dialog) must be seen every time.
 */
const NEVER_STUBBED = new Set(['wait', 'act', 'navigate', 'tabs', 'upload', 'download', 'create_file', 'handle_dialog', 'vault_fill', 'fill_mailed_code'])

/** DEMO-C4: tools that act on a page (or the person's files): after one of them, an identical read is shown again, never replaced by a stub. Navigation is not one: a look at A, B, A is the same A. */
const ACTION_TOOLS = new Set(['act', 'upload', 'download', 'create_file', 'handle_dialog', 'vault_fill', 'fill_mailed_code'])

/**
 * DEMO-C4 (shared by the identical-read stub and the cycle signature of the dispatcher): the text of a tool result without what is different on EVERY call of an unchanged page: the per-call
 * tag of the untrusted envelope (`tag=<hex>`, policy/guard.ts) and the id of a spilled output (`read_output {"id":"o7"...}`). The envelope itself is not touched in what the model sees.
 */
export function stableResultText(text: string): string {
  return text.replace(/tag=[0-9a-f]{6,}/g, 'tag=').replace(/"id":"o\d+"/g, '"id":"o"')
}

export const toolFailHint = (tool: string): string =>
  `Note: ${tool} has failed ${TOOL_FAIL_HINT} times in a row, each time with different inputs. Stop guessing inputs: read the error text, look at what the page or tool actually shows (snapshot or read), then try one narrower or different approach, or tell the person what is stopping you.`
export const toolFailStopMessage = (tool: string, n: number = TOOL_FAIL_HALT): string =>
  `${tool} has failed ${n} times in a row with different inputs, so Acira paused the task. Give the person the partial result you have so far, say plainly what could not be done and why, and do not call ${tool} again.`
export const toolFailExactStopMessage = (tool: string, n: number): string =>
  `${tool} has failed ${n} times with the same inputs and nothing changed in between, so Acira paused the task. Give the person the partial result you have so far, say plainly what could not be done and why, and do not call ${tool} again.`
/** hermes `repeated_exact_failure_warning`, in our own words. */
export const toolFailExactHint = (tool: string, n: number): string =>
  `Note: ${tool} has failed ${n} times with the same inputs. This looks like a loop: read the error and change your approach instead of sending it again unchanged.`
/** An attended run is never halted by a failing tool; at the 6th failure it gets this firmer note (hermes keeps warning at every failure from the 3rd). */
export const toolFailFirmHint = (tool: string): string =>
  `Note: ${tool} has now failed ${TOOL_FAIL_STOP} times. Do not keep trying it. Use a different tool or route, or tell the person plainly what is blocking you and what you have so far.`
export const stubOf = (tool: string, chars: number, argsSig = ''): string => {
  const preview = argsSig.length > STUB_ARGS_PREVIEW_CHARS ? `${argsSig.slice(0, STUB_ARGS_PREVIEW_CHARS)}...` : argsSig
  return `[Acira] This ${tool} result is identical to your call a moment ago (${chars} characters, unchanged), so it is not shown again. Use what you already have above, or try something different.${preview ? ` Arguments: ${preview}` : ''}`
}

interface ToolFails {
  n: number
  sigs: Set<string>
  hinted: boolean
  /** the firmer note of an attended run was given */
  firm: boolean
}

interface ExactFails {
  n: number
  /** a progress step succeeded since the last failure of this exact call */
  progressed: boolean
  warned: boolean
}

export class ToolGuards {
  private readonly fails = new WeakMap<object, Map<string, ToolFails>>()
  private readonly exactFails = new WeakMap<object, Map<string, ExactFails>>()
  private readonly recent = new WeakMap<object, Map<string, Array<{ sig: string; hash: string; seq: number }>>>()
  private readonly seq = new WeakMap<object, number>()

  /**
   * A finished call. JOB0 T1 (hermes tool_guardrails.py after_call): `hint` at the 3rd failure of the tool (and a firmer one at the 6th, attended runs), `stop` only for an UNATTENDED run
   * (8 failures of a non-tolerant tool, or 5 identical failing calls with no progress between them). A success of the tool starts its count over; a success of a progress tool (or any
   * successful write) clears the others and makes every counted identical failure a fresh experiment.
   */
  recordTool(run: object, workerId: string, step: { tool: string; ok: boolean; code?: string; argsSig: string; write?: boolean; unattended?: boolean }): { hint?: string; stop?: string } {
    // DEMO-C4: an action (or a write) of this worker may have changed the page it just read: what it read before is no longer "a moment ago", so the next read is shown in full
    if (step.write || ACTION_TOOLS.has(step.tool)) this.forgetReads(run, workerId)
    let all = this.fails.get(run)
    if (!all) this.fails.set(run, (all = new Map()))
    let exact = this.exactFails.get(run)
    if (!exact) this.exactFails.set(run, (exact = new Map()))
    const key = `${workerId}|${step.tool}`
    const exactKey = `${key}|${step.argsSig}`
    if (step.ok) {
      all.delete(key)
      exact.delete(exactKey)
      if (step.write || PROGRESS_RESET_TOOLS.has(step.tool)) {
        for (const k of [...all.keys()]) if (k.startsWith(`${workerId}|`)) all.delete(k) // the state changed: older failures say nothing about now
        for (const [k, e] of exact) if (k.startsWith(`${workerId}|`)) e.progressed = true // the next failure of the same call is a new experiment, not a replay
      }
      return {}
    }
    if (NOT_A_FAULT.has(step.code ?? '')) return {}
    const f = all.get(key) ?? { n: 0, sigs: new Set<string>(), hinted: false, firm: false }
    f.n++
    f.sigs.add(step.argsSig)
    all.set(key, f)
    const e = exact.get(exactKey) ?? { n: 0, progressed: false, warned: false }
    if (e.progressed) {
      e.n = 0
      e.progressed = false
      e.warned = false
    }
    if (step.code !== 'rate_limited') e.n++ // a throttled call retried after its cooldown is not a replay
    exact.set(exactKey, e)
    if (step.unattended) {
      if (e.n >= EXACT_FAIL_HALT) return { stop: toolFailExactStopMessage(step.tool, e.n) }
      if (f.n >= TOOL_FAIL_HALT && !FAILURE_TOLERANT_TOOLS.has(step.tool)) return { stop: toolFailStopMessage(step.tool, f.n) }
    }
    if (step.code !== 'rate_limited' && e.n >= EXACT_FAIL_WARN && !e.warned) {
      e.warned = true
      return { hint: toolFailExactHint(step.tool, e.n) }
    }
    if (f.n >= TOOL_FAIL_STOP && !f.firm && !step.unattended) {
      f.firm = true
      f.hinted = true
      return { hint: toolFailFirmHint(step.tool) }
    }
    if (f.n >= TOOL_FAIL_HINT && !f.hinted) {
      f.hinted = true
      return { hint: toolFailHint(step.tool) }
    }
    return {}
  }

  /** DEMO-C4: this worker's remembered reads are dropped (it acted). */
  private forgetReads(run: object, workerId: string): void {
    const all = this.recent.get(run)
    if (!all) return
    for (const k of [...all.keys()]) if (k.startsWith(`${workerId}|`)) all.delete(k)
  }

  /** The stub for a big, identical, recent read result (undefined = show it). Always remembers this result. */
  stubFor(run: object, workerId: string, tool: string, argsSig: string, text: string, write = false): string | undefined {
    if (write || NEVER_STUBBED.has(tool)) return undefined
    const n = (this.seq.get(run) ?? 0) + 1
    this.seq.set(run, n)
    let all = this.recent.get(run)
    if (!all) this.recent.set(run, (all = new Map()))
    const key = `${workerId}|${tool}`
    const list = all.get(key) ?? []
    const stable = stableResultText(text) // DEMO-C4: without what differs on every call (the envelope's tag, a spill id)
    const hash = `${stable.length}:${simpleHash(stable)}`
    const hit = text.length >= STUB_MIN_CHARS ? list.find((r) => r.sig === argsSig && r.hash === hash && n - r.seq <= STUB_RECENCY) : undefined
    if (hit) return stubOf(tool, text.length, argsSig)
    list.push({ sig: argsSig, hash, seq: n })
    all.set(key, list.slice(-4))
    return undefined
  }
}

function simpleHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}
