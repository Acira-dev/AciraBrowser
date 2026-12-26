/** A site icon's tone (the founder on try 34: on Neon Coast the AUB Nexus tab looked empty, its dark red icon on the dark red bar, sleeping): 'dark' when the icon is
 *  almost all dark, 'light' when it is almost all light, '' otherwise, whatever its hue. miniRail.ts `judge` only knew dark GREY icons and acted only in the closed Mini
 *  rail; this one is read for every site icon (components/SiteIdentityIcon.tsx), and icon-tone.css sets a dark icon off a dark bar and a light icon off a light one.
 *  Read once per picture on this computer from the image the browser already holds (16px drawing, opaque pixels only): nothing is fetched. */
export type IconTone = 'dark' | 'light' | '';

const tones = new Map<string, IconTone>();
const linear = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = (r: number, g: number, b: number) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

/** The rule, on the opaque pixels (alpha over 50 %): 'dark' when their mean luminance is at most 0.07 (under 1.6:1 against the darkest bars) and under 12 % of them are
 *  brighter than 0.25 (a light letter on a dark tile is seen on its own); 'light' when the mean is at least 0.6 and under 12 % are darker than 0.2. Fewer than 12 opaque
 *  pixels: ''. */
export function toneOfPixels(data: ArrayLike<number>): IconTone {
  let n = 0, sum = 0, bright = 0, dim = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const l = luminance(data[i], data[i + 1], data[i + 2]);
    n++; sum += l; if (l > 0.25) bright++; if (l < 0.2) dim++;
  }
  if (n < 12) return '';
  const mean = sum / n;
  if (mean <= 0.07 && bright / n < 0.12) return 'dark';
  if (mean >= 0.6 && dim / n < 0.12) return 'light';
  return '';
}

/** The tone already read for this picture, or undefined. */
export const knownTone = (src: string): IconTone | undefined => tones.get(src);

/** Reads a loaded icon's tone (kept per picture); '' for one that cannot be read (a picture from another origin). */
export function readTone(img: HTMLImageElement): IconTone {
  const src = img.currentSrc || img.src;
  if (!src) return '';
  const kept = tones.get(src);
  if (kept !== undefined) return kept;
  let tone: IconTone = '';
  try {
    const c = document.createElement('canvas'); c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (g && img.naturalWidth) { g.drawImage(img, 0, 0, 16, 16); tone = toneOfPixels(g.getImageData(0, 0, 16, 16).data); }
  } catch { tone = ''; }
  if (tones.size >= 512) tones.delete(tones.keys().next().value as string);
  tones.set(src, tone);
  return tone;
}
