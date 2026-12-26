// SPDX-License-Identifier: AGPL-3.0-only
/* The agent's own icons (the founder's design of 21 Dec 2026): one line of 1.9 on a 24 grid with round ends, and the body of the thing filled with the same ink at 24 %, so a glyph has two tones and no colour of its own.
 * `f` marks the filled body, `s` a solid part. Drawn for Acira; nothing here comes from an icon library. */
import type { CSSProperties } from 'react';
import { EditorShape, type EditorIconName } from '../../components/EditorGlyph';

const SHAPES = {
  again: "<path d=\"M19.5 12a7.5 7.5 0 1 1-2.3-5.4\"/><path d=\"M19.8 3.8v4.4h-4.4\"/>",
  bag: "<path class=\"f\" d=\"M5.7 8h12.6l1 10.2a2.6 2.6 0 0 1-2.6 2.9H7.3a2.6 2.6 0 0 1-2.6-2.9z\"/><path d=\"M8.7 10.6V7a3.3 3.3 0 0 1 6.6 0v3.6\"/>",
  bell: "<path class=\"f\" d=\"M6 10a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 15 6 10z\"/><path d=\"M10 20a2.2 2.2 0 0 0 4 0\"/>",
  bin: "<path class=\"f\" d=\"M6 7.5h12l-.8 11a2.5 2.5 0 0 1-2.5 2.3H9.3a2.5 2.5 0 0 1-2.5-2.3z\"/><path d=\"M4 7.3h16M9.3 7V5.2A1.7 1.7 0 0 1 11 3.5h2a1.7 1.7 0 0 1 1.7 1.7V7\"/>",
  bolt: "<path class=\"f\" d=\"M13.2 2.9 5.2 13.4h5.6l-.9 7.7 8.7-11.2h-5.9z\"/>",
  brain: "<circle class=\"f\" cx=\"12\" cy=\"12\" r=\"8.8\"/><path d=\"M8.5 12.2a3.5 3.5 0 0 1 7 0M12 12.2v4\"/>",
  card: "<rect class=\"f\" x=\"2.7\" y=\"5\" width=\"18.6\" height=\"14\" rx=\"3.7\"/><path d=\"M3 9.9h18M6.8 15h3.2\"/>",
  check: "<path d=\"m5.3 12.7 4.4 4.4L18.9 7.4\" stroke-width=\"2.4\"/>",
  clock: "<circle class=\"f\" cx=\"12\" cy=\"12\" r=\"8.8\"/><path d=\"M12 7.3V12l3.1 2.1\"/>",
  copy: "<rect class=\"f\" x=\"8.3\" y=\"8.3\" width=\"12\" height=\"12\" rx=\"3.2\"/><path d=\"M15.7 8V6.7a3 3 0 0 0-3-3H6.7a3 3 0 0 0-3 3v6a3 3 0 0 0 3 3H8\"/>",
  dots3: "<circle class=\"s\" cx=\"5.5\" cy=\"12\" r=\"1.9\"/><circle class=\"s\" cx=\"12\" cy=\"12\" r=\"1.9\"/><circle class=\"s\" cx=\"18.5\" cy=\"12\" r=\"1.9\"/>",
  down2: "<path class=\"f\" d=\"M4 14.5v2.7A2.8 2.8 0 0 0 6.8 20h10.4a2.8 2.8 0 0 0 2.8-2.8v-2.7\"/><path d=\"M12 4v10.5M7.8 10.6 12 14.8l4.2-4.2\"/>",
  down: "<path d=\"m7 10 5 5 5-5\" stroke-width=\"2.1\"/>",
  eye: "<path class=\"f\" d=\"M2.7 12S6.1 5.6 12 5.6 21.3 12 21.3 12 17.9 18.4 12 18.4 2.7 12 2.7 12z\"/><circle class=\"s\" cx=\"12\" cy=\"12\" r=\"2.7\"/>",
  file: "<path class=\"f\" d=\"M8 2.9h5.7l5.4 5.4V18a3.1 3.1 0 0 1-3.1 3.1H8A3.1 3.1 0 0 1 4.9 18V6A3.1 3.1 0 0 1 8 2.9z\"/><path d=\"M13.5 3.2v3.3a2 2 0 0 0 2 2h3.3\"/>",
  film: "<circle class=\"f\" cx=\"12\" cy=\"12\" r=\"8.8\"/><path class=\"s\" d=\"M10 8.5v7l5.7-3.5z\"/>",
  frame: "<rect class=\"f\" x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"4\"/><path d=\"m3.6 17.3 4.9-4.8 3.4 3.2 3.3-3.4 5.2 5\"/><circle class=\"s\" cx=\"9\" cy=\"8.3\" r=\"1.6\"/>",
  full: "<path d=\"M13.8 4.5h5.7v5.7M10.2 19.5H4.5v-5.7M19.2 4.8l-6 6M4.8 19.2l6-6\"/>",
  gear: "<circle class=\"f\" cx=\"12\" cy=\"12\" r=\"3.3\"/><path d=\"M12 3.3v2.5M12 18.2v2.5M3.3 12h2.5M18.2 12h2.5M5.8 5.8l1.8 1.8M16.4 16.4l1.8 1.8M18.2 5.8l-1.8 1.8M7.6 16.4l-1.8 1.8\"/>",
  hand: "<path class=\"f\" d=\"M4.9 4.3 19.7 10.5l-6.3 2.3-2.5 6.3z\"/>",
  home: "<path class=\"f\" d=\"m4 11 8-6.7L20 11v6.7a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.7z\"/>",
  key: "<circle class=\"f\" cx=\"8\" cy=\"15.5\" r=\"4.7\"/><path d=\"m11.5 12 8-8M16 7.5l2.7 2.7\"/>",
  left: "<path d=\"m14 7-5 5 5 5\" stroke-width=\"2.1\"/>",
  lock: "<rect class=\"f\" x=\"5\" y=\"10.3\" width=\"14\" height=\"10\" rx=\"3.2\"/><path d=\"M8.2 10V7.7a3.8 3.8 0 0 1 7.6 0V10\"/>",
  mic: "<rect class=\"f\" x=\"8.8\" y=\"2.9\" width=\"6.4\" height=\"11.4\" rx=\"3.2\"/><path d=\"M5.2 11.4a6.8 6.8 0 0 0 13.6 0M12 18.3v2.8\"/>",
  pen: "<path class=\"f\" d=\"m14.8 5.2 4 4L8.6 19.4l-4.8.8.8-4.8z\"/><path d=\"m12.8 7.2 4 4\"/>",
  people: "<circle class=\"f\" cx=\"9\" cy=\"8.5\" r=\"3.7\"/><path class=\"f\" d=\"M2.8 19.5a6.2 6.2 0 0 1 12.4 0z\"/><path d=\"M15.7 5.3a3.7 3.7 0 0 1 0 6.4M17.7 14.3a6.2 6.2 0 0 1 3.5 5.2\"/>",
  plus: "<path d=\"M12 5.2v13.6M5.2 12h13.6\" stroke-width=\"2.2\"/>",
  receipt: "<path class=\"f\" d=\"M5 5.5A2.5 2.5 0 0 1 7.5 3h9A2.5 2.5 0 0 1 19 5.5V21l-2.8-1.8L14 21l-2-1.8L10 21l-2.2-1.8L5 21z\"/><path d=\"M9 8.3h6M9 12.3h4\"/>",
  right: "<path d=\"m10 7 5 5-5 5\" stroke-width=\"2.1\"/>",
  scale: "<path class=\"f\" d=\"M3 14.5 6.5 7 10 14.5a3.5 3.5 0 0 1-7 0zM14 14.5 17.5 7l3.5 7.5a3.5 3.5 0 0 1-7 0z\"/><path d=\"M5 6.8 12 5l7 1.8M12 3.2V20.5M8.5 20.8h7\"/>",
  search: "<circle class=\"f\" cx=\"10.7\" cy=\"10.7\" r=\"7\"/><path d=\"m16 16 4.7 4.7\" stroke-width=\"2.2\"/>",
  send: "<path class=\"f\" d=\"M4.3 5.2 20 12 4.3 18.8 6.6 12z\"/><path d=\"M6.6 12H12\"/>",
  shield: "<path class=\"f\" d=\"M12 2.9 19.4 5.7v5.5c0 4.7-3 8.1-7.4 9.9-4.4-1.8-7.4-5.2-7.4-9.9V5.7z\"/><path d=\"m8.7 11.9 2.4 2.4 4.3-4.6\"/>",
  side: "<rect class=\"f\" x=\"2.9\" y=\"4.3\" width=\"18.2\" height=\"15.4\" rx=\"4\"/><path d=\"M14 4.6v14.8\"/>",
  stop: "<rect class=\"s\" x=\"6.4\" y=\"6.4\" width=\"11.2\" height=\"11.2\" rx=\"3\"/>",
  tab: "<rect class=\"f\" x=\"2.9\" y=\"4.3\" width=\"18.2\" height=\"15.4\" rx=\"4\"/><path d=\"M3.2 9.1h17.6\"/>",
  teach: "<path class=\"f\" d=\"M2.7 9.2 12 4.7l9.3 4.5L12 13.7z\"/><path d=\"M6.5 11.3v4.5c1.6 1.4 3.4 2.1 5.5 2.1s3.9-.7 5.5-2.1v-4.5\"/>",
  truck: "<path class=\"f\" d=\"M2.9 7.5A2.5 2.5 0 0 1 5.4 5h6.7a2.5 2.5 0 0 1 2.5 2.5v9.2H5.4a2.5 2.5 0 0 1-2.5-2.5z\"/><path d=\"M14.6 9.3h2.7c.8 0 1.5.4 1.9 1l1.5 2.2c.3.4.4.8.4 1.3v2.9h-1.6\"/><circle class=\"s\" cx=\"7.4\" cy=\"17.4\" r=\"2.2\"/><circle class=\"s\" cx=\"17\" cy=\"17.4\" r=\"2.2\"/>",
  up: "<path d=\"M12 19.2V5.4M5.9 11.2 12 5.1l6.1 6.1\" stroke-width=\"2.4\"/>",
  upf: "<path class=\"f\" d=\"M4 14.5v2.7A2.8 2.8 0 0 0 6.8 20h10.4a2.8 2.8 0 0 0 2.8-2.8v-2.7\"/><path d=\"M12 14.8V4.3M7.8 8.3 12 4.1l4.2 4.2\"/>",
  x: "<path d=\"m6.6 6.6 10.8 10.8M17.4 6.6 6.6 17.4\" stroke-width=\"2\"/>",
  globe: "<circle class=\"f\" cx=\"12\" cy=\"12\" r=\"8.8\"/><path d=\"M3.4 12h17.2M12 3.2c2.5 2.5 3.8 5.4 3.8 8.8s-1.3 6.300-3.8 8.800c-2.500-2.500-3.800-5.400-3.800-8.800S9.500 5.700 12 3.200z\"/>",
  pause: "<rect class=\"s\" x=\"6.8\" y=\"5.600\" width=\"3.700\" height=\"12.800\" rx=\"1.500\"/><rect class=\"s\" x=\"13.500\" y=\"5.600\" width=\"3.700\" height=\"12.800\" rx=\"1.500\"/>",
  mail: "<rect class=\"f\" x=\"2.900\" y=\"5\" width=\"18.200\" height=\"14\" rx=\"3.600\"/><path d=\"m4 7.600 6.500 4.800a2.500 2.500 0 0 0 3 0L20 7.600\"/>",
  info: "<circle class=\"f\" cx=\"12\" cy=\"12\" r=\"8.8\"/><path d=\"M12 11.300v4.700M12 7.900v.1\" stroke-width=\"2.100\"/>",
  list: "<path d=\"M9.500 6.500H20M9.500 12H20M9.500 17.500H20\"/><path d=\"m3.700 6.600 1.100 1.100 2-2.200M3.700 12.100l1.100 1.100 2-2.200M3.700 17.600l1.100 1.100 2-2.200\"/>",
  layers: "<path class=\"f\" d=\"m12 3.500 8.500 4.500L12 12.500 3.500 8z\"/><path d=\"m3.900 12.300 8.100 4.200 8.100-4.200M3.900 16.300l8.100 4.200 8.100-4.200\"/>",
} as const;
export type IconName = keyof typeof SHAPES;
export const isIcon = (name: string): name is IconName => Object.prototype.hasOwnProperty.call(SHAPES, name);

