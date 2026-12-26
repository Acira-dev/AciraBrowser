// SPDX-License-Identifier: AGPL-3.0-only
// D2: the printable HTML of a document spec (the PDF path). The shell prints it with Chromium's own PDF printer in a hidden, script-less,
// network-less window, so the file gets real fonts, selectable text, live links and a page-number footer. Everything that comes from the
// model is escaped; images are data: URIs; the page carries a CSP that allows no script and no network.

import { type Block, type DocumentSpec, type ImageMap, type ImageRefSpec, type TableSpec } from './spec'
import { chartSvg, esc } from './svgchart'
import { type Run, cellText, columnAlign, columnWeights, markdownToBlocks, parseInline, safeHttpUrl, stripInline, todayLabel } from './text'
import { type Palette, paletteFor } from './themes'

export interface PdfHtml {
  html: string
  title: string
  stats: Record<string, number>
  warnings: string[]
}

function runsHtml(text: string): string {
  return parseInline(text)
    .map((r: Run) => {
      let s = esc(r.text)
      if (r.code) s = `<code>${s}</code>`
      if (r.bold) s = `<strong>${s}</strong>`
      if (r.italic) s = `<em>${s}</em>`
      if (r.strike) s = `<s>${s}</s>`
      if (r.link) s = `<a href="${esc(r.link)}">${s}</a>`
      return s
    })
    .join('')
}

function listHtml(items: string[], ordered: boolean, levels?: number[]): string {
  const tag = ordered ? 'ol' : 'ul'
  let out = ''
  let depth = -1 // depth of the innermost open list; its last <li> is still open
  items.forEach((it, i) => {
    const level = Math.min(2, levels?.[i] ?? 0)
    if (depth === -1) {
      out += `<${tag}>`
      depth = 0
    } else if (level > depth) {
      out += `<${tag}>` // nested list inside the still-open <li>
      depth++
    } else {
      out += '</li>'
      while (depth > level) {
        out += `</${tag}></li>`
        depth--
      }
    }
    out += `<li>${runsHtml(it)}`
  })
  if (depth >= 0) {
    out += '</li>'
    while (depth > 0) {
      out += `</${tag}></li>`
      depth--
    }
    out += `</${tag}>`
  }
  return out
}

function tableHtml(t: TableSpec): string {
  const weights = columnWeights(t)
  const sum = weights.reduce((a, b) => a + b, 0)
  const cols = weights.map((w) => `<col style="width:${((w / sum) * 100).toFixed(1)}%">`).join('')
  const head = t.columns.map((c, i) => `<th class="${columnAlign(t, i)}">${runsHtml(c)}</th>`).join('')
  const body = t.rows
    .map((r) => `<tr>${t.columns.map((_c, i) => `<td class="${columnAlign(t, i)}">${runsHtml(typeof r[i] === 'string' ? (r[i] as string) : cellText(r[i]))}</td>`).join('')}</tr>`)
    .join('')
  return `<figure class="tbl">${t.caption ? `<figcaption>${runsHtml(t.caption)}</figcaption>` : ''}<table><colgroup>${cols}</colgroup><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>${t.note ? `<p class="note">${runsHtml(t.note)}</p>` : ''}</figure>`
}

function imageHtml(ref: ImageRefSpec, images: ImageMap, warnings: string[]): string {
  const img = ref.ref ? images[ref.ref] : undefined
  if (!img) {
    warnings.push('An image could not be included (it was not available).')
    return ''
  }
  const b64 = Buffer.from(img.data).toString('base64')
  return `<figure class="img"><img src="data:${img.mediaType};base64,${b64}" alt="${esc(ref.alt ?? ref.caption ?? 'Image')}" style="width:${ref.width ?? 80}%">${ref.caption ? `<figcaption>${runsHtml(ref.caption)}</figcaption>` : ''}</figure>`
}

