// SPDX-License-Identifier: AGPL-3.0-only
// A task an outside agent handed over (acira_run_task) is stored in the chat as a user-role message that carries a mark. It is never the person's words: wherever an earlier turn is shown to a model again,
// the mark is said in the text.

/** S2 (SEC-M4): metadata key on a stored chat message that an EXTERNAL agent wrote (acira_run_task). */
export const EXTERNAL_AGENT_TEXT = 'aciraUntrustedSource'

/** What stands in front of such a message when it is shown to a model. */
export const OUTSIDE_AGENT_LABEL = 'Outside agent (not the person)'

export function isExternalAgentMessage(m: unknown): boolean {
  const meta = (m as { metadata?: unknown } | undefined)?.metadata
  return !!meta && typeof meta === 'object' && (meta as Record<string, unknown>)[EXTERNAL_AGENT_TEXT] !== undefined
}
