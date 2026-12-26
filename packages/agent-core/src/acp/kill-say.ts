// SPDX-License-Identifier: AGPL-3.0-only
// SEC-R109: the sentence of a hosted coding agent whose process tree Windows did not confirm closed after a Stop (a warning notice of the run: run details and Audit).
// It is kept HERE, beside the ACP code, and not in say.ts: say.ts is part of the decision bundle the server runs (services/acira-guard dist/decision-core.mjs), and this is the
// device's own wording of a device-only event, so adding it to say.ts would change a server bundle for no server reason (the same rule as vault/verify-say.ts). The panel words the id
// from its catalogues exactly like the ones in say.ts (same `{param}` rules, a 13-language catalogue entry each); apps/agent-panel/src/run/killSay.test.ts checks that this table and
// the catalogues agree, and that say.ts never gains an id that only device code uses.
import type { Say } from '../say'

export const KILL_SAY_EN = {
  'say.notice.agent_tree_kill': 'Acira stopped {agent}, but Windows did not confirm that all of its programs closed',
  // SEC-R110: a program the agent had started kept running after the agent itself was gone (it crashed or was ended from outside, or the browser went down before the end of a Stop); Acira ended it
  'say.notice.agent_leftover_ended': 'A program that {agent} had started was still running after it stopped, so Acira ended it',
} as const

/** The notice template the host emits (values: `agent`, and `why`, a fixed code that is never worded). */
export const KILL_NOTICE_TPL = 'notice.agent_tree_kill'

/** SEC-R110: the notice template of a program that outlived its agent and was ended (values: `agent`). */
export const KILL_LEFTOVER_TPL = 'notice.agent_leftover_ended'

/** The sentence id of the notice, with the agent's name as its one parameter. */
export function killNoticeSay(agent: string): Say {
  return { id: 'say.notice.agent_tree_kill', p: { agent } }
}

/** SEC-R110: the sentence id of the leftover notice. */
export function leftoverNoticeSay(agent: string): Say {
  return { id: 'say.notice.agent_leftover_ended', p: { agent } }
}

/** The English written beside the id (what stored history and external agents read); '' when the sentence is not this one. */
export function killNoticeEnglish(s: Say): string {
  const template: string | undefined = (KILL_SAY_EN as Record<string, string>)[s.id]
  if (template === undefined) return ''
  const agent = s.p?.agent
  return template.replace('{agent}', typeof agent === 'string' ? agent : '')
}
