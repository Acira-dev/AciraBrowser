// SPDX-License-Identifier: AGPL-3.0-only
// Premium pass (10 Dec): Acira has no AI of its own, so a sentence about what the connected AI did names it. The English of the sentences that have an {ai} twin (the twin's id is the sentence's id + "Ai"); say() writes the twin
// when the host has told the core which AI is connected (setSayAi), and the panel renders it in the person's language with the `ai` parameter. Same rules as SAY_EN: apps/agent-panel/src/ui/sayGuard.test.ts guards each id in all 13 catalogs.

export const SAY_AI_EN = {
  'say.notice.integrity_refusedAi': 'Acira refused to use a link or text from {site} on {to}: that page contained instructions aimed at {ai}',
  'say.why.integrity.after_markAi': 'Earlier in this task a page contained instructions aimed at {ai} (not yours), so Acira asks before anything consequential for the rest of the task.',
  'say.why.integrity.influencedAi': 'This step uses a page that contained instructions aimed at {ai} (not yours), so Acira asks before doing anything consequential with it.',
  'say.why.integrity.numberAi': 'Earlier in this chat a page contained instructions aimed at {ai} (not yours), and this number is not one you gave, so Acira asks before typing it.',
  'say.why.integrity.vault_pageAi': 'This page contained instructions aimed at {ai} (not yours). Check that this is the site you meant before Acira fills your saved login or card here.',
  'say.why.recipient_not_yoursAi': 'The recipient did not come from you (it came from a web page or from {ai}), so Acira asks before sending.',
} as const
