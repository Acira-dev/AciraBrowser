// SPDX-License-Identifier: AGPL-3.0-only
/* USAGE: level 1 of the model menu gets one compact bar per window under the AI's name (LEVELS: the same UsageBar as Settings, compact: "5-hour limit [bar] 6% used"; the reset time is the tooltip).
 * Nothing when the connection reports nothing. The menu asks the runtime to read the provider's own usage endpoint once when it opens (throttled there to once a minute per connection). */
import { useEffect } from 'react';
import { useT } from '../../i18n';
import { loadUsage, shownWindows, staleText, useUsageReport, usageKeyOf } from './usage';
import { UsageBar } from './UsageBar';
import './usage.css';

export function UsageLines({ connection }: { connection?: string }) {
  const t = useT();
  const key = usageKeyOf(connection);
  const view = useUsageReport(key)?.view;
  useEffect(() => { void loadUsage({ refresh: true, force: true }); }, [key]);
  const windows = shownWindows(view).slice(0, 3);
  if (!view || windows.length === 0) return null;
  const stale = staleText(t as never, view);
  return (
    <div className="us-lines" data-stale={view.state === 'stale' ? '' : undefined}>
      {windows.map(w => <UsageBar key={w.id} w={w} t={t as never} compact />)}
      {stale && <p className="us-line us-line--stale">{stale}</p>}
    </div>
  );
}
