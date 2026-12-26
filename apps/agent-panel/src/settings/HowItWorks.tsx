// SPDX-License-Identifier: AGPL-3.0-only
// 90-target-design.md §11 G1 (copy budget): a settings page is a title, one description line and its rows; everything a
// person may want to read about how it works sits in ONE closed disclosure at the end of the page (12.5/18 fg-2 inside); R101 UI-2: drawn as the browser's own fold row (SettingsFold).
import type { ReactNode } from 'react'
import { SettingsFold } from './SettingsFold'

import { tr } from '../ui/tr'
export function HowItWorks({ children, title = tr("pn.settings.HowItWorks.howThisWorks") }: { children: ReactNode; title?: string }) {
  return (
    <SettingsFold title={title} quiet className="ap-how" sectionClass="ap-how-fold">
      <div className="ap-how__body">{children}</div>
    </SettingsFold>
  )
}
