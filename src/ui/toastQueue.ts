import type { BrowserSnapshot, ToastAction } from '../runtime/types';

/** Bible §4 Toast: at most three on screen, newest at the bottom; each row is 44px with a 1px rule between rows. */
export const toastLimit = 3, toastRowHeight = 44;
export interface QueuedToast { key: number; id: number; text: string; action?: ToastAction; tone?: 'error' | 'info'; /** Beta 14 R (screenshot): a second action, a second line and a small picture. */ action2?: ToastAction; detail?: string; image?: string;
  /** The profile on screen when it came. With profiles as spaces another profile can come on screen in the same window (otherSpaceToasts). */
  profileId?: string;
  /** Beta 14.6: toasts of one group are one row (a download's "Downloading x", then "x downloaded"). */ group?: string }
type Incoming = NonNullable<BrowserSnapshot['toast']>;

/** The same undo batch ("2 tabs closed" after "Tab closed"), or the same plain text, updates its row instead of stacking. */
const sameToast = (row: QueuedToast, toast: Incoming) => row.action || toast.action
  ? JSON.stringify(row.action?.command) === JSON.stringify(toast.action?.command)
  : row.text === toast.text;

/** 17 Dec (founder; the co-founder's open problem 3): the notice of a task that waits for the person (src/ui/agentChats.ts questionToast) stays until the question is answered: its action is the
 *  one that opens the chat (`agent.chat.show`). No display time, kept when main takes the toast host down, never pushed out by newer toasts; it leaves when its chat no longer needs the person
 *  (answeredToasts), or when the person dismisses it or presses its Open. */
export const staysUntilAnswered = (row: { action?: ToastAction } | null | undefined): boolean => row?.action?.command?.type === 'agent.chat.show';
const questionChat = (row: { action?: ToastAction }): string => { const command = row.action?.command; return command?.type === 'agent.chat.show' ? command.chatId : ''; };
/** The question rows whose chat no longer needs the person (`needing`: the ids of the chats that do, from the chats feed; null until the feed has been read: nothing leaves then). */
export const answeredToasts = (list: QueuedToast[], needing: ReadonlySet<string> | null) => !needing ? [] : list.filter(row => staysUntilAnswered(row) && !needing.has(questionChat(row))).map(row => row.key);
/** What survives main taking the toast host down (a press in a page while a menu was up, a blur, a resize, a popup over it): the open questions. They are drawn again in a new host. */
export const keptOnRelease = (list: QueuedToast[]) => list.filter(row => staysUntilAnswered(row));

/** Adds main's newest toast. Returns the new list, the row's key (its timer), and the keys pushed past the limit (the oldest rows that are not an open question first). */
export function pushToast(list: QueuedToast[], toast: Incoming, profileId?: string): { list: QueuedToast[]; key: number; dropped: number[] } {
  const same = list.find(row => (toast.group !== undefined && row.group === toast.group) || sameToast(row, toast)), key = same ? same.key : toast.id;
  // Status toasts never reach the stack (they go to the pill lane), so only error/info tones are kept here.
  const entry: QueuedToast = { key, id: toast.id, text: toast.text, action: toast.action, ...(toast.group ? { group: toast.group } : {}), ...(toast.action2 ? { action2: toast.action2 } : {}), ...(toast.detail ? { detail: toast.detail } : {}), ...(toast.image ? { image: toast.image } : {}), ...(toast.tone === 'error' || toast.tone === 'info' ? { tone: toast.tone } : {}), ...(profileId ? { profileId } : {}) };
  const next = same ? list.map(row => row === same ? entry : row) : [...list, entry];
  const over = Math.max(0, next.length - toastLimit);
  if (!over) return { list: next, key, dropped: [] };
  // the order rows leave in: older plain rows first, then older questions, the newest row last
  const order = [...next.filter(row => row !== entry && !staysUntilAnswered(row)), ...next.filter(row => row !== entry && staysUntilAnswered(row)), entry];
  const gone = new Set(order.slice(0, over));
  return { list: next.filter(row => !gone.has(row)), key, dropped: next.filter(row => gone.has(row)).map(row => row.key) };
}

