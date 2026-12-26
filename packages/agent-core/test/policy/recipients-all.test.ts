// SPDX-License-Identifier: AGPL-3.0-only
// Everyone a message reaches is compared with the person's words, however long the list is.
import { describe, expect, it } from 'vitest'
import type { ActionFacts, PolicyInput } from '../../src/contracts'
import type { Classification } from '../../src/policy/classify'
import { ASK_RECIPIENT_ID, p2Ask } from '../../src/policy/p2'
import { recipientsOf } from '../../src/policy/recipients'

const NAMED = Array.from({ length: 30 }, (_, i) => `colleague${i}@team.test`)
const STRANGER = 'mallory@elsewhere.test'
const send: Classification = { actionClass: 'send_message', tier: 3, why: 'test', flags: {} }

const facts = (to: string[]): ActionFacts => ({
  tool: 'google__gmail_send',
  kind: 'connector',
  effect: 'write',
  origin: 'mcp:google',
  connector: { server: 'google', tool: 'gmail_send', readOnlyHint: false, args: JSON.stringify({ to }), argValues: to, schemaHash: 'h' },
})
const input = (f: ActionFacts): PolicyInput => ({ facts: f, userMessages: [`Send the notes to ${NAMED.join(', ')}`] }) as unknown as PolicyInput

describe('a long recipient list', () => {
  it('names every recipient', () => {
    expect(recipientsOf(facts([...NAMED, STRANGER]))).toEqual([...NAMED, STRANGER])
  })

  it('asks about a recipient past the 20th that the person did not name', () => {
    expect(p2Ask(send, input(facts([...NAMED, STRANGER])))).toMatchObject({ id: ASK_RECIPIENT_ID, facts: { recipient: STRANGER } })
  })

  it('asks nothing when the person named all of them', () => {
    expect(p2Ask(send, input(facts(NAMED)))).toBeUndefined()
  })
})
