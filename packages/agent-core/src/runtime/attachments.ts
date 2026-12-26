// SPDX-License-Identifier: AGPL-3.0-only
// Files and selected text the person attaches to a message (panel `send.files` / `send.selection`).
//
//  * Validation: a closed list of types, byte limits, names cleaned, the first bytes must match the type. Nothing here trusts a name or a
//    media type the sender claims.
//  * Persistence: the user message keeps FileUI parts (name, type, size; a stored copy only while it is small) and
//    metadata.selection {preview, chars, url, text}, so bubbles and later turns survive a reload.
//  * Model view (built per turn, never persisted): images go to vision models only, PDFs go natively to providers that read them and
//    otherwise as extracted text, CSV/TXT become text. Everything that becomes text is ENVELOPED as untrusted data: a file the person
//    attached can still carry instructions (they got it from somewhere), and selected page text is page text. Local-only: no file is
//    sent to a provider that is not local.

import type { UIMessage } from 'ai'
import { attachmentContent, prepareAttachments, type PrepareAttachmentsOptions } from '../agent/attachments'
import type { ProviderKind } from '../contracts'
import { isReplacedMessage, REPLACED_AFTER_ANSWER, REPLACED_ANSWER_NOTE, REPLACED_NOTE } from './replaced-turn'

export interface FileInput {
  name: string
  mediaType: string
  size: number
  /** base64, no prefix */
  data: string
}

export interface SelectionInput {
  text: string
  tabId?: string
  url?: string
}

export const FILE_LIMITS = {
  maxFiles: 5,
  maxBytes: 10 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
  /** A stored copy stays in the message only up to this size per file / per message; bigger files keep their metadata only. */
  storeCopyBytes: 2 * 1024 * 1024,
  storeTotalBytes: 6 * 1024 * 1024,
  /** Text taken from CSV / TXT / Markdown / JSON / TSV / PDF for the model. */
  maxTextChars: 60_000,
  maxSelectionChars: 8_000,
} as const

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
// D2: Word / Excel / PowerPoint files (zip containers) are read by the docgen reader: attachments.ts (inline text) and the read_file tool.
const OFFICE_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
])
const TYPE_LABEL: Record<string, string> = {
  'application/pdf': 'PDF', 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/gif': 'GIF', 'image/webp': 'WebP', 'text/csv': 'CSV', 'text/plain': 'TXT', 'text/markdown': 'Markdown', 'application/json': 'JSON', 'text/tab-separated-values': 'TSV',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint',
}
const ALLOWED_TYPES = new Set(['application/pdf', 'text/csv', 'text/plain', 'text/markdown', 'application/json', 'text/tab-separated-values', ...IMAGE_TYPES, ...OFFICE_TYPES])

export class AttachmentError extends Error {
  readonly code = 'invalid_files'
}

/** Control, bidi-reordering and zero-width characters (kept out of names and selections). */
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f​-‍‎‏‪-‮⁠-⁤⁦-⁩﻿]/g

function cleanName(raw: unknown): string {
  const base = String(raw ?? '').split(/[\\/]/).pop() ?? ''
  const cleaned = base.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim().slice(0, 120)
  return cleaned || 'file'
}

function startsWith(bytes: Uint8Array, ...sig: number[]): boolean {
  return sig.every((b, i) => bytes[i] === b)
}

function matchesType(mediaType: string, bytes: Uint8Array): boolean {
  switch (mediaType) {
    case 'application/pdf':
      return startsWith(bytes, 0x25, 0x50, 0x44, 0x46, 0x2d)
    case 'image/png':
      return startsWith(bytes, 0x89, 0x50, 0x4e, 0x47)
    case 'image/jpeg':
      return startsWith(bytes, 0xff, 0xd8, 0xff)
    case 'image/gif':
      return startsWith(bytes, 0x47, 0x49, 0x46, 0x38)
    case 'image/webp':
      return startsWith(bytes, 0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    default: {
      // D2: an Office file is a zip container ("PK" + 3/5/7 + 4/6/8)
      if (OFFICE_TYPES.has(mediaType)) return startsWith(bytes, 0x50, 0x4b) && (bytes[2] === 3 || bytes[2] === 5 || bytes[2] === 7)
      // text: no NUL byte in the first 4 KB
      const n = Math.min(bytes.length, 4096)
      for (let i = 0; i < n; i++) if (bytes[i] === 0) return false
      return true
    }
  }
}

/** Validates what the panel sent. Throws AttachmentError with a sentence the person can read. */
export function cleanFiles(raw: unknown): FileInput[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new AttachmentError('The attached files could not be read.')
  if (raw.length > FILE_LIMITS.maxFiles) throw new AttachmentError(`At most ${FILE_LIMITS.maxFiles} files can be attached to one message.`)
  const out: FileInput[] = []
  let total = 0
  for (const item of raw) {
    const f = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const mediaType = typeof f.mediaType === 'string' ? f.mediaType.toLowerCase() : ''
    const name = cleanName(f.name)
    if (!ALLOWED_TYPES.has(mediaType)) throw new AttachmentError(`"${name}" is not a type Acira can read (PDF, Word, Excel, PowerPoint, PNG, JPEG, GIF, WebP, CSV, TSV, JSON, TXT or Markdown).`)
    if (typeof f.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(f.data)) throw new AttachmentError(`"${name}" could not be read.`)
    const bytes = Buffer.from(f.data, 'base64')
    if (bytes.length === 0) throw new AttachmentError(`"${name}" is empty.`)
    if (bytes.length > FILE_LIMITS.maxBytes) throw new AttachmentError(`"${name}" is larger than ${FILE_LIMITS.maxBytes / (1024 * 1024)} MB.`)
    total += bytes.length
    if (total > FILE_LIMITS.maxTotalBytes) throw new AttachmentError(`The attached files are larger than ${FILE_LIMITS.maxTotalBytes / (1024 * 1024)} MB together.`)
    if (!matchesType(mediaType, bytes)) throw new AttachmentError(`"${name}" is not really a ${TYPE_LABEL[mediaType] ?? 'supported'} file.`)
    out.push({ name, mediaType, size: bytes.length, data: f.data })
  }
  return out
}

/** The text the person selected on a page: plain, bounded, reordering characters removed. */
export function cleanSelection(raw: unknown): SelectionInput | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const s = raw as Record<string, unknown>
  if (typeof s.text !== 'string') return undefined
  const text = s.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f‪-‮⁦-⁩﻿]/g, '').trim().slice(0, FILE_LIMITS.maxSelectionChars)
  if (!text) return undefined
  return { text, ...(typeof s.tabId === 'string' ? { tabId: s.tabId.slice(0, 80) } : {}), ...(typeof s.url === 'string' ? { url: s.url.slice(0, 500) } : {}) }
}