/** Main keeps its last toast in the snapshot, so a view that reloads (a language change, a crashed view brought back) finds it again.
 *  It is shown again unless it is spent: dismissed in this view before the reload (session storage outlives it), or older than its
 *  display time (ids are the clock time main raised it). An error has no display time: it stays until dismissed. */
export function toastSpentAtLoad(toast: { id: number; tone?: string; action?: unknown }, displayMs: number, now = Date.now(), storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.sessionStorage): boolean {
  try { if ((JSON.parse(storage?.getItem('acira-toast-dismissed') || '[]') as number[]).includes(toast.id)) return true; } catch { /* nothing remembered */ }
  return toast.tone !== 'error' && !staysUntilAnswered(toast as { action?: ToastAction }) && now - toast.id >= displayMs;
}
/** Toasts this view took down (×, Undo, a space change), remembered for its next reload; the last 20 are plenty. */
export function rememberDismissed(ids: number[], storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.sessionStorage) {
  if (!ids.length) return;
  try { const kept = JSON.parse(storage?.getItem('acira-toast-dismissed') || '[]') as number[]; storage?.setItem('acira-toast-dismissed', JSON.stringify([...kept, ...ids].slice(-20))); } catch { /* a reload may show it again */ }
}

/** Undo rows whose batch has left closed tabs (undone from the toast, Ctrl+Shift+T or another window) are spent. */
export const spentToasts = (list: QueuedToast[], closedTabs: BrowserSnapshot['closedTabs']) => list.filter(row => {
  const command = row.action?.command;
  return command?.type === 'tab.restore.batch' && !closedTabs.some(tab => tab.closedBatch === command.id);
}).map(row => row.key);

/** 14.10: a row whose action takes the person to a workspace ("…is ready. Your other tabs are in Main · Go back") is spent once that workspace is on screen,
 *  however they got there (the key, the sidebar): left up, it offered to go where they already were. */
export const arrivedToasts = (list: QueuedToast[], activeWorkspaceId: string | undefined) => !activeWorkspaceId ? [] : list.filter(row => {
  const command = row.action?.command;
  return command?.type === 'workspace.select' && command.id === activeWorkspaceId;
}).map(row => row.key);

/** Profiles as spaces: the rows that came while another profile was on screen (`profileId` '' once it is turned off). They leave when the
 *  space changes: a "Tab closed · Undo" left behind would reopen the other space's tab and jump back to it (QA #8). Rows of a window
 *  with workspaces have no profile and never leave this way. */
export const otherSpaceToasts = (list: QueuedToast[], profileId: string) => list.filter(row => row.profileId !== undefined && row.profileId !== profileId).map(row => row.key);

/** Errors and notices stay until dismissed or timed out and carry a × (bible §4); plain confirmations do not. */
export const dismissible = (tone?: string) => tone === 'error' || tone === 'info';

export const toastStackHeight = (rows: number) => rows * toastRowHeight + Math.max(0, rows - 1);

/** The room the native toast host keeps: it grows with the list in the same render and shrinks only when `kept` (the delayed copy) lets go.
 *  Reading the delayed copy alone left a new toast's first render with no room (a 0×0 host layout that main rejects). */
export const toastRoom = <T,>(list: T[], kept: T[]): T[] => list.length >= kept.length ? list : kept;

/** Main closes the toast overlay on a resize, a blur, a move, a click in the page and when a popup opens and closes over it, and from then on
 *  refuses that overlay id and every older one (createOverlayGuard). A host that sat over a website then holds a dead id: its rows are off
 *  screen for good, so they leave the list too. Left in, an error (it has no timer) kept the dead id for the whole session and no toast
 *  showed over a website again. In the page (an Acira page) nothing is hosted by main and nothing is lost. */
export const toastHostRefused = (overWebsite: boolean, hostId: number | undefined, dismissedId: number | undefined) =>
  overWebsite && hostId !== undefined && dismissedId !== undefined && dismissedId >= hostId;

/** The rows that show exactly `text`: a notice that is only true while something holds (Seamless's first-use tip) leaves with it. */
export const toastKeysSaying = (list: QueuedToast[], text: string) => list.filter(row => row.text === text).map(row => row.key);
