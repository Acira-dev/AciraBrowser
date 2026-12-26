// SPDX-License-Identifier: AGPL-3.0-only
// Stream G panel feature: Settings > Memory, the "Remember this?" card (`memory.proposed`), and `MemoryChip` for the
// composer's chip row (REQUEST to U: render <MemoryChip chatId={...} /> there; PanelFeature has no chip slot).
import type { PanelFeature } from '../../app/registry'
import { MemoryProposedEvent } from './MemoryCards'
import { MemorySection } from './MemorySection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'memory',
    title: tr("aciraSettings.memory"),
    description: tr("pn.memory.whatYouToldAciraTo"),
    Component: MemorySection,
  },
  eventRenderers: { 'memory.proposed': MemoryProposedEvent },
}

export { MemoryChip, MemoryProposedEvent } from './MemoryCards'
export { MemorySection } from './MemorySection'
export * from './model'
