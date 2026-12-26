// SPDX-License-Identifier: AGPL-3.0-only
// D2: the long, per-format guidance for building a file spec. It is NOT part of the tool schema (that would cost thousands of tokens on every
// step): the model reads it on demand through file_spec_help(format), and a spec that fails validation gets the matching section back in
// the error text, so one retry is enough.

import type { DocFormat } from './spec'

export const FILE_FORMATS = ['docx', 'pptx', 'xlsx', 'pdf', 'csv', 'tsv', 'md'] as const
export type FileFormat = (typeof FILE_FORMATS)[number]

const CHART = '{type:"column"|"bar"|"line"|"area"|"pie"|"doughnut"|"stacked_column", title?, categories:["A","B"], series:[{name:"Series", values:[1,2]}], unit?:"$"|"%"|"h"}'
const TABLE = '{columns:["Name","Price"], rows:[["Aero",1299],["Dune",1499]]}'
const IMAGE = '{tab?:"<tab id of a tab you may use: a fresh screenshot>" | file?:"<absolute path of an attached image>"}'
const SOURCES = 'sources:[{title:"Page title", url:"https://..."}] (cite them in the text as [1], [2])'
const DESIGN = 'theme?:"ocean"|"forest"|"graphite"|"berry"|"sunset"|"slate" (default ocean)'

const DOC = `docx / pdf: top-level "title" names the document (plain words, no trailing period). spec = ONE of:
- markdown: "## Summary\\n\\nConclusion first.\\n\\n| Laptop | Price |\\n| --- | ---: |\\n| Aero | 1299 |\\n\\n- bullet\\n1. step\\n> quote\\n**bold** *italic* [link](https://...)" (# / ## / ### headings; do not repeat the title as a heading; page break: a line with <!-- pagebreak -->)
- blocks: [{type:"heading",level:1|2|3,text}, {type:"paragraph",text}, {type:"list",items:[..],ordered?}, {type:"table",table:${TABLE}}, {type:"chart",chart:${CHART}}, {type:"image",image:${IMAGE}}, {type:"quote",text}, {type:"code",text}, {type:"page_break"}]  (charts and images need blocks; a docx chart is a native Word chart)
Also in spec: ${SOURCES}, subtitle?, ${DESIGN}, page?:"letter"|"a4", cover? (a separate title page).
Limits: 600 rows per table, 400 blocks. Lead with the conclusion; a table only to compare items across the same attributes; every external fact cited.`

const PPTX = `pptx: top-level "title" is the deck title; a title slide is added from title + subtitle. spec.slides (1-40), one message per slide, a title that names the point (no trailing period), at most about 5 short bullets (a longer list continues on the next slide):
- {layout:"bullets",title,bullets:[..],image?:${IMAGE}}
- {layout:"two_column",title,left:{heading?,bullets:[..]},right:{heading?,bullets:[..]}}
- {layout:"chart",title,chart:${CHART},takeaway?:"one sentence"}   (native, editable chart)
- {layout:"table",title,table:${TABLE},takeaway?}   (a long table splits across slides)
- {layout:"big_numbers",title,stats:[{value:"$849",label:"Lowest price"}]}   (1-4 stats)
- {layout:"cards",title,cards:[{heading,text}]}   (2-4 cards: options, pillars, steps)
- {layout:"image",title,image:${IMAGE}}, {layout:"section",title}, {layout:"closing",title,bullets?:["next step", ..]}
Every slide may carry notes (speaker notes) and source (one visible footnote, "Source: ..."). Also in spec: subtitle?, ${DESIGN}.
Structure: summary first, then the evidence (a chart or table whenever a slide is about numbers), then the recommendation / next steps.`

const XLSX = `xlsx: top-level "title" names the workbook. spec.sheets (1-16), one sheet per table:
{name:"Laptops", columns:[{header:"Price", type:"currency", currency:"USD", total?:"sum"|"average"|"min"|"max"|"count"}, ...], rows:[["Aero",1299,...]], notes?:["Prices on 16 Nov 2026"]}  (the header row is frozen and filtered for you)
- column types: text, number, integer, currency (+ currency code), percent (a fraction: 0.15 shows 15%), date ("2026-11-16"), datetime, url. Numbers must be real numbers (1299.99), never "$1,299.99" or "1,299".
- cells: text | number | true/false | null | {formula:"=B{row}*C{row}"} | {text:"Page", url:"https://..."}.
- Row 1 is the header, data starts on row 2; {row} in a formula becomes that row's own number; a column "total" adds a totals row with a real formula (=SUM(B2:B6)).
- Formulas may use the usual functions (SUM AVERAGE MIN MAX COUNT IF IFERROR ROUND SUMIF SUMIFS COUNTIF INDEX MATCH VLOOKUP AND OR TEXT DATE ...) and other sheets (=SUM(Laptops!B2:B6)); never type a computed number. Links to other files and web functions are refused.
- ${SOURCES.replace('sources:', 'spec.sources: ')} adds a Sources sheet. Also in spec: ${DESIGN}.
Limits: 20000 rows per sheet, 60 columns.`

const TABLE_EXPORT = `csv / tsv / md: top-level "title" (used as the heading of an md file and in the file name). spec = {columns:["Name","Price"], rows:[["Aero",1299]]} (up to 50000 rows). csv opens in Excel (UTF-8, formulas neutralised); md is a Markdown pipe table. Use xlsx instead when the user wants a formatted workbook.`

export const HELP: Record<FileFormat, string> = { docx: DOC, pdf: DOC, pptx: PPTX, xlsx: XLSX, csv: TABLE_EXPORT, tsv: TABLE_EXPORT, md: TABLE_EXPORT }

/** The section for a format (long form: file_spec_help; the same text rides along with a validation error). */
export function specHelp(format: DocFormat | FileFormat): string {
  return HELP[format as FileFormat] ?? HELP.docx
}
