// SPDX-License-Identifier: AGPL-3.0-only
// ENT3: the size at which the audit export folder starts a new file. The policy's megabytes are the only cap a person or an organisation can set; a TEST profile (ACIRA_BROWSER_TEST_DATA) may lower it so the
// real-app journey can watch a rotation without writing a megabyte.
import { describe, expect, it } from 'vitest'
import { fileCapBytes } from '../../src/enterprise'

describe('the export file size cap', () => {
  it('is the policy\'s megabytes', () => {
    expect(fileCapBytes(20, {})).toBe(20 * 1024 * 1024)
    expect(fileCapBytes(1, {})).toBe(1024 * 1024)
  })
  it('a variable alone (no test profile) changes nothing: a person cannot make the files tiny', () => {
    expect(fileCapBytes(20, { ACIRA_AUDIT_MAX_FILE_BYTES: '5000' })).toBe(20 * 1024 * 1024)
  })
  it('a test profile may lower it, but not below 4 KB', () => {
    expect(fileCapBytes(20, { ACIRA_BROWSER_TEST_DATA: 'x', ACIRA_AUDIT_MAX_FILE_BYTES: '16000' })).toBe(16000)
    expect(fileCapBytes(20, { ACIRA_BROWSER_TEST_DATA: 'x', ACIRA_AUDIT_MAX_FILE_BYTES: '100' })).toBe(20 * 1024 * 1024)
    expect(fileCapBytes(20, { ACIRA_BROWSER_TEST_DATA: 'x', ACIRA_AUDIT_MAX_FILE_BYTES: 'nope' })).toBe(20 * 1024 * 1024)
  })
})
