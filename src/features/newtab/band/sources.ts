import type { BandSource } from './types';
import { useUsageNoticeCard } from './usageNotice';
import { useBillboardCard } from './billboardCard';
import { useNoelOfferCard } from './noelOfferCard';
import { useAcceptedNoteCard } from './acceptedNote';

/** In priority order. The first source that returns a card wins: the usage notice is exempt from every limit and always comes first (brief section D).
 *  14.9 (founder, 8 Dec): an accepted report of this profile comes right after it (band/acceptedNote.ts), before announcements.
 *  The billboard (an earlier pass) adds `useBillboardCard` after it. The list is a constant, so each source is called on every render in the same order. */
export const BAND_SOURCES: readonly BandSource[] = [useUsageNoticeCard, useAcceptedNoteCard, useBillboardCard, useNoelOfferCard];
