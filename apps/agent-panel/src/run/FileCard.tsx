// SPDX-License-Identifier: AGPL-3.0-only
// D2: the card a saved document gets in the chat: its name, what it holds, where it went, and two buttons: Open (in Word / Excel / PowerPoint /
// the PDF viewer ...) and Show in folder. The agent made the file (create_document / create_presentation / create_spreadsheet / create_pdf /
// export_table); the shell only opens files it saved or that sit in the Acira output folder, and only document types (files.open / files.reveal).
// Self-contained: RunFiles reads the finished steps of a run and draws one card per saved file, outside the work-log fold.
import type { StepFile } from '@contracts'
import { AskCard } from '../approvals/AskCard'
import { Key } from '../../../../src/features/agent-ui/Parts'
import { useState } from 'react'
import { ipc } from '../ipc/client'
import type { RunView } from '../state/runs'
import { stripInvisible } from '../ui/safeText'
import { tr } from '../ui/tr'

const KIND: Record<StepFile['format'], string> = {
  docx: tr("pn.approvals.templates.wordDocument"), pptx: tr("pn.approvals.templates.powerpointDeck"), xlsx: tr("pn.run.FileCard.excelWorkbook"), pdf: 'PDF', csv: tr("pn.run.FileCard.csvFile"), tsv: tr("pn.run.FileCard.tsvFile"), md: tr("pn.approvals.templates.markdownFile"), txt: tr("pn.run.FileCard.textFile"),
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** The short, honest sentence for a failed open / reveal (never a raw error). */
export function openProblem(raw: string): string {
  if (/no_user_activation|with a click/i.test(raw)) return tr("pn.run.FileCard.clickTheButtonToOpen")
  if (/no longer there|missing/i.test(raw)) return tr("pn.run.FileCard.thatFileIsNoLonger")
  if (/not allowed|Channel|cannot be opened|cannot be shown/i.test(raw)) return tr("pn.run.FileCard.aciraCanOnlyOpenFiles")
  return tr("pn.run.FileCard.couldnTOpenItOpen")
}

export function FileCard({ file }: { file: StepFile }) {
  const [problem, setProblem] = useState<string>()
  const act = async (channel: 'files.open' | 'files.reveal') => {
    setProblem(undefined)
    try {
      await ipc().invoke(channel, { path: file.path })
    } catch (e) {
      setProblem(openProblem(e instanceof Error ? e.message : String(e)))
    }
  }
  const name = stripInvisible(file.name)
  const meta = [KIND[file.format] ?? 'File', file.summary, fileSize(file.bytes), file.folder ? `in ${stripInvisible(file.folder)}` : ''].filter(Boolean).join(' · ')
  return (
    <AskCard role="group" aria-label={tr("pn.run.FileCard.savedFile", { name: name })} data-format={file.format} data-testid="file-card"
      keys={<>
        <Key onClick={() => void act('files.open')} aria-label={tr("dl.openAria", { name: name })}>{tr("app.open")}</Key>
        <Key onClick={() => void act('files.reveal')} aria-label={tr("pn.run.FileCard.showInItsFolder", { name: name })}>{tr("dl.showInFolder")}</Key>
      </>}>
      <div className="ac-tile">
        <i aria-hidden="true">{file.format.toUpperCase()}</i>
        <span><b title={file.path}>{name}</b><small>{meta}</small></span>
      </div>
      {problem && <p className="ac-error" role="status">{problem}</p>}
    </AskCard>
  )
}

/** One card per file the run saved (delivered steps only), in order, outside the work-log fold. */
export function RunFiles({ run }: { run: RunView }) {
  const files: Array<{ key: string; file: StepFile }> = []
  for (const item of run.timeline) {
    if (item.kind === 'step' && item.step.file && item.step.delivery === 'done') files.push({ key: item.key, file: item.step.file })
  }
  if (files.length === 0) return null
  return (
    <div className="ap-files" aria-label={tr("settings.groupFiles")}>
      {files.map(f => <FileCard key={f.key} file={f.file} />)}
    </div>
  )
}