/** The user message as it is persisted and shown: file parts first (as the panel renders them), then the text. */
export function persistedUserMessage(id: string, text: string, files: readonly FileInput[] | undefined, selection: SelectionInput | undefined): UIMessage {
  let stored = 0
  const fileParts = (files ?? []).map((f) => {
    const keep = f.size <= FILE_LIMITS.storeCopyBytes && stored + f.size <= FILE_LIMITS.storeTotalBytes
    if (keep) stored += f.size
    return {
      type: 'file' as const,
      mediaType: f.mediaType,
      filename: f.name,
      url: keep ? `data:${f.mediaType};base64,${f.data}` : '',
      providerMetadata: { acira: { size: f.size, stored: keep } },
    }
  })
  const metadata = selection
    ? { selection: { preview: selection.text.slice(0, 160), chars: selection.text.length, ...(selection.url ? { url: selection.url } : {}), text: selection.text } }
    : undefined
  return { id, role: 'user', parts: [...fileParts, { type: 'text', text }], ...(metadata ? { metadata } : {}) } as UIMessage
}

export interface ModelView {
  kind: ProviderKind
  model: string
  supportsImages: boolean
  /** The provider is local (Ollama / LM Studio on this machine or LAN). */
  isLocal: boolean
  localOnly: boolean
  /** Wraps selected page text as untrusted data (envelope + scan + taint record). */
  envelope(text: string, origin: string): string
  /** PDF text for models that cannot read PDFs (B's default: lazy unpdf; absent => the PDF is dropped with a note). */
  extractPdfText?: PrepareAttachmentsOptions['extractPdfText']
  /** Instruction-shaped text inside an attached file: the run goes Careful. */
  onSuspicious?(names: string[]): void
  /** What was skipped, truncated or unreadable (user-presentable). */
  onNotes?(notes: string[]): void
}

/** Files and selected text that arrived with the message the model is about to read (consumed after that turn). */
export interface FreshAttachments {
  files: FileInput[]
  selection?: SelectionInput
  /** CH-4: where each attached file was staged on disk (the model may pass exactly these paths to `upload`). */
  staged?: Array<{ name: string; path: string }>
}

const b64OfBytes = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')

function summaryLine(parts: Array<{ filename?: string; mediaType?: string; providerMetadata?: { acira?: { size?: number } } }>): string {
  const items = parts.map((p) => {
    const size = p.providerMetadata?.acira?.size
    return `${cleanName(p.filename)} (${TYPE_LABEL[(p.mediaType ?? '').toLowerCase()] ?? 'file'}${typeof size === 'number' ? `, ${Math.max(1, Math.round(size / 1024))} KB` : ''})`
  })
  return `[Attached earlier in this chat: ${items.join('; ')}. Their contents are not repeated here.]`
}

/**
 * The transient model view of the messages (the persisted ones are never touched):
 *  - the message that carries FRESH attachments gets them through B's prepareAttachments: images to vision models, PDFs natively where the
 *    provider reads them else as extracted text, CSV/TXT as text truncated to the token budget; everything text-shaped is wrapped in a
 *    random-tag UNTRUSTED envelope and scanned for instruction-shaped phrases. Selected page text is enveloped with its origin.
 *  - earlier messages with files / a selection keep a one-line summary instead (their bytes and text are not re-sent every turn).
 *  - Local-only: nothing is sent to a provider that is not local.
 */
