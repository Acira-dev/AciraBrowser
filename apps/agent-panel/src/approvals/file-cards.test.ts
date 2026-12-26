// SPDX-License-Identifier: AGPL-3.0-only
// Board #7 (Q-UX): a document save is never approved blind ("Download 1 file"): the card names the file and its kind.
import { describe, expect, it } from 'vitest'
import { renderApproval } from './templates'

const base = { tpl: 'approval.generic', origin: 'https://shop.example.test', actionClass: 'file_download' as const }

describe('file approval cards', () => {
  it('a create_file save names the file and its kind, titled "Save a file"', () => {
    const card = renderApproval({ ...base, values: { tool: 'create_file', kind: 'file_write', files: 'Laptop comparison.xlsx', fileCount: 1 } })
    expect(card.title).toBe('Save a file')
    expect(card.summary).toBe('Save "Laptop comparison.xlsx" (Excel spreadsheet)')
    expect(card.rows).toContainEqual({ label: 'Files', value: 'Laptop comparison.xlsx' })
  })

  it('two files of different kinds are both named, with no single kind', () => {
    const card = renderApproval({ ...base, values: { tool: 'create_file', files: 'Plan.docx, Plan.pdf', fileCount: 2 } })
    expect(card.summary).toBe('Save "Plan.docx", "Plan.pdf"')
  })

  it('a page download names the file when the runtime sends it, else falls back to the count', () => {
    expect(renderApproval({ ...base, values: { tool: 'click', files: 'invoice.pdf', fileCount: 1 } }).summary).toBe('Download invoice.pdf')
    expect(renderApproval({ ...base, values: { tool: 'click', fileCount: 2 } }).summary).toBe('Download 2 files')
  })
})