/** ONE SCALE (22 Dec 2026, the founder: "the browser doesn't match the agentic ... the icons ... are too big"): the agent draws the browser's own glyph where the browser has it, on the browser's 16 grid,
 *  and its own shapes only where the browser has none, at the toolbar's size and weight (16 px, a line of 1.25, no second tone). A picture-sized sign (28 px and more) keeps its size. */
const BROWSER: Partial<Record<IconName, EditorIconName>> = {
  again: 'RotateCw', bag: 'ShoppingBag', bell: 'Bell', bin: 'Trash2', bolt: 'Zap', check: 'Check', clock: 'Clock3', copy: 'Copy', dots3: 'MoreHorizontal', down: 'ChevronDown', down2: 'Download',
  eye: 'Eye', file: 'FileText', full: 'Maximize2', gear: 'Settings2', home: 'Home', key: 'KeyRound', left: 'ChevronLeft', lock: 'LockKeyhole', mic: 'Mic', pen: 'PenLine', people: 'Users', plus: 'Plus',
  right: 'ChevronRight', search: 'Search', send: 'Send', shield: 'Shield', side: 'PanelRight', stop: 'Square', up: 'ArrowUp', x: 'X', globe: 'Globe2', pause: 'Pause', mail: 'Mail', info: 'Info', layers: 'Layers3',
};
export const browserGlyph = (name: IconName): EditorIconName | undefined => BROWSER[name];

export function Icon({ name, size = 16, className = '', style, flip }: { name: IconName; size?: number; className?: string; style?: CSSProperties; /** turned round in right-to-left languages (an arrow that means "next") */ flip?: boolean }) {
  const px = size >= 28 ? size : Math.min(size, 16), ed = BROWSER[name];
  if (ed) return <svg className={`au-i au-i--ed ${className}`.trim()} style={style} data-flip={flip || undefined} data-icon={name} width={px} height={px} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false"><EditorShape name={ed} /></svg>;
  return <svg className={`au-i ${className}`.trim()} style={style} data-flip={flip || undefined} data-icon={name} width={px} height={px} viewBox="0 0 24 24" aria-hidden="true" focusable="false" dangerouslySetInnerHTML={{ __html: SHAPES[name] }} />;
}
