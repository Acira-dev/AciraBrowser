// SPDX-License-Identifier: AGPL-3.0-only
// Q-UX: the work log said "Ran an internal step" for some tools (list_saved_logins ...). Every tool has a plain, specific line.
import { describe, expect, it } from 'vitest'
import { stepSummary } from '../../src/runtime/summary'

// every tool whose facts are kind 'meta' (grep `kind: 'meta'`, metaFacts(...), baseFacts(..., 'meta') in src)
const META_TOOLS = [
  'set_progress', 'note', 'tally', 'run_parallel', 'request_user_help', 'propose_task_rules', 'sample_checkpoint', 'read_worker_result',
  'request_profile_access', 'propose_schedule', 'propose_memory', 'search', 'history_search', 'bookmarks_search', 'read_file', 'file_spec_help',
  'list_saved_logins', 'list_saved_cards', 'request_file', 'previous_result', 'propose_rule_change', 'connector_tools', 'acira_run_task',
]

describe('work-log step summaries', () => {
  it.each(META_TOOLS)('%s has its own line, never a generic one', (tool) => {
    const s = stepSummary({ tool, kind: 'meta', effect: 'read' })
    expect(s).not.toMatch(/internal step|^Ran a step$|\(an Acira tool\)$/)
    expect(s.length).toBeGreaterThan(8)
  })

  it('the saved-login / saved-card lookups say what was checked', () => {
    expect(stepSummary({ tool: 'list_saved_logins', kind: 'meta', effect: 'read' })).toBe('Checked which saved logins exist for this site')
    expect(stepSummary({ tool: 'list_saved_cards', kind: 'meta', effect: 'read' })).toMatch(/saved cards/)
  })

  it('SEC-REAL-2: a connector call names the tool as well as the connector (two different calls were both "Used <connector>" in Activity)', () => {
    const facts = (tool: string) => ({ tool: `fxconn__${tool}`, kind: 'connector' as const, effect: 'write' as const, connector: { server: 'fxconn', tool } })
    expect(stepSummary(facts('create_note') as never)).toBe('Used fxconn: create note')
    expect(stepSummary(facts('lookup_city') as never)).toBe('Used fxconn: lookup city')
    // the tool name is the server's own text: clipped, and made of a few safe characters only
    expect(stepSummary(facts('x'.repeat(200) + '‮<script>') as never).length).toBeLessThan(90)
    expect(stepSummary({ tool: 'x', kind: 'connector', effect: 'write' } as never)).toBe('Used a connector')
  })

  it('a meta tool added later without a line still names itself; a dialog answer is not "Clicked an element"', () => {
    expect(stepSummary({ tool: 'brand_new_tool', kind: 'meta', effect: 'read' })).toBe('Used brand new tool (an Acira tool)')
    expect(stepSummary({ tool: 'handle_dialog', kind: 'click', effect: 'write' })).toBe('Answered a dialog on the page')
  })
})
