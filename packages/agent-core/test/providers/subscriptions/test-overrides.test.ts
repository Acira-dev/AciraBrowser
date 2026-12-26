// SPDX-License-Identifier: AGPL-3.0-only
// The QA-only mock-server override is inert outside an isolated, unpackaged test run and only accepts loopback addresses.
import { describe, expect, it } from 'vitest'
import { subscriptionTestOverrides } from '../../../src/providers/subscriptions/test-overrides'

const EP = JSON.stringify({ chatgpt: { authorize: 'http://127.0.0.1:5123/a', token: 'https://evil.example/t', api: 'http://localhost:5123/v1' }, nope: { api: 'http://127.0.0.1:1/x' } })
const PORTS = JSON.stringify({ chatgpt: [0, 1455, -1, 'x'], copilot: 'bad' })
const DATA = process.platform === 'win32' ? 'C:\\repo\\.scratch\\.runtime\\profiles\\p1' : '/repo/.scratch/.runtime/profiles/p1'

describe('subscriptionTestOverrides', () => {
  it('applies loopback endpoints and ports in an isolated unpackaged test run', () => {
    const o = subscriptionTestOverrides({ ACIRA_AGENT_TEST: '1', ACIRA_BROWSER_TEST_DATA: DATA, ACIRA_TEST_SUBSCRIPTION_ENDPOINTS: EP, ACIRA_TEST_SUBSCRIPTION_PORTS: PORTS }, { unpackaged: true })
    expect(o.endpoints).toEqual({ chatgpt: { authorize: 'http://127.0.0.1:5123/a', api: 'http://localhost:5123/v1' } })
    expect(o.callbackPorts).toEqual({ chatgpt: [0, 1455] })
  })

  it('is inert without ACIRA_AGENT_TEST=1, without a .scratch profile, or in a packaged build', () => {
    const env = { ACIRA_BROWSER_TEST_DATA: DATA, ACIRA_TEST_SUBSCRIPTION_ENDPOINTS: EP }
    expect(subscriptionTestOverrides(env, { unpackaged: true })).toEqual({})
    expect(subscriptionTestOverrides({ ...env, ACIRA_AGENT_TEST: '1', ACIRA_BROWSER_TEST_DATA: process.platform === 'win32' ? 'C:\\Users\\me\\AppData' : '/home/me/data' }, { unpackaged: true })).toEqual({})
    expect(subscriptionTestOverrides({ ...env, ACIRA_AGENT_TEST: '1' }, { unpackaged: false })).toEqual({})
  })
})
