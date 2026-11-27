/** Easy Files: the file name under a tile. One line when it fits, two when it fits in two; a longer one keeps its start on the first line and its end (so the extension) on the second, after
 *  an ellipsis. Pure: the caller measures. */
const graphemes = (text: string): string[] => typeof Intl.Segmenter === 'function' ? Array.from(new Intl.Segmenter().segment(text), part => part.segment) : Array.from(text);

/** The most of `count` pieces `make` can put on a line (at least one, so a very narrow line still shows something). */
function most(count: number, make: (n: number) => string, fits: (text: string) => boolean) {
  let low = 1, high = count, best = 1;
  while (low <= high) { const middle = (low + high) >> 1; if (fits(make(middle))) { best = middle; low = middle + 1; } else high = middle - 1; }
  return best;
}

export function nameLines(name: string, width: number, measure: (text: string) => number): string[] {
  const text = name.replace(/\s+/g, ' ').trim(), fits = (line: string) => measure(line) <= width;
  if (!text || width <= 0 || fits(text)) return [text];
  const chars = graphemes(text), start = (n: number) => chars.slice(0, n).join('');
  const full = most(chars.length - 1, start, fits);
  // The first line ends after a space or - _ . when that still keeps most of it.
  let soft = full;
  for (let n = full; n >= Math.ceil(full * 0.6); n--) if (/[\s\-_.]/.test(chars[n - 1])) { soft = n; break; }
  for (const cut of soft === full ? [full] : [soft, full]) {
    const rest = chars.slice(cut).join('').trim();
    if (fits(rest)) return [start(cut).trim(), rest];
  }
  const tail = chars.slice(soft), end = (n: number) => '…' + tail.slice(tail.length - n).join('');
  return [start(soft).trim(), end(most(tail.length, end, fits))];
}
