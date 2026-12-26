// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { Composer, type ComposerProps } from './Composer'
import { MAX_FILES, formatSize, looksLike, mediaTypeOf, readFiles, safeName, sendFileOf, toFileParts, type PendingFile } from './attachments'

const bytes = (...b: number[]) => new Uint8Array(b)
const pdf = (name = 'report.pdf') => new File([bytes(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34)], name, { type: 'application/pdf' })
const png = (name = 'shot.png') => new File([bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)], name, { type: 'image/png' })
const csv = (name = 'prices.csv', body = 'a,b\n1,2\n') => new File([body], name, { type: '' })

describe('attachment rules', () => {
  it('maps by extension first (Windows gives CSV an empty type) and refuses anything else, SVG included', () => {
    expect(mediaTypeOf('x.CSV', '')).toBe('text/csv')
    expect(mediaTypeOf('x.jpeg', 'application/octet-stream')).toBe('image/jpeg')
    expect(mediaTypeOf('x.svg', 'image/svg+xml')).toBeUndefined()
    expect(mediaTypeOf('x.exe', 'application/x-msdownload')).toBeUndefined()
    expect(mediaTypeOf('noext', 'text/plain')).toBe('text/plain')
  })

  it('Markdown, JSON and TSV are text; HTML, scripts and programs are still refused', async () => {
    expect(mediaTypeOf('a.MD', '')).toBe('text/markdown')
    expect(mediaTypeOf('a.markdown', '')).toBe('text/markdown')
    expect(mediaTypeOf('a.json', '')).toBe('application/json')
    expect(mediaTypeOf('a.tsv', '')).toBe('text/tab-separated-values')
    expect(mediaTypeOf('x', 'text/markdown')).toBe('text/markdown')
    for (const n of ['a.html', 'a.htm', 'a.js', 'a.exe', 'a.svg', 'a.sh']) expect(mediaTypeOf(n, '')).toBeUndefined()
    expect(mediaTypeOf('a.html', 'text/html')).toBeUndefined()
    const { added, errors } = await readFiles([
      new File(['# T\n'], 'n.md'), new File(['{"a":1}'], 'd.json'), new File(['a\tb\n'], 't.tsv'),
      new File(['<p>x</p>'], 'p.html', { type: 'text/html' }), new File(['alert(1)'], 's.js', { type: 'text/javascript' }), new File(['MZ'], 'run.exe'),
      new File(['\u0000bin'], 'bad.md'),
    ], [])
    expect(added.map(f => [f.name, f.mediaType])).toEqual([['n.md', 'text/markdown'], ['d.json', 'application/json'], ['t.tsv', 'text/tab-separated-values']])
    expect(added[0]!.dataUrl).toMatch(/^data:text\/markdown;base64,/)
    expect(errors).toHaveLength(4)
    expect(errors.slice(0, 3).every(e => /is not a type Acira can read\. Attach .*Markdown files\.$/.test(e))).toBe(true)
    expect(errors[3]).toBe('“bad.md” does not look like a text file.')
  })

  it('the first bytes must match what the name claims', () => {
    expect(looksLike('application/pdf', bytes(0x25, 0x50, 0x44, 0x46))).toBe(true)
    expect(looksLike('application/pdf', bytes(0x4d, 0x5a))).toBe(false)
    expect(looksLike('image/png', bytes(0x89, 0x50, 0x4e, 0x47))).toBe(true)
    expect(looksLike('image/jpeg', bytes(0xff, 0xd8, 0xff))).toBe(true)
    expect(looksLike('text/plain', bytes(0x68, 0x69))).toBe(true)
    expect(looksLike('text/csv', bytes(0x68, 0x00, 0x69))).toBe(false)
  })

  it('names are plain: no path, no bidi/invisible characters, short', () => {
    expect(safeName('C:\\Users\\me\\Docs\\invoice\u202Efdp.exe')).toBe('invoicefdp.exe')
    expect(safeName('a'.repeat(200) + '.pdf').length).toBeLessThan(90)
    expect(safeName('   ')).toBe('file')
    expect(formatSize(1536)).toBe('2 KB')
    expect(formatSize(3 * 1024 * 1024)).toBe('3.0 MB')
  })

  it('reads good files into data: URLs and says plainly what it cannot attach', async () => {
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.pdf', { type: 'application/pdf' })
    const fake = new File(['MZ not a pdf'], 'invoice.pdf', { type: 'application/pdf' })
    const { added, errors } = await readFiles([pdf(), csv(), png(), new File(['x'], 'run.exe'), new File([], 'empty.txt'), big, fake], [])
    expect(added.map(f => [f.name, f.mediaType])).toEqual([['report.pdf', 'application/pdf'], ['prices.csv', 'text/csv'], ['shot.png', 'image/png']])
    expect(added[1]!.dataUrl).toMatch(/^data:text\/csv;base64,/)
    expect(errors).toEqual([
      '“run.exe” is not a type Acira can read. Attach PDFs, Word, Excel, PowerPoint, images, CSV, JSON, text or Markdown files.',
      '“empty.txt” is empty.',
      '“big.pdf” is over 10.0 MB.',
      '“invoice.pdf” does not look like a PDF.',
    ])
  })

  it('accepts Word, Excel and PowerPoint files (zip containers) and refuses a fake one with the right words', async () => {
    const zip = (name: string) => new File([bytes(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00)], name, { type: '' })
    expect(mediaTypeOf('a.DOCX', '')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect(mediaTypeOf('a.xlsx', '')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(mediaTypeOf('a.pptx', '')).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    expect(mediaTypeOf('a.doc', 'application/msword')).toBeUndefined() // the old binary formats are not read
    const fake = new File(['plain text, not a zip'], 'report.docx', { type: '' })
    const { added, errors } = await readFiles([zip('report.docx'), zip('prices.xlsx'), zip('deck.pptx'), fake, new File(['x'], 'old.xls')], [])
    expect(added.map(f => f.name)).toEqual(['report.docx', 'prices.xlsx', 'deck.pptx'])
    expect(added[0]!.dataUrl).toMatch(/^data:application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document;base64,/)
    expect(errors[0]).toBe('“report.docx” does not look like a Word file.')
    expect(errors[1]).toMatch(/“old.xls” is not a type Acira can read/)
  })

  it('caps the count and the total size, and skips a duplicate', async () => {
    const files = Array.from({ length: MAX_FILES + 2 }, (_, i) => csv(`f${i}.csv`, `x${i}\n`))
    const first = await readFiles(files, [])
    expect(first.added).toHaveLength(MAX_FILES)
    expect(first.errors).toEqual([`You can attach up to ${MAX_FILES} files to a message.`])
    const again = await readFiles([csv('f0.csv', 'x0\n')], first.added.slice(0, 1))
    expect(again.added).toHaveLength(0)
    expect(again.errors).toHaveLength(0)
    const huge = (n: string) => new File([new Uint8Array(9 * 1024 * 1024).fill(65)], n, { type: 'text/plain' })
    const tot = await readFiles([huge('a.txt'), huge('b.txt'), huge('c.txt')], [])
    expect(tot.added).toHaveLength(2)
    expect(tot.errors[0]).toMatch(/add up to more than 20.0 MB/)
  })

  it('turns pending files into AI SDK file parts and back into the send payload (base64, no prefix)', async () => {
    const { added } = await readFiles([csv('t.csv', 'hello')], [])
    const parts = toFileParts(added)
    expect(parts[0]).toMatchObject({ type: 'file', mediaType: 'text/csv', filename: 't.csv' })
    expect(sendFileOf(parts[0]!)).toEqual({ name: 't.csv', mediaType: 'text/csv', size: 5, data: btoa('hello') })
    expect(sendFileOf({ mediaType: 'text/csv', filename: 'x', url: 'https://evil.example/x.csv' })).toBeUndefined()
  })
})

function Harness(props: Partial<ComposerProps>) {
  const [value, setValue] = useState('')
  return (
    <Composer
      value={value} onChange={setValue} busy={false} onSubmit={() => undefined} onStop={() => undefined}
      tabs={[]} attached={[]} onToggleTab={() => undefined} skills={[]} onPickSkill={() => undefined}
      onClearTag={() => undefined} onClearSkill={() => undefined} {...props}
    />
  )
}
const pending = (name: string): PendingFile => ({ id: name, name, mediaType: 'text/csv', size: 2048, dataUrl: 'data:text/csv;base64,AA==' })

describe('composer attachments', () => {
  const plus = () => fireEvent.click(screen.getByRole('button', { name: /Add files/ }))
  it('offers no file unless the dock can take files', () => {
    render(<Harness />); plus()
    expect(screen.queryByText('Add a file')).toBeNull()
  })

  it('+ then Add a file opens the picker restricted to the allowed types and hands the files on', () => {
    const onAddFiles = vi.fn()
    render(<Harness onAddFiles={onAddFiles} onRemoveFile={() => undefined} />); plus()
    expect(screen.getByText('Add a file')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Attach files' })).toHaveAttribute('title', 'Attach PDFs, Word, Excel, PowerPoint, images, CSV, JSON, text or Markdown files')
    const input = screen.getByTestId('file-input') as HTMLInputElement
    expect(input.accept).toBe('.pdf,.png,.jpg,.jpeg,.gif,.webp,.csv,.txt,.md,.markdown,.json,.tsv,.docx,.xlsx,.pptx')
    const f = csv()
    fireEvent.change(input, { target: { files: [f] } })
    expect(onAddFiles).toHaveBeenCalledWith([f])
  })

  it('pasting a file attaches it instead of pasting text; pasting text is untouched', () => {
    const onAddFiles = vi.fn()
    render(<Harness onAddFiles={onAddFiles} onRemoveFile={() => undefined} />)
    const f = png()
    fireEvent.paste(screen.getByLabelText('Message to Acira'), { clipboardData: { files: [f], getData: () => '' } })
    expect(onAddFiles).toHaveBeenCalledWith([f])
    onAddFiles.mockClear()
    fireEvent.paste(screen.getByLabelText('Message to Acira'), { clipboardData: { files: [], getData: () => 'text' } })
    expect(onAddFiles).not.toHaveBeenCalled()
  })

  it('pasting a .md file attaches it', () => {
    const onAddFiles = vi.fn()
    render(<Harness onAddFiles={onAddFiles} onRemoveFile={() => undefined} />)
    const f = new File(['# Hi'], 'notes.md')
    fireEvent.paste(screen.getByLabelText('Message to Acira'), { clipboardData: { files: [f], getData: () => '' } })
    expect(onAddFiles).toHaveBeenCalledWith([f])
  })

  it('lists pending files with a remove button and changes the placeholder', () => {
    const onRemoveFile = vi.fn()
    render(<Harness onAddFiles={() => undefined} onRemoveFile={onRemoveFile} files={[pending('prices.csv'), pending('shot.png')]} />)
    const list = screen.getByRole('list', { name: 'Attached files' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(within(list).getByText('prices.csv')).toBeInTheDocument()
    expect((screen.getByLabelText('Message to Acira') as HTMLTextAreaElement).placeholder).toBe('Say what to do with the attached file…')
    fireEvent.click(within(list).getByRole('button', { name: 'Remove shot.png' }))
    expect(onRemoveFile).toHaveBeenCalledWith('shot.png')
  })

  it('shows the drop hint while a file is dragged over the panel', () => {
    render(<Harness onAddFiles={() => undefined} onRemoveFile={() => undefined} dropping />)
    expect(screen.getByRole('status')).toHaveTextContent('Drop to attach (PDFs, Word, Excel, PowerPoint, images, CSV, JSON, text or Markdown files)')
  })

  it('file names render as plain text (never markup)', async () => {
    const { added } = await readFiles([new File(['x'], '<img src=x onerror=alert(1)>.txt', { type: 'text/plain' })], [])
    const { container } = render(<Harness onAddFiles={() => undefined} onRemoveFile={() => undefined} files={added} />)
    expect(container.querySelector('img')).toBeNull()
    await waitFor(() => expect(container.textContent).toContain('<img src=x onerror=alert(1)>.txt'))
  })
})
