import { useSyncExternalStore } from 'react';

/**
 * The Link preview marker (item 17). While a Link preview (Peek) is open from a tab or a favorite tile, a small page card with the
 * preview site's icon slides out beside that source's icon in the sidebar; when the preview closes the card slides back. This file
 * holds what the sidebar needs to draw it: which tab the open preview came from, the page's icon, whether it is still loading, and
 * the preview that just closed (kept a moment so the card has something to slide back with).
 *
 * Main sends `peek-state` on every change (desktop/rewind/peek.cjs, `publish`): `peek` is null while none is shown. A preview is hidden
 * as soon as its tab stops being the active one (14.6: it stays with its tab and comes back with it), so the marker only ever shows on
 * the current tile or row. `parked` lists the hidden previews that play or have paused a sound: their now-playing cards stay.
 */
/** `media`, `mediaAt`, `muted`, `mediaId` and `title`: what the preview's page plays, for the now-playing card (ui/previewMedia.ts); absent while it plays nothing. */
export interface PeekMarker { sourceTabId: string; url: string; favicon: string; loading: boolean; media?: 'playing' | 'paused'; mediaAt?: number; muted?: boolean; mediaId?: string; title?: string }
export interface PeekMarkerState { open: PeekMarker | null; leaving: PeekMarker | null }

/** How long a closed preview's card stays mounted: a little over its slide back (172 ms base, 220 ms in Premium). */
export const PEEK_MARKER_LEAVE_MS = 320;
const MAX_ICON = 65536;

/** What a `peek-state` event says: undefined when `raw` is not one, null for "no preview open", else the preview. Pure. */
export function peekMarkerFromEvent(raw: unknown): PeekMarker | null | undefined {
  if (!raw || typeof raw !== 'object' || (raw as { type?: unknown }).type !== 'peek-state') return undefined;
  return peekMarkerFromState((raw as { peek?: unknown }).peek);
}
/** The same for the `{ peek }` main answers a `peek.state` request with. Pure. */
export function peekMarkerFromState(peek: unknown): PeekMarker | null {
  if (!peek || typeof peek !== 'object') return null;
  const p = peek as { sourceTabId?: unknown; url?: unknown; favicon?: unknown; loading?: unknown; media?: unknown; mediaAt?: unknown; muted?: unknown; mediaId?: unknown; title?: unknown };
  if (typeof p.sourceTabId !== 'string' || !p.sourceTabId || p.sourceTabId.length > 200) return null;
  const url = typeof p.url === 'string' && p.url.length <= 4096 ? p.url : '';
  const favicon = typeof p.favicon === 'string' && p.favicon.length <= MAX_ICON && /^(https?:|data:image\/)/i.test(p.favicon) ? p.favicon : '';
  const marker: PeekMarker = { sourceTabId: p.sourceTabId, url, favicon, loading: p.loading === true };
  if ((p.media === 'playing' || p.media === 'paused') && typeof p.mediaId === 'string' && p.mediaId.length <= 220) {
    marker.media = p.media; marker.mediaId = p.mediaId; marker.mediaAt = typeof p.mediaAt === 'number' && Number.isFinite(p.mediaAt) ? p.mediaAt : 0; marker.muted = p.muted === true;
    marker.title = typeof p.title === 'string' ? p.title.slice(0, 300) : '';
  }
  return marker;
}

/** The state after a preview opens, changes or closes (`next` null). Pure: the clock that ends `leaving` is the store's. */
export function peekMarkerReduce(state: PeekMarkerState, next: PeekMarker | null): PeekMarkerState {
  if (!next) return state.open ? { open: null, leaving: state.open } : state;
  const replaced = state.open && state.open.sourceTabId !== next.sourceTabId ? state.open : null;
  const leaving = replaced ?? (state.leaving?.sourceTabId === next.sourceTabId ? null : state.leaving);
  const same = state.open && state.open.sourceTabId === next.sourceTabId && state.open.url === next.url && state.open.favicon === next.favicon && state.open.loading === next.loading && state.open.media === next.media && state.open.mediaAt === next.mediaAt && state.open.muted === next.muted && state.open.title === next.title;
  return same && leaving === state.leaving ? state : { open: next, leaving };
}

