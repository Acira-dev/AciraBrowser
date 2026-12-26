// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only (round 101, UI-3): the permission card in the thread's own frame (scroller, dock, composer) with the engine's `groups`, a 13-rule fixture and a suggested (looser) offer,
// so the card can be judged at any width and height, both themes, and the sticky footer checked at every scroll position.
// `npm run dev` -> /r101.html?card=13|3&theme=dark|light&w=368&h=520
import type { CardRow, PermissionCard as PermissionCardData, Rule } from '@contracts'
import { createRoot } from 'react-dom/client'
import '@browser/fonts.css'
import 'virtual:browser/root-tokens.css'
import '@browser/styles/buttons.css'
import '@browser/styles/kbd.css'
import '@browser/styles/panels.css'
import '@browser/styles/transient.css'
import '@browser/components/PanelParts.css'
import '@browser/components/Segmented.css'
import '@browser/components/LineIcon.css'
import 'virtual:browser/agent.css'
import '@browser/styles/box-field.css'
import '@browser/styles/active-border.css'
import '@browser/styles/neutral-primary.css'
import '../ui/styles.css'
import '../ui/page.css'
import '../ui/thread.css'
import '../ui/cards.css'
import '../chat/composer.css'
import '../ui/r101.css'
import '../ui/r101-card.css'
import { PermissionCard } from '../permissions/PermissionCard'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { applyAppearance } from '../ui/tokens'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })

const BOOKING = 'https://booking.com', MAPS = 'https://google.com/maps'
const rule = (over: Partial<Rule>): Rule => ({ id: 'r' + Math.random().toString(36).slice(2, 8), revision: 1, layer: 'task', scope: 'website', origin: BOOKING, actionClass: 'read', decision: 'allow', locked: false, source: 'from_message', createdAt: 0, ...over } as Rule)
const row = (r: Rule, label: string, source: CardRow['source'], extra: Partial<CardRow> = {}): CardRow => ({ rule: r, provenance: 'acira_default', suggested: false, source, label, ...(r.origin ? { site: r.origin } : {}), ...extra } as CardRow)
const g = (rows: CardRow[], site?: string, label?: string) => ({ ...(site ? { site } : {}), label: label ?? (site ? site : 'All websites'), ruleIds: rows.map(r => r.rule.id) })

const booking: CardRow[] = [
  row(rule({ actionClass: 'purchase', decision: 'ask', locked: true, layer: 'default' }), 'Pay or buy', 'your_rule', { lockedReason: 'Acira always asks before paying.' }),
  row(rule({ actionClass: 'credential_entry', decision: 'ask', layer: 'default' }), 'Enter a password', 'default'),
  row(rule({ actionClass: 'submit_form', decision: 'allow' }), 'Submit forms', 'your_request'),
  row(rule({ actionClass: 'send_message', decision: 'block', layer: 'default' }), 'Send messages', 'default'),
  row(rule({ actionClass: 'delete', decision: 'block', layer: 'user' }), 'Delete things', 'your_rule'),
]
const maps: CardRow[] = [
  row(rule({ origin: MAPS, actionClass: 'read', decision: 'allow' }), 'Read pages', 'your_request'),
  row(rule({ origin: MAPS, actionClass: 'file_download', decision: 'allow', source: 'ai_suggested' }), 'Download files', 'suggested', { suggested: true, provenance: 'ai_suggestion' }),
  row(rule({ origin: MAPS, actionClass: 'post_public', decision: 'ask', layer: 'default' }), 'Post in public', 'default'),
]
const everywhere: CardRow[] = [
  row(rule({ scope: 'general', origin: undefined, actionClass: 'transfer', decision: 'ask', locked: true, layer: 'default' }), 'Move money', 'default', { lockedReason: 'Acira always asks before moving money.' }),
  row(rule({ scope: 'general', origin: undefined, actionClass: 'subscribe', decision: 'ask', layer: 'default' }), 'Subscribe', 'default'),
  row(rule({ scope: 'general', origin: undefined, actionClass: 'account_change', decision: 'ask', layer: 'default' }), 'Change account settings', 'default'),
  row(rule({ scope: 'general', origin: undefined, actionClass: 'file_upload', decision: 'ask', layer: 'default' }), q.has('long') ? 'Upload files and a very long name that must end in an ellipsis' : 'Upload files', 'default'),
  row(rule({ scope: 'general', origin: undefined, actionClass: 'read', decision: 'allow', layer: 'default' }), 'Read pages', 'default'),
]
const all13 = [...booking, ...maps, ...everywhere]
const card: PermissionCardData = {
  cardId: 'c1', runId: 'r1', revision: 1, sites: [BOOKING, MAPS], profiles: [], hiddenDefaults: 0, state: 'draft', raisedBy: q.get('by') === 'model' ? 'model' : 'engine',
  rows: q.get('card') === '3' ? booking.slice(0, 3) : all13,
  groups: q.get('card') === '3' ? [g(booking.slice(0, 3), BOOKING)] : [g(booking, BOOKING), g(maps, MAPS), g(everywhere)],
} as PermissionCardData

const w = Number(q.get('w') ?? 368), h = Number(q.get('h') ?? 640)
document.body.style.margin = '0'
createRoot(document.getElementById('root')!).render(
  <div className="ap-app" data-surface="side" style={{ width: w, height: h }}>
    <header className="ap-header"><span className="ap-header__chip"><span>Lisbon hotel for March</span></span></header>
    <main className="ap-main">
      <div className="ap-chat">
        <div className="ap-chat__body">
          <div className="ap-messages-wrap">
            <div className="ap-messages" role="log">
              <article className="ap-turn">
                <div className="ap-bubble ap-bubble--user"><p className="ap-bubble__text">Book me a quiet hotel in Lisbon for 12 to 14 March, near the river.</p></div>
                <PermissionCard card={card} chatId="c1" interactive />
              </article>
            </div>
          </div>
        </div>
        <footer className="ap-dock">
          <form className="ap-composer"><div className="ap-composer__box"><textarea className="ap-composer__input" placeholder="Reply to Acira" rows={1} /></div></form>
        </footer>
      </div>
    </main>
  </div>,
)
