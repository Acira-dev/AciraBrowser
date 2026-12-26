// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD7: one row of the plan card for a connected app the task will use ("Notion: read pages", "Linear: create and update issues"), from the person's own words, with the floors their words reach
// there ("Notion: delete pages: Will ask first"). Same row layout and decision menu as every rule of the card; the choice (Allow as asked, Ask every time, Block) is the run's rule for that app once the
// card is applied. The panel only proposes it (card.edit): the core keeps it on the card. An app that is not Checked by Acira has no Allow: it asks first for everything.
import type { CardApp, Decision } from '@contracts'
import { ShieldCheck } from '@/ui/icons'
import { useTr } from '../ui/tr'
import { ConnectorLogo } from '../features/connectors/ConnectorLogo'
import { DECISIONS, MayRow } from './MayRow'

export interface CardAppRowProps {
  app: CardApp
  /** The card is a draft the person can still change (before Run). */
  editable: boolean
  onChange: (decision: Decision) => void
}

/** The row's sentence: reads only, or what it changes (reading is implied). */
export function appRowKey(app: Pick<CardApp, 'families'>): 'say.app.row.read' | 'say.app.row.create' | 'say.app.row.update' | 'say.app.row.change' {
  const create = app.families.includes('create')
  const update = app.families.includes('update')
  return create && update ? 'say.app.row.change' : create ? 'say.app.row.create' : update ? 'say.app.row.update' : 'say.app.row.read'
}

export function CardAppRow({ app, editable, onChange }: CardAppRowProps) {
  const tr = useTr()
  const label = tr(appRowKey(app), { app: app.name, things: app.noun })
  return (
    <>
      <MayRow data-testid="app-row" data-role="app" data-app={app.app} data-source={app.verified ? 'your_request' : 'acira_default'}
        icon={<span data-testid="app-logo">{/* a brand logo only for a Checked-by-Acira connection (catalog id + pinned address); otherwise the letter tile */}<ConnectorLogo name={app.name} {...(app.verified && app.catalogId ? { catalogId: app.catalogId } : {})} /></span>}
        label={label} title={label} sub={app.verified ? tr('pn.permissions.CardRule.youAsked') : tr('say.app.ask_first')} why={app.verified ? undefined : tr('say.app.unchecked', { app: app.name })}
        decision={app.decision} choices={app.verified ? DECISIONS : ['ask', 'block']} editable={editable} onPick={onChange} />
      {/* one floor of an app ("Notion: delete pages: Will ask first"): said, never chosen here */}
      {app.floors.map(f => <MayRow key={f} data-testid="app-floor" data-role="app-floor" data-app={app.app} data-source="acira_default" icon={<ShieldCheck size={20} />} label={tr(`say.app.floor.${f}` as 'say.app.floor.delete', { app: app.name, things: app.noun })} sub={tr('say.app.ask_first')} decision="ask" editable={false} onPick={() => undefined} />)}
    </>
  )
}
