// SPDX-License-Identifier: AGPL-3.0-only
// Skill packs from GitHub: paste a repository address, SEE what is in it (every skill with its name and what it says it does), pick one, and
// get the same review card as an imported file. Nothing is saved until Save on that card. A pack is somebody else's text: the list shows
// the exact commit it was read at, how many files were skipped and why, and the review card removes every pre-approval the pack asked for.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useState } from 'react'
import { call } from '../agents/model'
import './skills.css'
import { normalizeReview, type ImportReview } from './share-model'

import { tr, trRich } from '../../ui/tr'
export interface PackSkillRow {
  path: string
  kind: 'acira' | 'skill_md'
  name: string
  description: string
  bytes: number
}

export interface PackListing {
  packId: string
  source: { owner: string; repo: string; ref: string; sha: string; path?: string }
  skills: PackSkillRow[]
  skipped: number
  notes: string[]
}

export interface PackSourceLine {
  owner: string
  repo: string
  sha: string
  path?: string
}

export function normalizePack(raw: unknown): PackListing | undefined {
  const p = (raw && typeof raw === 'object' ? (raw as { pack?: unknown }).pack : undefined) as Partial<PackListing> | undefined
  if (!p || typeof p.packId !== 'string' || !p.source || typeof p.source.owner !== 'string' || !Array.isArray(p.skills)) return undefined
  return {
    packId: p.packId,
    source: p.source,
    skills: p.skills.filter((s): s is PackSkillRow => !!s && typeof s.path === 'string' && typeof s.name === 'string'),
    skipped: typeof p.skipped === 'number' ? p.skipped : 0,
    notes: Array.isArray(p.notes) ? p.notes.filter((n): n is string => typeof n === 'string') : [],
  }
}

export function GithubPack({ onReview }: { onReview: (review: ImportReview, source: PackSourceLine) => void }) {
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [pack, setPack] = useState<PackListing | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const find = async () => {
    setBusy(true)
    setError(undefined)
    setPack(undefined)
    const out = await call<{ pack: unknown }>('skills.save', { import: { action: 'pack_fetch', url: url.trim() } })
    setBusy(false)
    if (!out.ok) return setError(out.message)
    const p = normalizePack(out)
    if (!p) return setError(tr("pn.skills.GithubPack.githubSentSomethingAciraCould"))
    setPack(p)
  }

  const review = async (path: string) => {
    if (!pack) return
    setBusy(true)
    setError(undefined)
    const out = await call<{ review: unknown; source: PackSourceLine }>('skills.save', { import: { action: 'pack_review', packId: pack.packId, path } })
    setBusy(false)
    if (!out.ok) return setError(out.message)
    const r = normalizeReview(out)
    if (!r) return setError(tr("pn.skills.GithubPack.thatSkillCouldNotBe"))
    const s = (out as { source?: PackSourceLine }).source ?? { owner: pack.source.owner, repo: pack.source.repo, sha: pack.source.sha, path }
    onReview(r, s)
  }

  const close = () => {
    setOpen(false)
    setPack(undefined)
    setError(undefined)
    setUrl('')
  }

  if (!open) {
    return (
      <TextButton onClick={() => setOpen(true)}>{tr("pn.skills.GithubPack.getSkillsFromGithub")}</TextButton>
    )
  }

  return (
    <section className="ap-card ap-skills__pack" aria-label={tr("pn.skills.GithubPack.skillsFromGithub")} data-testid="github-pack">
      <div className="ap-card__head"><h3>{tr("pn.skills.GithubPack.skillsFromGithub")}</h3></div>
      <p className="ap-skills__small ap-muted">{tr("pn.skills.GithubPack.pasteTheAddressOfA")}</p>
      <form
        className="ap-skills__packform"
        onSubmit={(e) => {
          e.preventDefault()
          if (url.trim() && !busy) void find()
        }}
      >
        <input aria-label={tr("pn.skills.GithubPack.githubRepositoryAddress")} className="ac-quote" placeholder="https://github.com/owner/repo" value={url} onChange={(e) => setUrl(e.target.value)} />
        <Key type="submit" disabled={busy || !url.trim()} kind="main">{busy && !pack ? 'Looking...' : tr("pn.skills.GithubPack.findSkills")}</Key>
      </form>
      {error && <p className="ap-skills__problem" role="alert">{error}</p>}
      {pack && (
        <>
          <p className="ap-skills__small" data-testid="pack-source">
            {trRich("pn.skills.GithubPack.githubComAtCommitSkill", { owner: pack.source.owner, repo: pack.source.repo, path: pack.source.path ? `/${pack.source.path}` : '', code: <code>{pack.source.sha.slice(0, 12)}</code>, count: pack.skills.length, large: pack.skipped > 0 ? tr("pn.skills.GithubPack.skippedPluralOneFileOther", { skipped: pack.skipped }) : '' })}</p>
          {pack.notes.length > 0 && (
            <ul className="ap-teach__lines" aria-label={tr("pn.skills.GithubPack.aboutThisPack")}>
              {pack.notes.map((n) => (
                <li key={n} className="ap-skills__small ap-muted">{n}</li>
              ))}
            </ul>
          )}
          <ul className="ap-skills__packlist" aria-label={tr("pn.skills.GithubPack.skillsInThisPack")}>
            {pack.skills.map((s) => (
              <li key={s.path} className="ap-skills__packitem">
                <div>
                  <strong>{s.name}</strong> <span className="ap-muted ap-skills__small">{s.kind === 'skill_md' ? tr("pn.skills.GithubPack.agentSkillSkillMd") : tr("pn.skills.GithubPack.aciraSkill")}</span>
                  {s.description && <div className="ap-skills__small ap-muted">{s.description}</div>}
                  <div className="ap-skills__small ap-muted">{s.path}</div>
                </div>
                <TextButton disabled={busy} aria-label={tr("pn.skills.GithubPack.review", { name: s.name })} onClick={() => void review(s.path)}>{tr("transfer.setup.review")}</TextButton>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="ap-card__foot">
        <Key onClick={close}>{tr("taskmanager.close")}</Key>
      </div>
    </section>
  )
}
