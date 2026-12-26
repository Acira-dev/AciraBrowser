// SPDX-License-Identifier: AGPL-3.0-only
// Files attached to a message (paperclip, drag and drop, paste): validation, reading and the shapes the transport sends.
// Attachments are the person's own files (trusted provenance); the text inside a PDF is still enveloped by the engine.
import type { FileUIPart } from 'ai'
import type { SendFile } from '../ipc/types'
import { stripInvisible } from '../ui/safeText'

import { tr } from '../ui/tr'
export const MAX_FILES = 5
export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024
/** "Use selected text": the most text one selection chip carries. */
export const MAX_SELECTION_CHARS = 8000

export const ATTACH_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  csv: 'text/csv',
  txt: 'text/plain',
  // text read as text: Markdown, JSON and tab-separated files (the engine reads them like a .txt)
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  tsv: 'text/tab-separated-values',
  // D2: Office files are read (text, tables, sheets, slides) by the agent; they are zip containers
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
/** Types read as plain text (no signature to check beyond "no NUL bytes"). */
const TEXT_TYPES = new Set(['text/csv', 'text/plain', 'text/markdown', 'application/json', 'text/tab-separated-values'])
export const ATTACH_ACCEPT = Object.keys(ATTACH_TYPES).map(e => `.${e}`).join(',')
export const ATTACH_HINT = tr("pn.chat.attachments.pdfsWordExcelPowerpointImages")

export interface PendingFile { id: string; name: string; mediaType: string; size: number; /** data: URL of the content. */ dataUrl: string }

export const isImage = (mediaType: string): boolean => mediaType.startsWith('image/')

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** A display name that cannot spoof (no bidi/invisible characters, no path) and stays short. */
export function safeName(raw: string): string {
  const base = stripInvisible(raw).split(/[\\/]/).pop()!.replace(/\s+/g, ' ').trim() || 'file'
  return base.length > 80 ? `${base.slice(0, 60)}...${base.slice(-16)}` : base
}

export function mediaTypeOf(name: string, declared: string): string | undefined {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  const byExt = ATTACH_TYPES[ext]
  if (byExt) return byExt
  const dec = declared.toLowerCase()
  return Object.values(ATTACH_TYPES).includes(dec) ? dec : undefined
}

function readAs<T extends string | ArrayBuffer>(blob: Blob, how: 'dataUrl' | 'buffer'): Promise<T> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(r.error ?? new Error('read failed'))
    r.onload = () => resolve(r.result as T)
    if (how === 'dataUrl') r.readAsDataURL(blob)
    else r.readAsArrayBuffer(blob)
  })
}

const startsWith = (b: Uint8Array, bytes: number[], at = 0) => bytes.every((x, i) => b[at + i] === x)

/** The first bytes must look like what the name claims (a .pdf that is not a PDF is refused, not sent to the model). */
export function looksLike(mediaType: string, head: Uint8Array): boolean {
  switch (mediaType) {
    case 'application/pdf': return startsWith(head, [0x25, 0x50, 0x44, 0x46])
    case 'image/png': return startsWith(head, [0x89, 0x50, 0x4e, 0x47])
    case 'image/jpeg': return startsWith(head, [0xff, 0xd8])
    case 'image/gif': return startsWith(head, [0x47, 0x49, 0x46, 0x38])
    case 'image/webp': return startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
    case 'application/vnd.openxmlformats-officedocument.presentationml.presentation': return startsWith(head, [0x50, 0x4b])
    default: return !head.includes(0) // CSV / text: no NUL bytes
  }
}

let seq = 0

/** Validate and read files. Returns what can be attached plus a plain-words message per file that cannot. */
export async function readFiles(files: File[], existing: PendingFile[]): Promise<{ added: PendingFile[]; errors: string[] }> {
  const added: PendingFile[] = []
  const errors: string[] = []
  let total = existing.reduce((n, f) => n + f.size, 0)
  for (const file of files) {
    const name = safeName(file.name)
    if (existing.length + added.length >= MAX_FILES) { errors.push(tr("pn.chat.attachments.youCanAttachUpTo", { MAX_FILES: MAX_FILES })); break }
    const mediaType = mediaTypeOf(file.name, file.type)
    if (!mediaType) { errors.push(tr("pn.chat.attachments.isNotATypeAcira", { name: name, ATTACH_HINT: ATTACH_HINT })); continue }
    if (file.size === 0) { errors.push(tr("pn.chat.attachments.isEmpty", { name: name })); continue }
    if (file.size > MAX_FILE_BYTES) { errors.push(tr("pn.chat.attachments.isOver", { name: name, MAX_FILE_BYTES: formatSize(MAX_FILE_BYTES) })); continue }
    if (total + file.size > MAX_TOTAL_BYTES) { errors.push(tr("pn.chat.attachments.thoseFilesAddUpTo", { MAX_TOTAL_BYTES: formatSize(MAX_TOTAL_BYTES) })); break }
    if (existing.some(f => f.name === name && f.size === file.size) || added.some(f => f.name === name && f.size === file.size)) continue
    try {
      const head = new Uint8Array(await readAs<ArrayBuffer>(file.slice(0, 16), 'buffer'))
      if (!looksLike(mediaType, head)) { errors.push(tr("pn.chat.attachments.doesNotLookLikeA", { name: name, picture: TEXT_TYPES.has(mediaType) ? 'text file' : mediaType === 'application/pdf' ? 'PDF' : /wordprocessingml/.test(mediaType) ? tr("pn.chat.attachments.wordFile") : /spreadsheetml/.test(mediaType) ? tr("pn.chat.attachments.excelFile") : /presentationml/.test(mediaType) ? tr("pn.chat.attachments.powerpointFile") : 'picture' })); continue }
      // The browser types the data: URL from the file's own type, which is empty for a CSV on Windows: use the resolved type.
      const dataUrl = (await readAs<string>(file, 'dataUrl')).replace(/^data:[^,]*?(;base64)?,/, `data:${mediaType};base64,`)
      added.push({ id: `f${Date.now().toString(36)}${++seq}`, name, mediaType, size: file.size, dataUrl })
      total += file.size
    } catch {
      errors.push(`Couldn’t read "${name}".`)
    }
  }
  return { added, errors }
}

/** The AI SDK file parts that put the files on the user message (the transport turns them into `send.files`). */
export const toFileParts = (files: PendingFile[]): FileUIPart[] => files.map(f => ({ type: 'file', mediaType: f.mediaType, filename: f.name, url: f.dataUrl }))

/** data: URL -> the send payload. Anything that is not a base64 data: URL is skipped (the panel only ever creates those). */
export function sendFileOf(part: { mediaType?: string; filename?: string; url?: string }): SendFile | undefined {
  const m = /^data:([^;,]*)(?:;[^,]*)*;base64,(.*)$/s.exec(part.url ?? '')
  if (!m) return undefined
  const data = m[2]!
  const size = Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
  return { name: safeName(part.filename ?? 'file'), mediaType: part.mediaType || m[1] || 'application/octet-stream', size, data }
}
