/** A new tab opened while the address field is not on screen (Seamless's sidebar or bar away): the caret goes to the New Tab page's own search box, so typing
 * shows there at once; nothing is raised and no bar drops in. The field is found in the interface document (the New Tab page is drawn there). A page that has
 * no search box (its module turned off) or is not a New Tab page leaves things as they were: the toolbar comes and takes the focus (ui/useNewTabReveal.ts). */
/** Frames to wait for the New Tab page to be drawn before giving up (a page that is not coming is no New Tab page). */
export const pageSearchWait = 30;

export interface PageSearch { field: HTMLInputElement | null; /** the New Tab page is drawn and has no search box */ pagePresent: boolean }

/** The search box of the New Tab page now on screen, whether it is drawn, and when it is drawn without one. */
export function newTabSearchField(doc: Pick<Document, 'querySelector'>): PageSearch {
  const page = doc.querySelector('.nt-page');
  const field = page?.querySelector<HTMLInputElement>('.nt-search input') ?? null;
  return { field, pagePresent: Boolean(page) && !field };
}
