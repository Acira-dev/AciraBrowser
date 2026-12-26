// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Integrations: everything that connects Acira to other apps and to your phone, in one place.
//   1. Connect many apps at once (Klavis, Pipedream, Composio, Zapier)
//   2. Google and Microsoft 365 accounts
//   3. Chat with Acira from Telegram, Slack or Discord
//   4. Browse more connectors (official MCP Registry)
//   5. Apps and MCP servers you added yourself live in Settings > Connectors (right above this section)
import { HowItWorks } from '../../settings/HowItWorks'
import { useCallback, useEffect, useRef, useState } from 'react'
import { call } from '../agents/model'
import { AccountsGroup } from './AccountsGroup'
import { ChannelsGroup } from './ChannelsGroup'
import './integrations.css'
import { normalizeOverview, type Overview } from './model'
import { PlatformsGroup } from './PlatformsGroup'
import { RegistryGroup } from './RegistryGroup'

import { tr } from '../../ui/tr'
export function IntegrationsSection() {
  const [data, setData] = useState<Overview | undefined>()
  const [failed, setFailed] = useState<string | undefined>()
  /** When the overview was read, so the seconds main reported for a used-up daily allowance can be turned into a clock time. */
  const [readAt, setReadAt] = useState(() => Date.now())
  /** R101 parity: main says whether "Browse more connectors" is offered (in neither BrowserOS nor Aside; packages/agent-core/src/ours-only.ts). Shown unless main says no. */
  const [showRegistry, setShowRegistry] = useState(true)
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    const out = await call<Record<string, unknown>>('integrations.list', {})
    if (!mounted.current) return
    if (!out.ok) return setFailed(out.message)
    setShowRegistry(out.registry !== false)
    const next = normalizeOverview(out)
    if (next) {
      setData(next)
      setReadAt(Date.now())
      setFailed(undefined)
    }
  }, [])

  // Acira's daily allowance for managed connectors is used up: until it resets nothing here polls or retries; at the reset the overview is simply read again
  const limit = data?.cloud.limit
  const limitedUntil = limit ? readAt + limit.retryAfterSec * 1000 : undefined
  useEffect(() => {
    if (limitedUntil === undefined) return
    const t = setTimeout(() => void refresh(), Math.max(1000, limitedUntil - Date.now() + 1000))
    return () => clearTimeout(t)
  }, [limitedUntil, refresh])

  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => {
      mounted.current = false
    }
  }, [refresh])

  if (!data) return failed ? <p className="ap-int__problem" role="alert">{failed}</p> : <p className="ap-muted">{tr("pn.integrations.IntegrationsSection.loadingIntegrations")}</p>

  return (
    <div className="ap-int" data-testid="integrations-section">
      <HowItWorks>
      <p className="ap-int__lead">
        {tr("pn.integrations.IntegrationsSection.connectAciraToYourApps")}
      </p>
      </HowItWorks>

      {data.platforms.length > 0 && (
        <>
          <h4 className="ap-int__h">{tr("pn.integrations.IntegrationsSection.connectManyAppsAtOnce")}</h4>
          <PlatformsGroup platforms={data.platforms} onChanged={refresh} {...(limit ? { limit } : {})} {...(limitedUntil !== undefined ? { limitedUntil } : {})} />
        </>
      )}

      <h4 className="ap-int__h">{tr("pn.integrations.IntegrationsSection.googleAndMicrosoft365")}</h4>
      <AccountsGroup accounts={data.accounts} onChanged={refresh} />

      <h4 className="ap-int__h">{tr("pn.integrations.IntegrationsSection.chatWithAciraFromYour")}</h4>
      <ChannelsGroup channels={data.channels} onChanged={refresh} />

      {showRegistry ? (
        <>
          <h4 className="ap-int__h">{tr("pn.integrations.IntegrationsSection.browseMoreConnectors")}</h4>
          <RegistryGroup onChanged={refresh} />
        </>
      ) : null}

    </div>
  )
}
