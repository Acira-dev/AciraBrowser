// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Files (D2): where Acira saves the Word, PowerPoint, Excel, PDF and CSV files the agent makes. The default is Downloads\Acira; "Choose folder"
// opens the operating system's folder dialog (the shell stores the choice, never a path typed here); "Use the default" goes back. A folder fixed by the
// computer's own settings (the ACIRA_DOCUMENTS_DIR environment variable) is shown but cannot be changed.
import { FolderOpen } from '@/ui/icons'
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'

import { tr } from '../../ui/tr'
interface FolderInfo { path: string; isDefault: boolean; overridden: boolean; defaultPath: string }

/** The short, honest sentence for a failed choice (never a raw error). */
export function folderProblem(raw: string): string {
  if (/no_user_activation|with a click/i.test(raw)) return tr("pn.files.FilesSettings.clickTheButtonToChoose")
  if (/fixed by this computer|ACIRA_DOCUMENTS_DIR/i.test(raw)) return tr("pn.files.FilesSettings.thisFolderIsSetBy")
  if (/cannot write|not_writable/i.test(raw)) return tr("pn.files.FilesSettings.aciraCannotWriteToThat")
  if (/not a folder/i.test(raw)) return tr("pn.files.FilesSettings.thatIsNotAFolder")
  if (/not allowed|Channel/i.test(raw)) return tr("pn.files.FilesSettings.thisVersionOfAciraCannot")
  return tr("pn.files.FilesSettings.couldnTChangeTheFolder")
}

export function FilesSettings() {
  const [info, setInfo] = useState<FolderInfo>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  useEffect(() => {
    let live = true
    ipc().invoke<FolderInfo>('files.folder').then(v => { if (live && v && typeof v.path === 'string') setInfo(v) }, () => { if (live) setProblem(tr("pn.files.FilesSettings.couldnTReadTheFolder")) })
    return () => { live = false }
  }, [])

  const change = async (reset: boolean) => {
    setBusy(true)
    setProblem('')
    try {
      const res = await ipc().invoke<{ ok?: boolean; canceled?: boolean } & Partial<FolderInfo>>('files.chooseFolder', reset ? { reset: true } : {})
      if (res && res.ok && typeof res.path === 'string') setInfo(res as FolderInfo)
    } catch (e) {
      setProblem(folderProblem(e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ap-field" data-testid="files-settings">
      <p>{tr("pn.files.FilesSettings.aciraSavesTheWordPowerpoint")}</p>
      <p className="ap-mono" data-testid="files-folder" style={{ overflowWrap: 'anywhere' }}>{info ? info.path : '...'}</p>
      <div className="ap-row">
        <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={busy || !info || info.overridden} onClick={() => void change(false)}><FolderOpen size={12} /> {tr("pn.files.FilesSettings.chooseFolder")}</button>
        <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={busy || !info || info.isDefault || info.overridden} onClick={() => void change(true)}>{tr("pn.files.FilesSettings.useTheDefault")}</button>
      </div>
      {info?.overridden && <p className="ap-muted">{tr("pn.files.FilesSettings.thisFolderIsSetBy")}</p>}
      {info && !info.overridden && info.isDefault && <p className="ap-muted">{tr("pn.files.FilesSettings.thisIsTheDefaultThe")}</p>}
      <p className="ap-muted">{tr("pn.files.FilesSettings.aFileIsNeverReplaced")}</p>
      {problem && <p role="alert" style={{ color: 'var(--ap-coral)' }}>{problem}</p>}
    </div>
  )
}
