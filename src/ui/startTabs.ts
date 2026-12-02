/** The tabs the interface started with, so that a tab opened since can be told from one that was already there (a restored one). Kept in memory only. */
let atStart: Set<string> | null = null;
/** The first state the interface is given says which tabs were already there; later ones change nothing. */
export function noteStartTabs(tabs: readonly { id: string }[] | undefined): void { if (!atStart && tabs) atStart = new Set(tabs.map(tab => tab.id)); }
export const openedSinceStart = (id: string): boolean => atStart !== null && !atStart.has(id);