function css(p: Palette): string {
  return `
:root{--primary:#${p.primary};--accent:#${p.accent};--tint:#${p.tint};--text:#${p.text};--muted:#${p.muted};--border:#${p.border}}
*{box-sizing:border-box}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;font-family:"Segoe UI",Calibri,Arial,sans-serif;font-size:10.5pt;line-height:1.5;color:var(--text)}
h1,h2,h3{color:var(--primary);line-height:1.25;break-after:avoid;margin:1.4em 0 .4em}
h1{font-size:17pt}h2{font-size:13.5pt}h3{font-size:11.5pt;color:var(--accent)}
.title{font-size:26pt;font-weight:700;color:var(--primary);line-height:1.15;margin:0 0 .2em}
.subtitle{font-size:13pt;color:var(--muted);margin:0 0 .4em}
.meta{font-size:10pt;color:var(--muted);margin:0 0 1.4em}
.cover{min-height:88vh;display:flex;flex-direction:column;justify-content:center;break-after:page}
.cover .title{font-size:34pt}
p{margin:0 0 .75em;orphans:3;widows:3}
a{color:#0563c1}
code{font-family:Consolas,"Courier New",monospace;font-size:9.5pt;background:#f0f2f5;padding:0 .2em;border-radius:2px}
pre{font-family:Consolas,"Courier New",monospace;font-size:9pt;background:#f0f2f5;padding:.6em .8em;border-radius:3px;white-space:pre-wrap;break-inside:avoid;margin:0 0 .9em}
ul,ol{margin:0 0 .9em;padding-left:1.4em}li{margin:.15em 0}li>ul,li>ol{margin:.15em 0 0}
blockquote{margin:.8em 0;padding:.1em 0 .1em 1em;border-left:3px solid var(--accent);font-style:italic;color:#3a4553;break-inside:avoid}
blockquote cite{display:block;font-size:9pt;color:var(--muted);font-style:normal;margin-top:.2em}
figure{margin:1em 0;break-inside:avoid}
figcaption{font-size:9.5pt;color:var(--muted);margin:.3em 0}
figure.tbl figcaption{font-weight:700;color:var(--primary);font-size:10pt;margin:0 0 .4em}
figure.img{text-align:center}figure.img img{max-width:100%;max-height:22cm}
figure.chart svg{max-width:100%}
table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:9.5pt;margin:0}
thead{display:table-header-group}tr{break-inside:avoid}
th{background:var(--primary);color:#fff;text-align:left;font-weight:700;padding:6px 8px;border:1px solid var(--border)}
td{padding:5px 8px;border:1px solid var(--border);vertical-align:middle;overflow-wrap:anywhere}
tbody tr:nth-child(even) td{background:var(--tint)}
.right{text-align:right}.center{text-align:center}.left{text-align:left}
p.note{font-size:8.5pt;color:var(--muted);font-style:italic;margin:.35em 0 0}
.toc{margin:0 0 1.2em}.toc b{display:block;color:var(--primary);margin-bottom:.3em}.toc div{margin:.1em 0}.toc .l2{padding-left:1.2em}
.sources{break-inside:avoid-page}.sources ol{list-style:none;padding:0}.sources li{padding-left:2.2em;text-indent:-2.2em;margin:.3em 0;font-size:9.5pt}
.pb{break-after:page}
`
}

export function renderPdfHtml(spec: DocumentSpec, opts: { images?: ImageMap; now?: number } = {}): PdfHtml {
  const p = paletteFor(spec.theme, spec.accent)
  const images = opts.images ?? {}
  const warnings: string[] = []
  const blocks: Block[] = spec.blocks && spec.blocks.length > 0 ? spec.blocks : markdownToBlocks(spec.markdown ?? '')
  const stats = { tables: 0, charts: 0, images: 0, headings: 0 }
  const body = blocks
    .map((b) => {
      switch (b.type) {
        case 'heading':
          stats.headings++
          return `<h${b.level}>${runsHtml(b.text)}</h${b.level}>`
        case 'paragraph':
          return `<p>${runsHtml(b.text)}</p>`
        case 'list':
          return listHtml(b.items, !!b.ordered, b.levels)
        case 'table':
          stats.tables++
          return tableHtml(b.table)
        case 'chart':
          stats.charts++
          return `<figure class="chart">${chartSvg(b.chart, p)}${b.chart.caption ? `<figcaption>${runsHtml(b.chart.caption)}</figcaption>` : ''}</figure>`
        case 'image': {
          const h = imageHtml(b.image, images, warnings)
          if (h) stats.images++
          return h
        }
        case 'quote':
          return `<blockquote>${runsHtml(b.text)}${b.source ? `<cite>${runsHtml(b.source)}</cite>` : ''}</blockquote>`
        case 'code':
          return `<pre>${esc(b.text)}</pre>`
        case 'page_break':
          return '<div class="pb"></div>'
      }
    })
    .join('\n')
  const title = stripInline(spec.title)
  const meta = [spec.author, spec.date ?? todayLabel(opts.now)].filter(Boolean).map((x) => esc(x as string)).join(' &middot; ')
  const titleBlock = `<header class="${spec.cover ? 'cover' : ''}"><h1 class="title">${esc(title)}</h1>${spec.subtitle ? `<p class="subtitle">${runsHtml(spec.subtitle)}</p>` : ''}<p class="meta">${meta}</p></header>`
  const heads = blocks.filter((b): b is Extract<Block, { type: 'heading' }> => b.type === 'heading' && b.level <= 2)
  const toc = spec.contents && heads.length >= 3 ? `<div class="toc"><b>Contents</b>${heads.map((h) => `<div class="l${h.level}">${esc(stripInline(h.text))}</div>`).join('')}</div>` : ''
  const sources =
    spec.sources && spec.sources.length > 0
      ? `<section class="sources"><h1>Sources</h1><ol>${spec.sources
          .map((s, i) => {
            const url = safeHttpUrl(s.url)
            return `<li>[${i + 1}] ${esc(stripInline(s.title))}${s.accessed ? ` (accessed ${esc(s.accessed)})` : ''}${url ? ` <a href="${esc(url)}">${esc(url)}</a>` : ''}</li>`
          })
          .join('')}</ol></section>`
      : ''
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${esc(title)}</title><style>${css(p)}</style></head><body>${titleBlock}${toc}${body}${sources}</body></html>`
  return { html, title, stats, warnings }
}
