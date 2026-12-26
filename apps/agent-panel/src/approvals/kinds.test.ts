// SPDX-License-Identifier: AGPL-3.0-only
// R101 CLASSIFY2: the question says what it is. Each kind of control has its own plain title and one-line reason; an unknown kind keeps the class title.
import { describe, expect, it } from 'vitest'
import { kindTitle, kindWhy } from './kinds'
import { renderApproval } from './templates'

const CASES: Array<[kind: string, cls: string, title: string]> = [
  ['install', 'account_change', 'Install an app or extension?'],
  ['member', 'account_change', 'Add or remove a person?'],
  ['role', 'account_change', 'Change a role or permission?'],
  ['connect', 'oauth_consent', 'Connect an app or account?'],
  ['key', 'oauth_consent', 'Create an access key?'],
  ['upload', 'file_upload', 'Upload a file from this computer?'],
  ['pay', 'purchase', 'Pay or commit money?'],
  ['money', 'transfer', 'Move or trade money?'],
  ['code', 'post_public', 'Publish this change?'],
  ['wipe', 'delete', 'Erase this?'],
  ['unlink', 'account_change', 'Remove or disconnect this?'],
  ['security', 'account_change', 'Show a secret or change sign-in?'],
  ['grant', 'oauth_consent', 'Grant wide access?'],
  ['share', 'post_public', 'Create a shareable link?'],
]

describe('per-kind question titles', () => {
  for (const [kind, cls, title] of CASES) {
    it(`${kind} (${cls}) is titled "${title}" and has its own reason line`, () => {
      const r = renderApproval({ tpl: 'approval.click', actionClass: cls as never, values: { label: 'X', controlKind: kind }, origin: 'https://site.test' })
      expect(r.title).toBe(title.replace(/[?？؟]$/, ''))
      expect(kindTitle(kind)).toBe(title)
      expect(kindWhy(kind)).toMatch(/^Acira (always )?asks/)
    })
  }

  it('install used to read "Change account settings?": it no longer does', () => {
    const before = renderApproval({ tpl: 'approval.click', actionClass: 'account_change', values: { label: 'Install' }, origin: 'https://site.test' })
    const after = renderApproval({ tpl: 'approval.click', actionClass: 'account_change', values: { label: 'Install', controlKind: 'install' }, origin: 'https://site.test' })
    expect(before.title).toMatch(/account/i)
    expect(after.title).toBe('Install an app or extension')
  })

  it('a download with a known file name keeps its own title; without one the kind title is used', () => {
    const named = renderApproval({ tpl: 'approval.click', actionClass: 'file_download', values: { label: 'Download', controlKind: 'download', name: 'report.pdf' }, origin: 'https://site.test' })
    expect(named.title).toContain('report.pdf')
    const bare = renderApproval({ tpl: 'approval.click', actionClass: 'file_download', values: { label: 'Download', controlKind: 'download' }, origin: 'https://site.test' })
    expect(bare.title).toBe('Download a file')
    // a control NAMED "Download" is not a file name; a name with an ending shows its type
    const button = renderApproval({ tpl: 'approval.click', actionClass: 'file_download', values: { label: 'Download', controlKind: 'download', name: 'Download' }, origin: 'https://site.test' })
    expect(button.title).toBe('Download a file')
    expect(named.rows.find(r => r.label === 'Type')?.value).toBe('PDF')
  })

  it('an unknown or hostile kind falls back to the class title and never throws', () => {
    for (const k of ['__proto__', 'constructor', 'toString', 'nope', 42, undefined]) {
      expect(kindTitle(k)).toBeUndefined()
      expect(kindWhy(k)).toBeUndefined()
    }
    const r = renderApproval({ tpl: 'approval.click', actionClass: 'account_change', values: { label: 'Save', controlKind: 'constructor' }, origin: 'https://site.test' })
    expect(r.title).toMatch(/account/i)
  })
})
