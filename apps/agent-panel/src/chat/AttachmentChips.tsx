// SPDX-License-Identifier: AGPL-3.0-only
// Chips for attached files (above the composer and inside the user's bubble) and the "use selected text" chip.
// Everything shown here is plain text: file names and page text are never made clickable or parsed as markdown.
import type { UIMessage } from 'ai'
import type { ReactNode } from 'react'
import { FileImage, FileSpreadsheet, FileText, TextQuote, X } from '@/ui/icons'
import { stripInvisible } from '../ui/safeText'
import { formatSize, isImage, safeName, type PendingFile } from './attachments'

import { tr, trRich } from '../ui/tr'
function FileIcon({ mediaType }: { mediaType: string }) {
  if (isImage(mediaType)) return <FileImage size={16} aria-hidden="true" />
  if (mediaType === 'text/csv' || mediaType === 'text/tab-separated-values') return <FileSpreadsheet size={16} aria-hidden="true" />
  return <FileText size={16} aria-hidden="true" />
}

/** One flat chip of the message box (a page, a file, picked text, a skill): its glyph, its words, what can be done with it, and the X. */
export function Chip({ icon, title, note, act, onRemove, removeLabel, children, ...rest }: { icon?: ReactNode; title?: string; note?: ReactNode; act?: ReactNode; onRemove: () => void; removeLabel: string; children: ReactNode } & { [data: `data-${string}`]: string | undefined }) {
  return <span className="au-chip" title={title} {...rest}>{icon && <span className="au-chip__icon">{icon}</span>}<span className="au-chip__words">{children}</span>{note && <span className="au-chip__note">{note}</span>}{act}<button type="button" className="au-chip__x" aria-label={removeLabel} onClick={onRemove}><X size={12} /></button></span>
}

/** Files waiting to be sent, in the message box over the words. */
export function PendingFiles({ files, onRemove }: { files: PendingFile[]; onRemove: (id: string) => void }) {
  if (files.length === 0) return null
  return (
    <ul className="ap-files" aria-label={tr("pn.chat.AttachmentChips.attachedFiles")}>
      {files.map(f => (
        <li key={f.id}><Chip icon={<FileIcon mediaType={f.mediaType} />} title={`${f.name} (${formatSize(f.size)})`} note={formatSize(f.size)} onRemove={() => onRemove(f.id)} removeLabel={tr("se.removeAria", { name: f.name })}>{f.name}</Chip></li>
      ))}
    </ul>
  )
}

const clean = (s: string, max: number) => {
  const t = stripInvisible(s).replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}...` : t
}

/** Page text the person selected: offered as a chip, then included (a snapshot) until sent or removed. */
export function SelectionChip({ offered, included, onUse, onDismiss }: { offered?: string; included?: { text: string }; onUse: () => void; onDismiss: () => void }) {
  if (included) {
    return (
      <Chip icon={<TextQuote size={16} aria-hidden="true" />} title={clean(included.text, 400)} data-selection="included" data-testid="selection-chip" onRemove={onDismiss} removeLabel={tr("pn.chat.AttachmentChips.removeSelectedText")}>{trRich("pn.chat.AttachmentChips.selectedText", { value: clean(included.text, 48) })}</Chip>
    )
  }
  if (!offered) return null
  return (
    <Chip icon={<TextQuote size={16} aria-hidden="true" />} data-selection="offered" data-testid="selection-offer" onRemove={onDismiss} removeLabel={tr("rating.notNow")}><button type="button" className="au-link" title={clean(offered, 400)} onClick={onUse}>{tr("pn.chat.AttachmentChips.useSelectedText")}</button></Chip>
  )
}

/** Files and the selection quote on a user message (shown in the bubble). */
export function UserAttachments({ message }: { message: UIMessage }) {
  const files = message.parts.filter((p): p is Extract<typeof p, { type: 'file' }> => p.type === 'file')
  const meta = (message.metadata && typeof message.metadata === 'object' ? (message.metadata as { selection?: { preview?: unknown; chars?: unknown } }).selection : undefined)
  const preview = typeof meta?.preview === 'string' ? meta.preview : undefined
  if (files.length === 0 && !preview) return null
  return (
    <div className="ap-bubble__attach">
      {files.map((f, i) => (
        <span key={i} className="ap-filechip" title={safeName(f.filename ?? 'file')}>
          <FileIcon mediaType={f.mediaType} />
          <span className="ap-filechip__name">{safeName(f.filename ?? 'file')}</span>
        </span>
      ))}
      {preview && (
        <span className="ap-filechip" title={tr("pn.chat.AttachmentChips.selectedTextSentWithThis")}>
          <TextQuote size={12} aria-hidden="true" />
          <span className="ap-filechip__name">&ldquo;{clean(preview, 60)}&rdquo;</span>
          {typeof meta?.chars === 'number' && <span className="ap-muted">{meta.chars.toLocaleString('en-US')} characters</span>}
        </span>
      )}
    </div>
  )
}
