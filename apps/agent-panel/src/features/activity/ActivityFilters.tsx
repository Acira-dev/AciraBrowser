// SPDX-License-Identifier: AGPL-3.0-only
// The quiet filter chips under the search (board 15): Site, Action, Decision, Task. Each opens the browser's panel material with a check list (several choices at once);
// a chip with a choice reads the choice. The site and task menus carry a small search when the list is long.
import { useMemo, useRef, useState } from 'react'
import { Check, ChevronDown } from '../../ui/icons'
import { Popover } from '../../ui/Popover'
import { ACTION_GROUPS, DECISION_GROUPS, filtersActive, NO_FILTERS, type ActivityDecisionGroup, type ActivityFilterState, type ActivityListResult } from './model'

import { tr } from '../../ui/tr'
interface Option { id: string; label: string }

export function CheckChip({ all, one, many, label, options, value, onChange, findLabel, noneLabel = tr("al.f.none") }: {
  /** "All sites" */ all: string
  /** Names the chip when one is chosen: it shows that choice's label. */
  one?: boolean
  /** "sites": "3 sites"; or a function of the count (another language puts the number elsewhere) */ many: string | ((count: number) => string)
  label: string
  options: readonly Option[]
  value: readonly string[]
  onChange: (next: string[]) => void
  /** A search field above the list (the label for it). */
  findLabel?: string
  /** The line shown when there is nothing to choose (a page that speaks another language than English passes its own). */
  noneLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const [find, setFind] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const shown = useMemo(() => (find.trim() ? options.filter((o) => o.label.toLowerCase().includes(find.trim().toLowerCase())) : options), [options, find])
  const text = value.length === 0 ? all : value.length === 1 && one !== false ? (options.find((o) => o.id === value[0])?.label ?? all) : typeof many === 'function' ? many(value.length) : `${value.length} ${many}`
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id])
  return (
    <span className="ap-chip-wrap">
      <button ref={trigger} type="button" className="ap-activity__chip" data-on={value.length > 0 || undefined} aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${text}`} onClick={() => setOpen((o) => !o)}>
        <span>{text}</span>
        <ChevronDown size={12} />
      </button>
      <Popover open={open} onClose={() => { setOpen(false); setFind('') }} triggerRef={trigger} label={label} side="bottom" align="start" className="ap-activity__pop acira-panel" gap={4}>
        {findLabel && options.length > 8 && <input className="ap-activity__find" type="search" aria-label={findLabel} placeholder={findLabel} value={find} onChange={(e) => setFind(e.target.value)} />}
        <div className="ap-activity__list" role="listbox" aria-label={label} aria-multiselectable="true">
          {shown.map((o) => (
            <button key={o.id} type="button" role="option" aria-selected={value.includes(o.id)} className="acira-menu-row" onClick={() => toggle(o.id)}>
              <span />
              <span className="acira-menu-title">{o.label}</span>
              {value.includes(o.id) ? <Check size={16} className="acira-menu-check" /> : <span />}
            </button>
          ))}
          {shown.length === 0 && <p className="ap-activity__none">{noneLabel}</p>}
        </div>
      </Popover>
    </span>
  )
}

export function ActivityFilters({ value, onChange, facets }: { value: ActivityFilterState; onChange: (next: ActivityFilterState) => void; facets: ActivityListResult['facets'] }) {
  const sites = useMemo<Option[]>(() => [...new Set([...(facets?.sites.map((s) => s.host) ?? []), ...value.sites])].map((h) => ({ id: h, label: h })), [facets, value.sites])
  const tasks = useMemo<Option[]>(() => {
    const known = new Map((facets?.tasks ?? []).map((t) => [t.chatId, t.title || tr("pn.activity.ActivityFilters.untitledTask")]))
    return [...known].map(([id, label]) => ({ id, label })).concat(value.tasks.filter((id) => !known.has(id)).map((id) => ({ id, label: tr("pn.activity.ActivityFilters.anotherTask") })))
  }, [facets, value.tasks])
  return (
    <div className="ap-activity__chips" role="group" aria-label={tr("al.f.group")}>
      <CheckChip all={tr("al.f.allSites")} many={(count) => tr("al.f.nSites", { count })} label={tr("report.field.site")} options={sites} value={value.sites} onChange={(sites) => onChange({ ...value, sites })} findLabel={tr("al.f.findSite")} />
      <CheckChip all={tr("al.f.allActions")} many={(count) => tr("al.f.nActions", { count })} label={tr("al.f.action")} options={ACTION_GROUPS.map((g) => ({ id: g.id, label: g.label }))} value={value.actions} onChange={(actions) => onChange({ ...value, actions })} />
      <CheckChip all={tr("al.f.allDecisions")} many={(count) => tr("al.f.nDecisions", { count })} label={tr("al.f.decision")} options={DECISION_GROUPS} value={value.decisions} onChange={(decisions) => onChange({ ...value, decisions: decisions as ActivityDecisionGroup[] })} />
      <CheckChip all={tr("pn.activity.allTasks")} many={(count) => tr("pn.activity.nTasks", { count })} label={tr("pn.activity.ActivityFilters.task")} options={tasks} value={value.tasks} onChange={(t) => onChange({ ...value, tasks: t })} findLabel={tr("pn.activity.findTask")} />
      {filtersActive(value) && <button type="button" className="ap-activity__clear" onClick={() => onChange(NO_FILTERS)}>{tr("al.clearFilters")}</button>}
    </div>
  )
}
