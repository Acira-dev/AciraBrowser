// SPDX-License-Identifier: AGPL-3.0-only
// P1 (standing constraints): what the person said ("ask me before ...", "never ...", "only on ...") must reach the model on every step, whatever
// the compaction did to the middle of the transcript. The binding itself is ENGINE state (task rules, saved rules, the fence, the plan sites:
// none of them reads the transcript); this only keeps the person's own words in front of the model, verbatim, so it does not argue with a
// rule it can no longer read. A message that is still in the transcript is not repeated: only a dropped one is pinned (cap ~2,000 tokens, the
// newest first, so the person's latest standing instruction is the last to go).

import type { ModelMessage } from 'ai'
import { estimateTokens } from './compaction-tokens'

export const PIN_CAP_TOKENS = 2000
const MAX_ONE_CHARS = 1600

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()

function userTexts(messages: ReadonlyArray<ModelMessage>): string {
  const out: string[] = []
  for (const m of messages) {
    if (m.role !== 'user') continue
    if (typeof m.content === 'string') out.push(m.content)
    else for (const p of m.content) if (p.type === 'text') out.push(p.text)
  }
  return squash(out.join('\n'))
}

/** The person's messages that no longer appear in `messages`, as one block to put in the first user message ('' when none were dropped). */
export function droppedPersonBlock(messages: ReadonlyArray<ModelMessage>, personMessages: ReadonlyArray<string>, capTokens = PIN_CAP_TOKENS): string {
  const present = userTexts(messages)
  const missing: string[] = []
  for (const t of personMessages) {
    const s = squash(t)
    if (s && !present.includes(s)) missing.push(t.trim())
  }
  if (missing.length === 0) return ''
  const kept: string[] = []
  let used = 0
  // one long message cannot crowd out the short standing instructions: each is cut to ~400 tokens, then the newest fill the cap
  for (const full of [...missing].reverse()) {
    const t = full.length > MAX_ONE_CHARS ? `${full.slice(0, MAX_ONE_CHARS)} [...]` : full
    const cost = estimateTokens([{ role: 'user', content: t }])
    if (used + cost > capTokens) break
    kept.push(t)
    used += cost
  }
  kept.reverse()
  return `[The person's earlier messages in this chat, kept word for word because the conversation was shortened. What they asked, forbade or said to ask them about still applies:\n${kept.map((t, i) => `${i + 1}. ${t}`).join('\n')}]`
}

/** `messages` with the dropped messages of the person added to the first user message (unchanged when none were dropped). */
export function pinPersonMessages(messages: ModelMessage[], personMessages: ReadonlyArray<string> | undefined): ModelMessage[] {
  if (!personMessages || personMessages.length === 0) return messages
  const block = droppedPersonBlock(messages, personMessages)
  if (!block) return messages
  const first = messages.findIndex((m) => m.role === 'user')
  if (first < 0) return messages
  const m = messages[first] as Extract<ModelMessage, { role: 'user' }>
  const content = typeof m.content === 'string' ? [{ type: 'text' as const, text: m.content }] : [...m.content]
  return [...messages.slice(0, first), { ...m, content: [...content, { type: 'text' as const, text: block }] }, ...messages.slice(first + 1)]
}
