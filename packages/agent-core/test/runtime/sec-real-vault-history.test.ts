// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-1 (real app, qwen3): after `fill_saved_login`, the NEXT turn of the run (a continuation, or any follow-up message in the chat)
// failed with "Type validation failed for messages[1].parts[3].input (fill_saved_login): passwordRef ... refs look like e12" and the run
// ended "Acira hit a problem it could not get past". Cause: the stored tool-call input is scrubbed for secrets, and the key name
// `passwordRef` (and every ref of a secret call: numberRef, codeRefs, ...) was hidden as "[hidden]", which no longer matches the tool's
// own input schema when the history is sent again. A ref (e12) is an element id from the snapshot, never a typed value: it is kept; any
// other value under such a key is still hidden.
import { describe, expect, it } from 'vitest'
import { HIDDEN, scrubInput, scrubMessages } from '../../src/runtime/secret-inputs'
import { createVaultTools } from '../../src/vault/tools'

const guard = { scrub: (t: string) => t.split('fixture-pass-123').join(HIDDEN) }

describe('SEC-REAL-1: vault tool refs survive the secret scrub of the stored history', () => {
  it('passwordRef / usernameRef / numberRef / codeRefs keep their snapshot ref, in an ordinary and in a secret call', () => {
    for (const secret of [false, true]) {
      const out = scrubInput({ tab: 't1', itemId: 'abc', usernameRef: 'e12', passwordRef: 'e13', numberRef: 'e4', codeRefs: ['e5', 'e6'] }, secret, guard) as Record<string, unknown>
      expect(out).toMatchObject({ usernameRef: 'e12', passwordRef: 'e13', numberRef: 'e4', codeRefs: ['e5', 'e6'] })
    }
  })

  it('a typed value under a ref-named key is still hidden (only the e<number> shape is a ref)', () => {
    const out = scrubInput({ passwordRef: 'fixture-pass-123', codeRefs: ['123456'], pinRef: 'hunter2' }, true, guard) as Record<string, unknown>
    expect(out.passwordRef).toBe(HIDDEN)
    expect(out.codeRefs).toEqual([HIDDEN])
    expect(out.pinRef).toBe(HIDDEN)
    expect(JSON.stringify(scrubInput({ password: 'e13', text: 'e13' }, true, guard))).not.toContain('e13') // not a ref key: hidden as before
  })

  it('the scrubbed stored fill_saved_login call still satisfies the tool schema (what the next turn sends again)', () => {
    const tool = createVaultTools().find((t) => t.name === 'fill_saved_login')!
    const input = { tab: 'tab-1', itemId: 'fec4627264b0c3a15fcb15e686cab1a3', usernameRef: 'e12', passwordRef: 'e13' }
    const msgs = scrubMessages([{ id: 'm1', role: 'assistant', parts: [{ type: 'tool-fill_saved_login', toolCallId: 'c1', state: 'output-available', input, output: {} } as never] }], new Set(['c1']), guard)
    const stored = (msgs[0].parts[0] as unknown as { input: unknown }).input
    expect(tool.inputSchema.safeParse(stored).success).toBe(true)
  })
})

describe('SEC-REAL-1 r2: the account name as the model was shown it', () => {
  it('"[A] Personal (home)" / "Work (granted: mail.test, read)" name the profile; anything else is unchanged', async () => {
    const { accountWanted } = await import('../../src/vault/tools')
    expect(accountWanted('Personal (home)')).toBe('personal')
    expect(accountWanted('[A] Personal (home)')).toBe('personal')
    expect(accountWanted('Work (granted: mail.test, read+interact)')).toBe('work')
    expect(accountWanted('bob@work.test')).toBe('bob@work.test')
  })
})
