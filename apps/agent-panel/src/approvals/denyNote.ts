// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FB (U2-01): the words a person sent with Deny ("Use the search box instead"). The engine receives them with the answer; this keeps them
// for the record line in the thread ("You told Acira: ...") for as long as the panel lives. They are the person's own text, shown as a quoted value.
const notes = new Map<string, string>()

export function rememberDenyNote(approvalId: string, text: string): void {
  const t = text.replace(/\s+/g, ' ').trim().slice(0, 300)
  if (t) notes.set(approvalId, t)
}

export const denyNoteOf = (approvalId: string): string | undefined => notes.get(approvalId)
