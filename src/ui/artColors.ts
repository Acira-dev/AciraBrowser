import { useEffect, useState } from 'react';
import { sampleColors } from './artColorSample';
import builtIn from './artColorTable.json';

const cache = new Map<string, string[]>();
/** 14.7 (RAM): the built-in pictures' colours are read once, when the app is built (scripts/generate-art-colors.cjs, with the same code). Reading them here decoded
 *  the 2,560-pixel original, beside the smaller picture the frame shows, and the interface then held about 26 MB of it with or without a New Tab open. A picture that
 *  is not in the table (the person's own, a collection's) is read here as before. */
const known = new Map<string, string[]>(Object.entries(builtIn.pictures).map(([src, entry]) => [src, entry.colors]));

/** Dominant colors of a same-origin image for the new-tab glow. Falls back to the catalog's average color; never throws. */
export function useArtColors(src: string, fallback?: string, enabled = true): string[] {
  const [colors, setColors] = useState<string[]>(() => cache.get(src) ?? (fallback ? [fallback] : []));
  useEffect(() => {
    if (!enabled) return;
    const read = cache.get(src);
    if (read) { setColors(read); return; }
    const listed = known.get(src);
    if (listed?.length) { cache.set(src, listed); setColors(listed); return; }
    let live = true;
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      try {
        const found = sampleColors(image, 3);
        if (found.length) cache.set(src, found);
        if (live) setColors(found.length ? found : fallback ? [fallback] : []);
      } catch {
        if (live && fallback) setColors([fallback]);
      }
    };
    image.onerror = () => { if (live && fallback) setColors([fallback]); };
    image.src = src;
    return () => { live = false; };
  }, [src, fallback, enabled]);
  return colors;
}
