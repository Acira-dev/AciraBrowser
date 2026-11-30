import { mix } from './colorMath';

/** Windows' own minimise, maximise and close buttons (titleBarOverlay, desktop/platform.cjs): the colour of the band they sit on and
 * the colour of their glyphs. Full view with tabs on top puts them on the recessed strip row (toolbar-controls.css
 * --tab-strip-recess; not while the Shelf is open, whose strip is flat: shelf.css); with the sidebar on the frame they sit on the sidebar's colour (G, Round 2), or on a toolbar colour of its own
 * (A's frame.css); otherwise on the finish's frame. The glyphs take the ink of that same surface, so the × reads on every finish. */
export function windowCaptionColors(finish: Record<string, string>, colors: Record<string, string>, place: { standardTop: boolean; sidebarFrame: boolean; toolbarOwn: boolean; sidebarRight?: boolean }) {
 const hex = (triple: string) => '#' + triple.split(' ').map(part => Math.max(0, Math.min(255, Math.round(Number(part)))).toString(16).padStart(2, '0')).join('');
 return {
  // 14.1 Your colours: with an own colour's field (ui/frameField.ts) the buttons stand on the field's own colour at the top right (14.3's diagonal:
  // its middle with the sidebar on the left, its first colour on the right)
  captionColor: place.standardTop ? mix('#000000', finish['--ed-chrome'], finish['--chrome-tone'] === 'dark' ? .22 : .05) : place.sidebarFrame ? (place.toolbarOwn ? hex(colors['--toolbar-rgb']) : (place.sidebarRight && finish['--frame-caption-right']) || finish['--frame-caption'] || hex(finish['--sidebar-rgb'])) : (place.sidebarRight && finish['--frame-caption-right']) || finish['--frame-caption'] || finish['--ed-chrome'],
  captionForeground: place.sidebarFrame ? (place.toolbarOwn ? colors['--toolbar-ink'] : finish['--sidebar-ink']) : finish['--chrome-fg'],
 };
}

/** Who draws the window's minimise, maximise and close (desktop/platform.cjs captionHost): Windows' caption overlay, the Mac's traffic lights, or, on Linux (14.7), the interface
 * itself (components/WindowCaption.tsx): Linux's window has no system title bar, so the buttons are in Acira's own top row like Windows'. */
export type CaptionHost = 'overlay' | 'lights' | 'interface';
export const captionHost = (platform: string): CaptionHost => platform === 'win32' ? 'overlay' : platform === 'darwin' ? 'lights' : 'interface';
/** Does the interface keep room for buttons at the window's top right (Windows' overlay, or the interface's own on Linux)? */
export const captionAtRight = (platform: string): boolean => captionHost(platform) !== 'lights';
/** One window button: Windows' caption buttons are 46 px wide, three of them the 138 px the rows keep (--caption-width, caption-notch.cjs NOTCH). */
export const CAPTION_BUTTON_WIDTH = 46;
/** The rectangle at the window's top right that the buttons take, in the interface's CSS px, for code that keeps things from passing under them (tab travel, the sidebar morph).
 * Windows' overlay is native, 138 DIP at any interface scale (so 138 / scale CSS px); Linux's are part of the interface and scale with it. Null where the buttons are not at the right. */
export function captionWidthPx(platform: string, interfaceScale: number): number | null {
  const host = captionHost(platform);
  return host === 'overlay' ? 3 * CAPTION_BUTTON_WIDTH / (interfaceScale || 1) : host === 'interface' ? 3 * CAPTION_BUTTON_WIDTH : null;
}
/** Linux: are Acira's own buttons drawn? Exactly when Windows' caption shows in the row: not in full screen, not while the top bar is away over the page (Seamless and Hide the toolbar, where
 * they come back with the bar, as the Mac's lights do) and not while that bar is still landing. The interface lies under the page's native view, so it can draw nothing over the page: Linux has no
 * notch (`captionNotchWanted`), the Sidebar + address strip keeps the toolbar's height for them instead (`addressStripHeight`). */
export const interfaceCaptionShown = (input: { platform: string; fullscreen: boolean; hidden: boolean }): boolean => captionHost(input.platform) === 'interface' && !input.fullscreen && !input.hidden;
