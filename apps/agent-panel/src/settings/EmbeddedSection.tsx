// SPDX-License-Identifier: AGPL-3.0-only
// A section that belongs INSIDE another section of its page (registry `within`): drawn with a small heading and its line, in place, with the same anchor id the page uses for a section.
import { getRegistry } from '../app/registry'
import { ErrorBoundary } from '../ui/ErrorBoundary'

export function EmbeddedSection({ id }: { id: string }) {
  const s = getRegistry().settings.find(x => x.id === id)
  if (!s) return null
  const Body = s.Component
  return (
    <section id={`settings-section-${id}`} className="ap-embedded" aria-label={s.title}>
      <h4 className="ap-sub ap-sub--minor">{s.title}</h4>
      {s.description && <p className="ap-muted">{s.description}</p>}
      <ErrorBoundary label={s.title}><Body /></ErrorBoundary>
    </section>
  )
}
