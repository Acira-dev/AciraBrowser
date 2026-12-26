// SPDX-License-Identifier: AGPL-3.0-only
// DSNB3 05: the ONE wording of "say what to do instead": the approval card's button, its More item and the composer's hint under the card all read the same
// (the AI's short name when it is known, Acira when it is not): one card never says "Tell Acira" and "Tell Claude" at once.
import { tr } from '../ui/tr'

export const tellInsteadWords = (ai: string): string => (ai ? tr('pn.approvals.ApprovalCard.tellAiWhatToDo', { ai }) : tr('pn.approvals.ApprovalCard.tellAciraWhatToDo'))
