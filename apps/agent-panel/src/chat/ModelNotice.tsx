// SPDX-License-Identifier: AGPL-3.0-only
// R101 E5 (spec 2.7, board 09): when the person switches the AI between turns the thread says so, centred, as a notice and not as a message:
// THE divider, an info glyph and "Model changed to X", THE divider. It carries no action and the AI never sees it as the person's words (the runtime
// tells the model itself). Rendered between two turns, after the run that was the latest when the switch was made.
import { Info } from '@/ui/icons'

import { tr, trRich } from '../ui/tr'
export function ModelNotice({ label }: { label: string }) {
  return (
    <div className="ap-modelnote" role="separator" aria-label={tr("pn.chat.ModelNotice.modelChangedTo2", { label: label })} data-testid="model-divider">
      <span className="ap-modelnote__line"><Info size={14} /><span className="ap-modelnote__text">{trRich("pn.chat.ModelNotice.modelChangedTo", { b: <b>{label}</b> })}</span></span>
    </div>
  )
}
