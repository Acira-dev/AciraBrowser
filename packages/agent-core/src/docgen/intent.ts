// SPDX-License-Identifier: AGPL-3.0-only
// D2: "does this run want a file?". The file tools cost thousands of tokens of schema on every step, so they are offered only on file intent:
// the person's own words name a document / spreadsheet / deck / PDF / export (or ask for a report), or they attached a file. Otherwise the
// tools are not in the model's list at all (and the system prompt does not mention them). Pure and cheap: run on every turn.

import type { FileFormat } from './help'

/** English plus the common words of the languages the lexicons cover. A word list, not a model: deterministic and testable. */
const MAKE =
  /\b((?:ms|microsoft)\s+word|word\s+(?:docs?|documents?|files?|reports?)|(?:in|into|as)\s+word|docx?|excel|xlsx?|spreadsheets?|worksheets?|power\s?point|pptx?|slides?|slideshow|decks?|presentations?|pdfs?|csv|reports?|documents?|memos?|whitepapers?|handouts?|exports?|save\s+(?:it\s+|this\s+|that\s+|them\s+)?as|download\s+(?:it\s+|this\s+|that\s+)?as|comparison\s+(?:table|sheet|chart)|tableur|feuille\s+de\s+calcul|diaporama|pr[ée]sentation|rapport|informe|hoja\s+de\s+c[aá]lculo|presentaci[oó]n|tabelle|bericht|pr[aä]sentation|relat[oó]rio|planilha|apresenta[cç][aã]o)\b/i

export interface FileIntent {
  /** Offer create_file / file_spec_help: the person asked for a document, sheet, deck, PDF, export. */
  make: boolean
  /** Offer read_file: the person attached a file (or asked for one). */
  read: boolean
  /** Which files they asked for, in the order they named them ("a spreadsheet and a deck" -> xlsx, pptx). Empty when only the loose words matched. */
  formats: FileFormat[]
  /** "a 5-slide deck": how many slides they asked for (set only when they gave a number). */
  slides?: number
}

const FORMAT_WORDS: Array<[FileFormat, RegExp]> = [
  ['xlsx', /\b(?:spreadsheets?|excel|xlsx?|worksheets?|workbooks?|tableur|feuille\s+de\s+calcul|hoja\s+de\s+c[aá]lculo|tabelle|planilha)\b/i],
  ['pptx', /\b(?:decks?|slides?|slideshow|power\s?point|pptx?|presentations?|diaporama|pr[eé]sentation|presentaci[oó]n|pr[aä]sentation|apresenta[cç][aã]o)\b/i],
  ['pdf', /\bpdfs?\b/i],
  ['csv', /\bcsv\b/i],
  ['docx', /\b(?:(?:ms|microsoft)\s+word|word\s+(?:docs?|documents?|files?|reports?)|(?:in|into|as)\s+word|docx?|reports?|documents?|memos?|whitepapers?|handouts?|rapport|informe|bericht|relat[oó]rio)\b/i],
]

/** The files named in the person's words, in the order they appear. */
export function requestedFormats(texts: readonly string[]): FileFormat[] {
  const joined = texts.filter((t) => typeof t === 'string').join('\n')
  const found: Array<{ format: FileFormat; at: number }> = []
  for (const [format, re] of FORMAT_WORDS) {
    const m = re.exec(joined)
    if (m) found.push({ format, at: m.index })
  }
  // "a PDF report" is a PDF: the loose word "report" does not add a Word file next to it
  const hasPdf = found.some((f) => f.format === 'pdf')
  const explicitWord = /\b(?:word|docx?)\b/i.test(joined)
  return found
    .filter((f) => !(hasPdf && f.format === 'docx' && !explicitWord))
    .sort((a, b) => a.at - b.at)
    .map((f) => f.format)
}

const NUMBER_WORDS: Record<string, number> = { three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 }

/** "a 5-slide deck", "5 slides", "five slides": the slide count the person named (3 to 30), the last one named. */
export function requestedSlideCount(texts: readonly string[]): number | undefined {
  const joined = texts.filter((t) => typeof t === 'string').join('\n')
  let found: number | undefined
  for (const m of joined.matchAll(/\b(\d{1,2}|three|four|five|six|seven|eight|nine|ten|twelve)[\s-]*(?:slides?|slide[\s-]?deck)\b/gi)) {
    const raw = String(m[1]).toLowerCase()
    const n = /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw]
    if (n !== undefined && n >= 3 && n <= 30) found = n
  }
  return found
}

/**
 * OFFICE-A cause 1: "create a Google Doc" / "in my Google Sheet" name a file that lives in the browser (docs.google.com), not a Word / Excel file on disk. The loose words
 * (doc, document, sheet, spreadsheet, slides, report, deck) of a message that names a Google app never offer the file tools; the explicit file words (Word, docx, Excel, xlsx,
 * PowerPoint, pptx, PDF, CSV, export, download as, save as) still do. Pure and cheap, like the rest of this file.
 */
const GOOGLE_APP =
  /\b(?:google\s+(?:docs?|sheets?|slides?|forms?|drive|spreadsheets?|documents?|presentations?)|g\s?docs?|g\s?sheets?|g\s?slides?|docs\.google\.com|sheets\.google\.com|slides\.google\.com|drive\.google\.com)\b/gi
const EXPLICIT_FILE =
  /\b((?:ms|microsoft)\s+word|word\s+(?:docs?|documents?|files?|reports?)|(?:in|into|as)\s+word|docx|xlsx?|excel|pptx?|power\s?point|pdfs?|csv|tsv|exports?|save\s+(?:it\s+|this\s+|that\s+|them\s+)?as|download\s+(?:it\s+|this\s+|that\s+)?as|\.docx|\.xlsx|\.pptx)\b/i

/** Does this message ask for a file, once a named Google app is taken out (a Google file is made in the browser, not with create_file)? */
export function wantsFile(text: string): boolean {
  if (!MAKE.test(text)) return false
  if (!GOOGLE_APP.test(text)) return true
  GOOGLE_APP.lastIndex = 0
  const rest = text.replace(GOOGLE_APP, ' ')
  return EXPLICIT_FILE.test(rest)
}

/** `texts`: the person's own messages of this run (never page text or tool output). `attached`: the chat has attached files. */
export function fileIntent(texts: readonly string[], attached: boolean): FileIntent {
  const make = texts.some((t) => typeof t === 'string' && wantsFile(t))
  const formats = make ? requestedFormats(texts.map((t) => (typeof t === 'string' ? t.replace(GOOGLE_APP, ' ') : t))) : []
  const slides = formats.includes('pptx') ? requestedSlideCount(texts) : undefined
  return { make, read: attached || make, formats, ...(slides !== undefined ? { slides } : {}) }
}

/** The names of the tools that are only offered on file intent. */
export const FILE_TOOL_NAMES: ReadonlySet<string> = new Set(['create_file', 'file_spec_help', 'read_file'])

/** True when `name` may be offered to the model given the intent (any other tool: always true). */
export function fileToolOffered(name: string, intent: FileIntent): boolean {
  if (!FILE_TOOL_NAMES.has(name)) return true
  return name === 'read_file' ? intent.read : intent.make
}
