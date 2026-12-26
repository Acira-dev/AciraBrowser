// SPDX-License-Identifier: AGPL-3.0-only
// The quiet filter chips of the Audit log (Activity's own chips: 28 tall, inset 1 px menu line): Site, Action, Decision and, over all sessions, Chat. In a session a "Quiet steps" chip
// switches looks, scrolls and housekeeping on and off. A chip with a choice reads the choice.
import { useMemo } from 'react'
import { Check } from '../../ui/icons'
import { tr, useTr } from '../../ui/tr'
import { CheckChip } from '../activity/ActivityFilters'
import { decisions, filtersActive, groups, NO_FILTERS, type ActivityDecisionGroup, type AuditFilterState, type AuditGroup } from './model'

interface Facets {
  sites?: ReadonlyArray<{ host: string }>
  groups?: ReadonlyArray<{ id: AuditGroup }>
  chats?: ReadonlyArray<{ chatId: string; title: string }>
}

/** `recordings`: the Recordings view filters by Site and Chat only (what a picture was of, and whose); the step-level chips (Action, Decision) have nothing to say about a whole recording. */
export function AuditFilters({ value, onChange, facets, chats = false, quiet, recordings = false }: { value: AuditFilterState; onChange: (next: AuditFilterState) => void; facets?: Facets; chats?: boolean; quiet?: { on: boolean; onChange: (on: boolean) => void }; recordings?: boolean }) {
  useTr()
  const sites = useMemo(() => [...new Set([...(facets?.sites?.map((s) => s.host) ?? []), ...value.sites])].map((h) => ({ id: h, label: h })), [facets, value.sites])
  const present = facets?.groups ? new Set<string>([...facets.groups.map((g) => g.id), ...value.groups]) : undefined
  const groupOptions = groups().filter((g) => !present || present.has(g.id))
  const chatOptions = useMemo(() => {
    const known = new Map((facets?.chats ?? []).map((c) => [c.chatId, c.title || tr('al.f.untitled')]))
    return [...known].map(([id, label]) => ({ id, label })).concat(value.chats.filter((id) => !known.has(id)).map((id) => ({ id, label: tr('al.f.another') })))
  }, [facets, value.chats])
  const none = tr('al.f.none')
  return (
    <div className="ap-activity__chips" role="group" aria-label={tr('al.f.group')}>
      <CheckChip all={tr('al.f.allSites')} many={(count) => tr('al.f.nSites', { count })} label={tr('al.f.site')} options={sites} value={value.sites} onChange={(s) => onChange({ ...value, sites: s })} findLabel={tr('al.f.findSite')} noneLabel={none} />
      {!recordings && <CheckChip all={tr('al.f.allActions')} many={(count) => tr('al.f.nActions', { count })} label={tr('al.f.action')} options={groupOptions} value={value.groups} onChange={(g) => onChange({ ...value, groups: g as AuditGroup[] })} noneLabel={none} />}
      {!recordings && <CheckChip all={tr('al.f.allDecisions')} many={(count) => tr('al.f.nDecisions', { count })} label={tr('al.f.decision')} options={decisions()} value={value.decisions} onChange={(d) => onChange({ ...value, decisions: d as ActivityDecisionGroup[] })} noneLabel={none} />}
      {chats &&<CheckChip all={tr('al.f.allChats')} many={(count) => tr('al.f.nChats', { count })} label={tr('al.f.chat')} options={chatOptions} value={value.chats} onChange={(c) => onChange({ ...value, chats: c })} findLabel={tr('al.f.findChat')} noneLabel={none} />}
      {quiet && (
        <button type="button" className="ap-activity__chip" data-on={quiet.on || undefined} aria-pressed={quiet.on} onClick={() => quiet.onChange(!quiet.on)} title={tr('al.f.quietTitle')}>
          <span>{tr('al.f.quiet')}</span>
          {quiet.on && <Check size={12} aria-hidden="true" />}
        </button>
      )}
      {filtersActive(value) && <button type="button" className="ap-activity__clear" onClick={() => onChange(NO_FILTERS)}>{tr('al.clearFilters')}</button>}
    </div>
  )
}
