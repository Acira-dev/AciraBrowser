// SPDX-License-Identifier: AGPL-3.0-only
// The one-line promise of first-run "Use your Acira account", read from what the deployment really offers (free monthly allowance, free trial),
// so it never says the AI is included "only with Pro" when a free allowance exists. Falls back to a neutral sentence while loading or offline.
import { useEffect, useState } from 'react'
import { accountApi } from './api'
import { offerText } from './model'

export function useOfferText(): string {
  const [text, setText] = useState(() => offerText(null))
  useEffect(() => {
    let alive = true
    accountApi.info().then(info => { if (alive) setText(offerText(info.offer)) }).catch(() => undefined)
    return () => { alive = false }
  }, [])
  return text
}