export async function modelView(messages: readonly UIMessage[], view: ModelView, fresh: ReadonlyMap<string, FreshAttachments>): Promise<UIMessage[]> {
  const out: UIMessage[] = []
  for (const raw of messages) {
    // 14.12 clarity (C1): the answer to a message the person edited afterwards is left out (they replaced the question; the stored row stays, as data)
    if (raw.role === 'assistant' && isReplacedMessage(raw)) continue
    // PENCIL2: a message the person replaced by editing its plan card before anything ran: one runtime sentence follows it (its text stays as the person wrote it); C1: the sentence of an edited, answered message
    const afterAnswer = (raw as { metadata?: Record<string, unknown> }).metadata?.[REPLACED_AFTER_ANSWER] === true
    const m = raw.role === 'user' && isReplacedMessage(raw) ? ({ ...raw, parts: [...(raw.parts ?? []), { type: 'text', text: afterAnswer ? REPLACED_ANSWER_NOTE : REPLACED_NOTE }] } as UIMessage) : raw
    const selection = (m as { metadata?: { selection?: { text?: unknown; preview?: unknown; url?: unknown } } }).metadata?.selection
    const fileParts = (m.parts ?? []).filter((p) => p.type === 'file') as Array<{ type: 'file'; mediaType?: string; filename?: string; url?: string; providerMetadata?: { acira?: { size?: number } } }>
    if (m.role !== 'user' || (fileParts.length === 0 && !selection)) {
      out.push(m)
      continue
    }
    const kept = (m.parts ?? []).filter((p) => p.type !== 'file')
    const extra: unknown[] = []
    const now = fresh.get(m.id)
    if (!now) {
      // history: a summary line, never the bytes or the text again
      if (fileParts.length > 0) extra.push({ type: 'text', text: summaryLine(fileParts) })
      if (selection && typeof selection.preview === 'string') extra.push({ type: 'text', text: `[The person had selected this text earlier: "${selection.preview.slice(0, 160)}"]` })
      out.push({ ...m, parts: [...kept, ...extra] } as UIMessage)
      continue
    }
    if (now.files.length > 0) {
      if (view.localOnly && !view.isLocal) {
        extra.push({ type: 'text', text: `[${now.files.length} attached file${now.files.length === 1 ? ' was' : 's were'} not sent: Local only is on and this model is not on your computer.]` })
      } else {
        const prepared = await prepareAttachments(
          now.files.map((f) => ({ name: f.name, mediaType: f.mediaType, data: f.data })),
          { kind: view.kind, model: view.model, supportsImages: view.supportsImages, ...(view.extractPdfText ? { extractPdfText: view.extractPdfText } : {}) },
        )
        for (const part of attachmentContent(prepared)) {
          if (part.type === 'text') extra.push({ type: 'text', text: part.text })
          else if (part.type === 'image') extra.push({ type: 'file', mediaType: part.mediaType, url: `data:${part.mediaType};base64,${b64OfBytes(part.image)}` })
          else extra.push({ type: 'file', mediaType: part.mediaType, ...(part.filename ? { filename: part.filename } : {}), url: `data:${part.mediaType};base64,${b64OfBytes(part.data)}` })
        }
        if (prepared.notes.length > 0) {
          extra.push({ type: 'text', text: ['<attachment_notes>', ...prepared.notes, '</attachment_notes>'].join(String.fromCharCode(10)) })
          view.onNotes?.(prepared.notes)
        }
        if (prepared.injectionSuspected) view.onSuspicious?.(prepared.files.filter((f) => (f.suspicious?.length ?? 0) > 0).map((f) => f.name))
      }
    }
    if (now.staged && now.staged.length > 0) {
      const lines = now.staged.map((f) => `- "${f.name}" is saved at ${f.path}`)
      // Campaign UPL-1 (qwen3:8b): with only "call upload with that exact path" the model asked the person for help first, then typed the path into the
      // file field and clicked it. Say what the field looks like in a snapshot, the exact call, and what not to do.
      extra.push({
        type: 'text',
        text: [
          '<attached_files_on_disk>',
          ...lines,
          'To put one of these files into a website upload form: open the page, find its file field (a snapshot shows it as a button such as "Choose file", "Browse", "Upload" or "Document"), and call upload with {"tab": <the tab>, "ref": <that field\'s ref>, "files": ["<the exact path above>"]}. Do not click the field, do not type the path into it, and do not ask the user for help with it: they attached the file for this, and Acira still asks them before it is sent.',
          '</attached_files_on_disk>',
        ].join(String.fromCharCode(10)),
      })
    }
    if (now.selection?.text) {
      let origin = 'the page'
      try {
        if (now.selection.url) origin = new URL(now.selection.url).origin
      } catch {
        /* keep the generic label */
      }
      extra.push({ type: 'text', text: `Text the person selected on ${origin}:
${view.envelope(now.selection.text.slice(0, FILE_LIMITS.maxSelectionChars), origin)}` })
    }
    out.push({ ...m, parts: [...kept, ...extra] } as UIMessage)
  }
  return out
}
