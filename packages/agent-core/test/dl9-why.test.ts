// SPDX-License-Identifier: AGPL-3.0-only
// DL9: the sentence for a file Acira asks about is TRUE for its kind (the asking itself is unchanged).
import { describe, expect, it } from 'vitest'
import { downloadWhyTplOfName } from '../src/policy/download-facts'
import { SAY_EN as SAY } from '../src/say'

describe('DL9: the why-sentence of a download by its name', () => {
  it('programs, scripts, macro documents and containers keep the "can run or carry code" sentence', () => {
    for (const n of ['setup.exe', 'app.js', 'report.docm', 'disk.iso', 'x.dmg']) expect(downloadWhyTplOfName(n), n).toBe('approval.why.executable_download')
  })
  it('an archive has its own reason', () => { expect(downloadWhyTplOfName('a.zip')).toBe('approval.why.archive_download') })
  it('no extension: Acira says it could not tell', () => {
    for (const n of ['readme', 'download', 'file.', '']) expect(downloadWhyTplOfName(n), n).toBe('approval.why.unknown_kind_download')
    expect((SAY as Record<string, string>)['say.approval.why.unknown_kind_download']).toMatch(/could not tell what kind of file/)
  })
  it('a plain text file gets the plain reason, never the code sentence', () => {
    for (const n of ['notes.txt', 'data.csv', 'pic.png']) expect(downloadWhyTplOfName(n), n).toBe('why.default.file_download')
  })
})
