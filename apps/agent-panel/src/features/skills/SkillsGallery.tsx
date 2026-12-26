// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Skills as a gallery (F27): 20 ready-made tasks in 8 groups, each with Run and Schedule, plus "My skills"
// (what you saved with "Save as skill"). Also exports the compact version for a brand-new chat.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { HowItWorks } from '../../settings/HowItWorks'
import { ListChecks } from '@/ui/icons'
import { useCallback, useEffect, useRef, useState } from 'react'
import { openSettings } from '../../state/app'
import { call, copyText } from '../agents/model'
import { twelveHour } from '../schedules/model'
import { SkillRunForm } from './SkillRunForm'
import { SkillsSection } from './SkillsSection'
import { TeachPanel } from './TeachPanel'
import './skills.css'
import { FEATURED_IDS, normalizeGallery, renderPrompt, initialValues, safetyBadge, type Gallery, type GalleryCard, type GroupId } from './gallery-model'

import { tr, trRich } from '../../ui/tr'
type Open = { id: string; mode: 'run' | 'schedule' } | undefined

export function useGallery(): { gallery: Gallery | undefined; failed: boolean } {
  const [gallery, setGallery] = useState<Gallery | undefined>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    void call('skills.list', { library: true }).then((out) => {
      if (!alive) return
      if (out.ok) setGallery(normalizeGallery(out))
      else setFailed(true)
    })
    return () => {
      alive = false
    }
  }, [])
  return { gallery, failed }
}

function GalleryCardView({ card, chatId, open, setOpen, onDone, compact }: { card: GalleryCard; chatId?: string; open: Open; setOpen: (o: Open) => void; onDone: (m: string) => void; compact?: boolean }) {
  const badge = safetyBadge(card)
  const isOpen = open?.id === card.id
  const copyExternal = async () => {
    if (!card.externalPrompt) return
    const ok = await copyText(renderPrompt(card.externalPrompt, initialValues(card.params)))
    onDone(ok ? tr("pn.skills.SkillsGallery.copiedPasteItIntoClaude") : tr("pn.skills.SkillsGallery.couldNotCopySelectThe"))
  }
  const toggleRun = () => setOpen(isOpen && open?.mode === 'run' ? undefined : { id: card.id, mode: 'run' })
  // A row, never a card (90 §11): glyph, title, one line of words (the safety badge is words, not a chip); the quiet
  // actions show on hover/focus; a click on the row opens it.
  return (
    <li className="ap-skillcard" data-testid={`skillcard-${card.id}`} data-open={isOpen ? '' : undefined}>
      <div className="ap-skillcard__row">
        <ListChecks size={16} className="ap-skillcard__glyph" />
        <div className="ap-skillcard__main" role="button" tabIndex={0} aria-expanded={isOpen && open?.mode === 'run'} onClick={toggleRun} onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); toggleRun() } }} title={compact ? undefined : badge.text}>
          <span className="ap-skillcard__title">{card.title}</span>
          {/* one line of words; what it may do is the tooltip (and is read by screen readers) */}
          <span className="ap-skillcard__tag">{card.tagline}{!compact && <span className="ap-skillcard__safety ap-sr-only" data-tone={badge.tone}>{badge.text}</span>}</span>
        </div>
        <div className="ap-skillcard__tools">
          <Key aria-expanded={isOpen && open?.mode === 'run'} onClick={toggleRun} kind="main">{tr("routinespage.run")}</Key>
          {!compact && (
            <TextButton aria-label={tr("pn.skills.SkillsGallery.schedule", { label: card.schedule ? ` (${twelveHour(card.schedule.label)})` : '' })} title={card.schedule ? card.schedule.label : undefined} aria-expanded={isOpen && open?.mode === 'schedule'} onClick={() => setOpen(isOpen && open?.mode === 'schedule' ? undefined : { id: card.id, mode: 'schedule' })}>
              {tr("pn.accounts.AccountForms.schedule")}
            </TextButton>
          )}
          {!compact && card.externalPrompt && (
            <TextButton onClick={() => void copyExternal()}>{tr("pn.skills.SkillsGallery.copyForClaudeCode")}</TextButton>
          )}
        </div>
      </div>
      {isOpen && open && <SkillRunForm card={card} chatId={chatId} mode={open.mode} onClose={() => setOpen(undefined)} onDone={onDone} />}
    </li>
  )
}

