// SPDX-License-Identifier: AGPL-3.0-only
// The one shared policy service of this Acira (managed-entry.ts): a strict policy that is deleted switches the agent off, and the agent's shutdown disposes that service. Whoever asks next must not be told "no policy".
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { managedAgentAllowed, managedStatus, sharedManaged } from '../../src/enterprise/managed-entry'

const env = { a: process.env.ACIRA_BROWSER_TEST_DATA, b: process.env.ACIRA_MANAGED_POLICY_DIR }
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-entry-'))
afterEach(() => {
  sharedManaged().dispose()
  for (const [k, v] of [['ACIRA_BROWSER_TEST_DATA', env.a], ['ACIRA_MANAGED_POLICY_DIR', env.b]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v
  fs.rmSync(root, { recursive: true, force: true })
})

describe('the shared policy service', () => {
  it('deleted strict policy: off, still off after its service went with the agent, on again once the file is back, with and without a service', () => {
    const file = path.join(root, 'managed-policy.json'), write = () => fs.writeFileSync(file, JSON.stringify({ version: 1, strict: true, mode: { ceiling: 'read_only' } }))
    process.env.ACIRA_BROWSER_TEST_DATA = root; process.env.ACIRA_MANAGED_POLICY_DIR = root
    write()
    const s = sharedManaged({ watch: false })
    expect(managedAgentAllowed()).toBe(true)
    fs.rmSync(file); s.reload()
    expect(managedAgentAllowed()).toBe(false)
    s.dispose()
    expect(managedAgentAllowed()).toBe(false)
    expect(managedStatus().reason).toBe('missing')
    const kept = sharedManaged({ watch: false }) // the watch that stays while the agent is off; it hears nothing here
    expect(kept.agentAllowed()).toBe(false)
    write()
    expect(managedAgentAllowed()).toBe(true)
    kept.dispose()
    expect(managedAgentAllowed()).toBe(true)
  })
})
