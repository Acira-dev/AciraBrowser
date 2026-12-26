/** Text typed in the address field and not yet gone to, kept for the tab it was typed in: leaving the tab and coming back shows it again, as it was. (The window has one
 *  address field; before this, any tab change replaced its text with the new tab's address and the typed text was gone.) */
export type AddressDraft = { text: string; url: string };

const shownFor = (url: string) => (url === 'acira://new' ? '' : url);

/** What to keep of the field when the tab is left: the typed text, unless nothing was typed (`typed` null) or it is just the page's own address. */
export function draftToKeep(typed: string | null, url: string): AddressDraft | null {
  return typed !== null && typed !== '' && typed !== shownFor(url) ? { text: typed, url } : null;
}

/** The text to put back on return: the kept one, while the tab still shows the page it was typed on (a page that moved on meanwhile shows its new address). */
export function draftFor(drafts: ReadonlyMap<string, AddressDraft>, tabId: string, url: string): string | null {
  const kept = drafts.get(tabId);
  return kept && kept.url === url ? kept.text : null;
}
