// SPDX-License-Identifier: AGPL-3.0-only
// A message an outside agent wrote (the runtime tags the stored message, agent-core runtime/run-manager.ts EXTERNAL_AGENT_TEXT). It is shown in the thread, but its words are
// never sent again from here: whatever the panel sends counts as the person's own words.
import type { UIMessage } from 'ai'

export function fromOutsideAgent(m: UIMessage | undefined): boolean {
  const meta = m?.metadata
  return !!meta && typeof meta === 'object' && (meta as Record<string, unknown>).aciraUntrustedSource !== undefined
}