export function SkillsGallery({ chatId }: { chatId?: string }) {
  const { gallery, failed } = useGallery()
  const [tab, setTab] = useState<'ideas' | 'mine'>('ideas')
  const [group, setGroup] = useState<'all' | GroupId>('all')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Open>()
  const [message, setMessage] = useState<string | undefined>()
  const [mineKey, setMineKey] = useState(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const done = useCallback((m: string) => mounted.current && setMessage(m), [])

  const q = query.trim().toLowerCase()
  const visible = (gallery?.cards ?? []).filter((c) => (group === 'all' || c.group === group) && (!q || `${c.title} ${c.tagline}`.toLowerCase().includes(q)))

  return (
    <div className="ap-skills" data-testid="skills-gallery">
      <div className="ap-seg" role="tablist" aria-label={tr("aciraSettings.skills")}>
        <button type="button" role="tab" aria-selected={tab === 'ideas'} data-active={tab === 'ideas' ? '' : undefined} onClick={() => setTab('ideas')}>{tr("pn.skills.SkillsGallery.readyMade")}</button>
        <button type="button" role="tab" aria-selected={tab === 'mine'} data-active={tab === 'mine' ? '' : undefined} onClick={() => setTab('mine')}>{tr("pn.skills.SkillsGallery.mySkills")}</button>
      </div>
      {message && <p className="ap-skills__note" role="status">{message}</p>}
      <TeachPanel
        onSaved={() => {
          setTab('mine')
          setMineKey((k) => k + 1)
        }}
      />

      {tab === 'mine' ? (
        <SkillsSection key={mineKey} embedded />
      ) : failed ? (
        <p className="ap-skills__problem" role="alert">{tr("pn.skills.SkillsGallery.theGalleryIsNotAvailable")}</p>
      ) : !gallery ? (
        <p className="ap-muted">{tr("pn.skills.SkillsGallery.loadingIdeas")}</p>
      ) : (
        <>
          <HowItWorks>
          <p className="ap-skills__lead">
            {tr("pn.skills.SkillsGallery.readyMadeTasksPickOne")}
          </p>
          </HowItWorks>
          {/* 90 r1 review: search + one category menu (the group headings already categorise; no second chip style) */}
          <div className="ap-skills__filters">
            <input aria-label={tr("pn.skills.SkillsGallery.searchSkills")} className="ap-input" placeholder={tr("section.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
            <select aria-label={tr("rewindpage.group")} value={group} onChange={(e) => setGroup(e.target.value as 'all' | GroupId)}>
              <option value="all">{tr("pn.skills.SkillsGallery.allCategories")}</option>
              {gallery.groups.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
            </select>
          </div>
          {visible.length === 0 && <p className="ap-muted">{tr("pn.skills.SkillsGallery.nothingMatches")}</p>}
          {gallery.groups
            .filter((g) => visible.some((c) => c.group === g.id))
            .map((g) => (
              <section key={g.id} className="ap-skills__group" aria-label={g.title}>
                <h4 className="ap-skills__grouphead" title={g.blurb}>{g.title}</h4>
                <ul className="ap-skills__cards">
                  {visible.filter((c) => c.group === g.id).map((c) => (
                    <GalleryCardView key={c.id} card={c} chatId={chatId} open={open} setOpen={setOpen} onDone={done} />
                  ))}
                </ul>
              </section>
            ))}
        </>
      )}
    </div>
  )
}

/** The new-chat empty state: six featured tasks, one click to start, a link to all of them. */
export function SkillsEmptyState({ chatId }: { chatId: string }) {
  const { gallery } = useGallery()
  const [open, setOpen] = useState<Open>()
  const [message, setMessage] = useState<string | undefined>()
  if (!gallery) return null
  const featured = FEATURED_IDS.map((id) => gallery.cards.find((c) => c.id === id)).filter((c): c is GalleryCard => !!c)
  if (featured.length === 0) return null
  return (
    <section className="ap-skills ap-skills--empty" aria-label={tr("pn.skills.SkillsGallery.readyMadeTasks")} data-testid="skills-empty-state">
      <h3 className="ap-skills__emptyhead">{tr("pn.skills.SkillsGallery.orStartWithAReady")}</h3>
      {message && <p className="ap-skills__note" role="status">{message}</p>}
      <ul className="ap-skills__cards ap-skills__cards--compact">
        {featured.map((c) => (
          <GalleryCardView key={c.id} card={c} chatId={chatId} open={open} setOpen={setOpen} onDone={setMessage} compact />
        ))}
      </ul>
      <div className="ap-row">
        <TeachPanel compact />
        <button type="button" className="ap-skills__more" onClick={() => openSettings('skills')}>{trRich("pn.skills.SkillsGallery.seeAllReadyMadeTasks", { count: gallery.cards.length })}</button>
      </div>
    </section>
  )
}
