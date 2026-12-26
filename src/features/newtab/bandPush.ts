// The full-picture New Tab page and the notice card above it (NewTabPage.tsx, new-tab-page.css --nt-band-push).
/** 14.10: the extra top padding the full-picture page needs so its centred stack starts at `under` (the card's bottom + BAND_GAP, from the scroll area's top) or lower: 0 when it already does.
 *  With a top padding p the stack's top is p + max(0, (room - p - below - tall) / 2) (`room`: the scroll area's height, `below`: its bottom padding, `tall`: the stack's height); this is the least p. */
export function bandPushFor({ base, below, room, tall, under }: { base: number; below: number; room: number; tall: number; under: number }): number {
  const need = under > room - below - tall ? under : Math.max(base, 2 * under - room + below + tall);
  return Math.max(0, Math.ceil(need - base));
}
