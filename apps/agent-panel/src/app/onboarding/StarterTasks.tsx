// SPDX-License-Identifier: AGPL-3.0-only
// "Try one": starter task cards. Stream G's gallery (skills) when registered, else the built-in read-only starters.
// One click starts the task.
import { ArrowRight } from '@/ui/icons'
import { activeTab, siteOf, useApp } from '../../state/app'
import { ErrorBoundary } from '../../ui/ErrorBoundary'
import { getRegistry, type StarterTask } from '../registry'
import { starterTasks } from './starters'

import { tr } from '../../ui/tr'
export function StarterTasks({ chatId, onStart, limit = 3 }: { chatId: string; onStart: (task: StarterTask) => void; limit?: number }) {
  const site = useApp(s => siteOf(activeTab(s)?.url))
  const reg = getRegistry()
  const Gallery = reg.starterGallery
  const Ready = reg.emptyState
  if (Gallery) {
    return <ErrorBoundary label={tr("pn.onboarding.StarterTasks.theTaskGallery")} message="gallery"><Gallery chatId={chatId} onStart={onStart} limit={limit} /></ErrorBoundary>
  }
  // G's ready-made tasks start themselves in this chat; the shell notices the run and ends onboarding.
  if (Ready) return <ErrorBoundary label={tr("pn.onboarding.StarterTasks.theTaskGallery")} message="gallery"><Ready chatId={chatId} /></ErrorBoundary>
  return (
    <div className="ap-starters" role="list" aria-label={tr("pn.onboarding.StarterTasks.starterTasks")}>
      {starterTasks(site).slice(0, limit).map(s => (
        <button key={s.id} type="button" role="listitem" className="ap-starter ap-starter--card" data-starter={s.id} onClick={() => onStart({ prompt: s.prompt, title: s.title })}>
          <span className="ap-starter__text"><strong>{s.title}</strong><span className="ap-muted">{s.hint}</span></span>
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      ))}
    </div>
  )
}
