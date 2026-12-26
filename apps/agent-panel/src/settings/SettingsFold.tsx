// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2 (review item 2): a rarely used group is ONE row until it is opened, drawn with the browser's own markup and classes
// (`SettingGroup fold` in the browser's features/settings/controls.tsx: `st-fold`, `st-fold-details`, `st-fold-copy`, `st-fold-chevron`; rules in
// the browser's settings.css, loaded by SettingsSheet). The title sits on the page's text edge, the chevron on the right content edge and turns when it opens.
import { useRef, type ReactNode } from 'react'
import { ChevronDown } from '../ui/icons'
import { easeInLines } from '../ui/motion/b-lines'

export function SettingsFold({ title, detail, className, sectionClass, quiet, open, children }: { /** open from the start (a link that names a row inside it) */ open?: boolean; title: string; detail?: string; className?: string; /** a class for the wrapping section (ordering on a page) */ sectionClass?: string; /** a quieter title (13/18 400, "How this works") for a disclosure that is not a group of settings */ quiet?: boolean; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null)
  return (
    <section className={`st-group st-fold${quiet ? ' ap-fold--quiet' : ''}${sectionClass ? ` ${sectionClass}` : ''}`}>
      {/* MOTION-B3 row 17: no `data-no-disclosure-motion`: the browser's own sweep (panel.expand / panel.collapse, disclosureMotion.ts) opens and closes it, and its lines ease in one after another on open */}
      <details className={`st-fold-details${className ? ` ${className}` : ''}`} open={open || undefined} onToggle={e => { if (e.currentTarget.open) easeInLines(body.current) }}>
        <summary className="ap-fold-sum">
          <span className="st-fold-copy">
            <h2 className="ap-fold-title">{title}</h2>
            {detail && <p>{detail}</p>}
          </span>
          <span className="st-fold-chevron" aria-hidden="true"><ChevronDown size={16} /></span>
        </summary>
        <div ref={body} className="st-group-body">{children}</div>
      </details>
    </section>
  )
}
