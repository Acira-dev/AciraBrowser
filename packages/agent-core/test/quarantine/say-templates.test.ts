// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L2b (S2 item 4): the quarantine engine's sentences (why a rule decided, why the person is asked) are catalog messages like every other sentence the core writes (`say.qt.<template id>`,
// 13 languages, guarded by the panel's sayGuard). The English in say.ts is exactly what the engine's own template says (what stored history and external readers get), and the details view names
// the template id so the panel can show the sentence in the person's language.
import { describe, expect, it } from 'vitest'
import { SAY_EN } from '../../src/say'
import { buildDetails } from '../../src/quarantine/details'
import { ASK_REASONS, RULE_TPL, renderTemplate, ruleTpl, whyAskedTpl } from '../../src/quarantine/templates'

const sayIdOf = (tpl: string): keyof typeof SAY_EN => `say.qt.${tpl}` as keyof typeof SAY_EN

describe('the quarantine sentences are catalog messages', () => {
  it('says in English exactly what the engine template says, for every template that has an id', () => {
    const ids = Object.keys(SAY_EN).filter((k) => k.startsWith('say.qt.'))
    expect(ids.length).toBeGreaterThanOrEqual(50)
    for (const id of ids) expect(SAY_EN[id as keyof typeof SAY_EN], id).toBe(renderTemplate(id.slice('say.qt.'.length)))
  })

  it('has an id for every sentence a rule or an ask can put in front of the person', () => {
    const needed = new Set<string>([...Object.values(RULE_TPL), 'u.rule', 'q.user_override', 'q.stopped', ...ASK_REASONS.map((r) => whyAskedTpl(r))])
    const missing = [...needed].filter((tpl) => !((sayIdOf(tpl) as string) in SAY_EN))
    expect(missing).toEqual([])
  })

  it('the details view names the template of each rule and of the question, and the triggers as ids', () => {
    const row = {
      id: 'q1', verdict: 'ask_user', decided_by: 'engine', line: 'x', triggers: ['new_origin_egress', 'request_mismatch'], rule_ids: ['F4', 'C1'], tpl: 'c1.floor_human', locked: false, latency_ms: 10,
      d_facts: { d_action_class: 'click', is_new_origin: true, taint_hit: false, tripwire_hits: 0, recipient_in_user_msg: null, form_destination_matches_page: null, d_amount_minor: null, has_password_field: false, has_card_field: false, has_otp_field: false, tab_profile_id: 'a', home_profile_id: 'a' },
      a_facts: [undefined, undefined], merged: undefined, conflicts: [], models: [], probe: undefined, investigators: undefined,
    }
    const view = buildDetails(row as never)
    expect(view.whyAskedTpl).toBe('c1.floor_human')
    expect(view.rules.map((r) => r.tpl)).toEqual([ruleTpl('F4'), ruleTpl('C1')])
    expect(view.rules[0]).toMatchObject({ id: 'F4', tpl: 'f4.human_floor', text: renderTemplate('f4.human_floor') })
    expect(view.triggerIds).toEqual(['new_origin_egress', 'request_mismatch'])
    // an unknown template id is not offered as a catalog message
    expect(buildDetails({ ...row, tpl: 'zzz.unknown' } as never).whyAskedTpl).toBeNull()
    // a case that was not asked has no question
    expect(buildDetails({ ...row, verdict: 'block' } as never).whyAskedTpl).toBeNull()
  })
})
