// JOB0 T1: the failing-tool policy of hermes-agent agent/tool_guardrails.py (MIT, Nous Research), ported cases from tests/agent/test_tool_guardrails.py:
//   test_default_repeated_identical_failed_call_warns_without_blocking (91), test_fix_retest_loop_is_never_hard_stopped (303), test_pure_replay_with_no_intervening_change_is_still_blocked (315),
//   test_intervening_mutation_resets_the_replay_streak_only_once (323), test_distinct_failing_terminal_commands_warn_but_never_halt (336), test_browser_retry_after_action_is_not_a_replay (352),
//   test_supervised_task_platforms_keep_warning_only_default (362), test_rate_limited_retry_is_not_a_replay_but_stays_bounded (491, 3 rows x 2).
// Mapping: terminal / browser_navigate / web_extract -> navigate / read (FAILURE_TOLERANT); patch / write_file / browser_click -> act / create_file (PROGRESS_RESET);
// a hard-stop platform (cron, gateway) -> unattended (a schedule); a supervised platform (cli, subagent, api_server) -> attended (a person is watching).
import { describe, expect, it } from 'vitest'
import { EXACT_FAIL_HALT, FAILURE_TOLERANT_TOOLS, PROGRESS_RESET_TOOLS, TOOL_FAIL_HALT, ToolGuards } from '../../src/runtime/loop-guards'

type Step = Parameters<ToolGuards['recordTool']>[2]
const fail = (tool: string, argsSig: string, over: Partial<Step> = {}): Step => ({ tool, ok: false, code: 'timeout', argsSig, ...over })
const good = (tool: string, argsSig: string, over: Partial<Step> = {}): Step => ({ tool, ok: true, argsSig, ...over })
const setup = (unattended: boolean) => {
  const g = new ToolGuards()
  const run = {}
  return { g, rec: (s: Step) => g.recordTool(run, 'root', { ...s, unattended }) }
}

describe('the lists', () => {
  it('navigation and reading are tolerant; acting, navigating and writing a file make progress', () => {
    for (const t of ['navigate', 'read', 'search', 'wait']) expect(FAILURE_TOLERANT_TOOLS.has(t)).toBe(true)
    for (const t of ['act', 'upload', 'create_file', 'navigate']) expect(PROGRESS_RESET_TOOLS.has(t)).toBe(true)
    expect(FAILURE_TOLERANT_TOOLS.has('act')).toBe(false)
  })
})

describe('JOB0 T1: hermes tool_guardrails cases', () => {
  it('an identical failing call is warned at the 2nd time and never blocked on an attended run (test_default_repeated_identical_failed_call_warns_without_blocking)', () => {
    const { rec } = setup(false)
    expect(rec(fail('upload', 'a'))).toEqual({})
    expect(rec(fail('upload', 'a')).hint).toMatch(/same inputs/)
    for (let i = 0; i < 12; i++) expect(rec(fail('upload', 'a')).stop).toBeUndefined()
  })

  it('a fix / re-test loop is never stopped: a failing step, an edit that lands, again (test_fix_retest_loop_is_never_hard_stopped)', () => {
    const { rec } = setup(true)
    for (let i = 0; i < 12; i++) {
      expect(rec(fail('act', 'click-save')).stop).toBeUndefined()
      rec(good('create_file', `edit-${i}`))
    }
  })

  it('a pure replay with no change in between is stopped on an unattended run (test_pure_replay_with_no_intervening_change_is_still_blocked)', () => {
    const { rec } = setup(true)
    for (let i = 1; i < EXACT_FAIL_HALT; i++) expect(rec(fail('upload', 'same')).stop).toBeUndefined()
    expect(rec(fail('upload', 'same')).stop).toMatch(/same inputs/)
  })

  it('a change in between resets the replay streak once: 4 reds, an edit, 4 reds with no edit are still fine, the 5th is the stop (test_intervening_mutation_resets_the_replay_streak_only_once)', () => {
    const { rec } = setup(true)
    for (let i = 0; i < 4; i++) rec(fail('upload', 'same'))
    rec(good('create_file', 'x'))
    for (let i = 0; i < 4; i++) expect(rec(fail('upload', 'same')).stop).toBeUndefined()
    expect(rec(fail('upload', 'same')).stop).toBeDefined()
  })

  it('distinct failing calls of a tolerant tool warn and never stop; a non-tolerant tool failing 8 ways stops (test_distinct_failing_terminal_commands_warn_but_never_halt)', () => {
    const t = setup(true)
    for (let i = 0; i < 12; i++) expect(t.rec(fail('read', `page-${i}`)).stop).toBeUndefined()
    const u = setup(true)
    let last: ReturnType<ToolGuards['recordTool']> = {}
    for (let i = 0; i < TOOL_FAIL_HALT; i++) last = u.rec(fail('upload', `file-${i}`))
    expect(last.stop).toBeDefined()
  })

  it('a navigation that times out and a click that works, eight times, is not a loop (test_browser_retry_after_action_is_not_a_replay)', () => {
    const { rec } = setup(true)
    for (let i = 0; i < 8; i++) {
      expect(rec(fail('navigate', 'https://example.test/app')).stop).toBeUndefined()
      rec(good('act', '#retry'))
    }
  })

  it.each([['cli / chat'], ['subagent'], ['api_server / MCP']])('an attended run (%s) is warned, never halted by a failing tool (test_supervised_task_platforms_keep_warning_only_default)', () => {
    const { rec } = setup(false)
    for (let i = 0; i < 20; i++) expect(rec(fail('upload', `file-${i}`)).stop).toBeUndefined()
    const { rec: rec2 } = setup(false)
    const hints: Array<string | undefined> = []
    for (let i = 0; i < 7; i++) hints.push(rec2(fail('upload', `f-${i}`)).hint)
    expect(hints.filter(Boolean)).toHaveLength(2) // the hint at 3, the firmer note at 6
  })

  it.each([
    ['throttled, 0 earlier failures', 'rate_limited', 0, false],
    ['throttled, 2 earlier ordinary failures', 'rate_limited', 2, false],
    ['a real replay still warns', 'element_not_found', 0, true],
  ])('a throttled retry is not a replay, but stays bounded (%s) (test_rate_limited_retry_is_not_a_replay_but_stays_bounded)', (_n, code, prior, warns) => {
    const { rec } = setup(true)
    for (let i = 0; i < prior; i++) rec(fail('upload', 'x', { code: 'timeout' }))
    rec(fail('upload', 'x', { code }))
    const retry = rec(fail('upload', 'x', { code }))
    expect(/same inputs/.test(retry.hint ?? '')).toBe(warns)
    // an endpoint that never recovers still ends an unattended run
    let stopped = false
    for (let i = 0; i < 12 && !stopped; i++) stopped = rec(fail('upload', 'x', { code })).stop !== undefined
    expect(stopped).toBe(true)
  })
})
