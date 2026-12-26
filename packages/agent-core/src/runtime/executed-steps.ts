// SPDX-License-Identifier: AGPL-3.0-only
// CREDIT5: what the end report's `steps_taken` counts. The server prices every step IT decided (Look 1 / Change 2 / Commit 5) and charges the rest of the reported number at Look each ("local"), so the device
// must report only steps that really ACTED. They count: a step that was sent (delivery done or unknown) by a tool that works on a page or the web (everything but the `meta` tools) or the web search. They count 0: a call
// the guard refused, blocked, or that asked and was denied (delivery not_sent), an invalid / unknown-tool call (no facts), a failure before the action ran (not_sent), an engine helper read (`internal`), a blocked
// page-navigation record (a second record of a step), and the tools that touch no page (kind `meta`: history / bookmark search, read_file, file_spec_help, read_output, the think / plan / wait-for-nothing runtime tools).
import type { ActionFacts, Delivery } from '../contracts'

export function countsAsExecuted(delivery: Delivery, facts: Pick<ActionFacts, 'kind'> | undefined, tool: string, internal: boolean): boolean {
  if (internal || !facts || delivery === 'not_sent' || tool === 'page_navigation') return false
  return facts.kind !== 'meta' || tool === 'search'
}
