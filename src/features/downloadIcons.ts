import { useEffect, useState } from 'react';
import type { BrowserDownload, ServiceRequest, ServiceResult } from '../runtime/types';
import { runtime } from '../runtime/client';

/** Main's downloads.icons (desktop/browser-services/file-icons.cjs): the system's own icon of each finished file still on disk. */
type FileIconsRequest = { type: 'downloads.icons'; ids: string[] };
type FileIconsResult = ServiceResult & { fileIcons?: Record<string, string> };

const PNG = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
/** One answer per file (its record, path and end), null when the system had none: asked once a session. */
const known = new Map<string, string | null>();
const waiting = new Map<string, Set<() => void>>();
let batch: Map<string, string> | null = null;

/** What a record's icon is kept under: a file saved again under the same id asks again. */
const keyOf = (item: BrowserDownload) => `${item.id}\0${item.path || ''}\0${item.endedAt || item.totalBytes || ''}`;
/** Only a finished file that is still there has an icon of its own; one still downloading, moved or deleted keeps the line glyph. */
export const hasOwnIcon = (item: BrowserDownload) => item.status === 'Ready' && !!item.canOpen;

function ask(item: BrowserDownload, done: () => void) {
  const key = keyOf(item);
  let set = waiting.get(key);
  if (set) { set.add(done); return; }
  waiting.set(key, set = new Set([done]));
  // The rows of one list ask together, in one request.
  if (!batch) {
    batch = new Map();
    queueMicrotask(() => {
      const asked = batch!; batch = null;
      const ids = [...asked.keys()];
      for (let at = 0; at < ids.length; at += 64) {
        const part = ids.slice(at, at + 64);
        void runtime.service({ type: 'downloads.icons', ids: part } satisfies FileIconsRequest as unknown as ServiceRequest)
          .then(result => (result as FileIconsResult).fileIcons || {}, () => ({} as Record<string, string>))
          .then(icons => {
            for (const id of part) {
              const k = asked.get(id)!, url = icons[id];
              known.set(k, typeof url === 'string' && PNG.test(url) ? url : null);
              const listeners = waiting.get(k); waiting.delete(k);
              listeners?.forEach(listener => listener());
            }
          });
      }
    });
  }
  batch.set(item.id, key);
}

/** The system's icon for a finished download (a PNG data URL), or undefined while it has none. */
export function useFileIcon(item: BrowserDownload): string | undefined {
  const own = hasOwnIcon(item), key = keyOf(item);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!own || known.has(key)) return;
    let alive = true;
    ask(item, () => { if (alive) redraw(n => n + 1); });
    return () => { alive = false; };
  }, [own, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return own ? known.get(key) || undefined : undefined;
}

/** For tests: forget every answer. */
export function forgetFileIcons() { known.clear(); waiting.clear(); batch = null; }
