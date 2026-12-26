// Generates the PDF fixtures used by the tools tests and the Electron harness (no dependencies; plain PDF 1.4 with correct xref offsets).
//   node packages/agent-core/test/fixtures/make-pdfs.mjs
// Writes paper.pdf (3 pages of text, Title "Acira Fixture Paper") and scanned.pdf (1 page with only a drawn rectangle: no text layer).
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

const esc = (s) => s.replace(/[\\()]/g, '\\$&')

/** pages: array of arrays of text lines (an empty array = a page that only draws a rectangle). */
export function buildPdf(pages, title) {
  const objs = []
  const add = (body) => {
    objs.push(body)
    return objs.length
  }
  const catalog = add('') // 1 (filled below)
  const pagesObj = add('') // 2
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') // 3
  const info = add(`<< /Title (${esc(title)}) /Producer (acira fixture) >>`) // 4
  const kids = []
  for (const lines of pages) {
    const stream = lines.length
      ? `BT /F1 14 Tf 72 720 Td 18 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`
      : '0.8 g 72 500 300 200 re f'
    const content = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`)
    const page = add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`)
    kids.push(`${page} 0 R`)
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`
  let out = '%PDF-1.4\n'
  const offsets = []
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out))
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = Buffer.byteLength(out)
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(
    path.join(here, 'paper.pdf'),
    buildPdf(
      [
        ['Acira Fixture Paper', 'Abstract: The quick brown fox jumps over the lazy dog.', 'Keywords: browser, agent, pdf.'],
        ['Section 2: Results', 'The measured value is 42.7 percent.', 'Second paragraph of results.'],
        ['Section 3: Conclusion', 'Acira reads PDFs.', 'The secret marker is PAGE-THREE-MARKER.'],
      ],
      'Acira Fixture Paper',
    ),
  )
  writeFileSync(path.join(here, 'scanned.pdf'), buildPdf([[]], 'Scanned Fixture'))
  console.log('wrote paper.pdf and scanned.pdf')
}