/** What a tab's row or a favorite's tile draws: the card, open (sliding out) or leaving (sliding back), or nothing. Pure. */
export function peekMarkerFor(state: PeekMarkerState, tabId: string | undefined): { open: boolean; marker: PeekMarker } | null {
  if (!tabId) return null;
  if (state.open?.sourceTabId === tabId) return { open: true, marker: state.open };
  if (state.leaving?.sourceTabId === tabId) return { open: false, marker: state.leaving };
  return null;
}

/** The hidden previews that have a sound, as the same markers (`parked` of the event or of the `peek.state` answer). Pure. */
export function parkedPreviewsFrom(raw: unknown): PeekMarker[] {
  const list = raw && typeof raw === 'object' ? (raw as { parked?: unknown }).parked : undefined;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 24).map(peekMarkerFromState).filter((marker): marker is PeekMarker => !!marker?.media);
}
let parked: PeekMarker[] = [];
const sameParked = (a: PeekMarker[], b: PeekMarker[]) => a.length === b.length && a.every((m, i) => { const n = b[i]!; return m.sourceTabId === n.sourceTabId && m.url === n.url && m.favicon === n.favicon && m.media === n.media && m.mediaAt === n.mediaAt && m.muted === n.muted && m.title === n.title; });
/** Apply the hidden previews' list; listeners wake only when it changes. */
export function noteParkedPreviews(next: PeekMarker[]): void { if (sameParked(parked, next)) return; parked = next; emit(); }
export const parkedPreviewsSnapshot = (): PeekMarker[] => parked;

let state: PeekMarkerState = { open: null, leaving: null };
const listeners = new Set<() => void>();
let leaveTimer: ReturnType<typeof setTimeout> | undefined;
let stop: (() => void) | undefined;
const emit = () => { for (const listener of [...listeners]) listener(); };

/** Apply one preview change (null: closed) and, when a card is left sliding back, end it after PEEK_MARKER_LEAVE_MS. */
export function notePeekMarker(next: PeekMarker | null): void {
  const after = peekMarkerReduce(state, next);
  if (after === state) return;
  const leavingChanged = after.leaving !== state.leaving;
  state = after;
  if (leavingChanged) {
    clearTimeout(leaveTimer);
    if (state.leaving) { const gone = state.leaving; leaveTimer = setTimeout(() => { if (state.leaving === gone) { state = { ...state, leaving: null }; emit(); } }, PEEK_MARKER_LEAVE_MS); }
  }
  emit();
}
/** Test hook: back to nothing open. */
export function resetPeekMarker(): void { clearTimeout(leaveTimer); state = { open: null, leaving: null }; parked = []; emit(); }
export const peekMarkerSnapshot = (): PeekMarkerState => state;

type Bridge = { subscribeBrowser?: (listener: (event: unknown) => void) => () => void; peek?: (request: { type: 'peek.state' }) => Promise<{ peek?: unknown; parked?: unknown } | undefined> };
/** Listen to main while anything draws a marker; ask once for a preview that is already open (a window that reloaded its interface). */
function start(): void {
  if (stop || typeof window === 'undefined') return;
  const bridge = (window as unknown as { acira?: Bridge }).acira;
  if (!bridge?.subscribeBrowser) return;
  const off = bridge.subscribeBrowser(event => { const next = peekMarkerFromEvent(event); if (next !== undefined) { notePeekMarker(next); noteParkedPreviews(parkedPreviewsFrom(event)); } });
  let alive = true;
  void bridge.peek?.({ type: 'peek.state' }).then(answer => { if (alive && answer && !state.open) { const open = peekMarkerFromState(answer.peek); if (open) notePeekMarker(open); noteParkedPreviews(parkedPreviewsFrom(answer)); } }).catch(() => {});
  stop = () => { alive = false; off(); stop = undefined; };
}
export function subscribePeekMarker(listener: () => void): () => void {
  listeners.add(listener); start();
  return () => { listeners.delete(listener); if (!listeners.size) stop?.(); };
}
/** The open and the leaving preview, as the sidebar's tiles and rows read them. */
export function usePeekMarkerState(): PeekMarkerState { return useSyncExternalStore(subscribePeekMarker, peekMarkerSnapshot, peekMarkerSnapshot); }
/** The hidden previews with a sound, for the now-playing card (ui/previewMedia.ts). */
export function useParkedPreviews(): PeekMarker[] { return useSyncExternalStore(subscribePeekMarker, parkedPreviewsSnapshot, parkedPreviewsSnapshot); }
