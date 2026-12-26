import { t } from '../i18n';
import { useWindowMaximized, useWindowMinimizable } from '../ui/windowFullscreen';
import { captionHost } from '../ui/windowCaption';
import '../styles/window-caption.css';
import '../styles/linux-top-reveal.css';
import '../styles/linux-top-strip.css';

/** Linux (14.7): the window's minimise, maximise and close, drawn by Acira. Linux's window has no system title bar (desktop/platform.cjs windowChrome: frameless), so, as on Windows, the
 * three buttons stand at the window's top right in Acira's own top row, in the 138 px every row already keeps for Windows' caption overlay (--caption-width: the tab strip's
 * .caption-reservation, the toolbar's .compact-caption-space, the sidebar's top with the sidebar on the right). They are Windows' buttons in shape (46 px each, the row's height, thin
 * glyphs, a red Close under the pointer) on the row's own colour: no box of their own, the glyphs in the caption ink the interface sends Windows' overlay (--caption-fg). Shown exactly
 * while Windows' caption is in the row (App.tsx `data-caption-shown`: not in full screen, not while the top bar is away over the page), and over setup in setup's own ink.
 * A press goes to main's 'acira:window' (preload windowControl), the same calls as the native ones: Close goes through the window's 'close' handler (unsaved work, several tabs).
 * On a desktop with no minimise (sway and the like, desktop/platform.cjs desktopHasMinimise) there is no minimise button: pressed there, it left
 * the window on screen and deaf to clicks. The other two keep their places.
 * The row around them drags the window (-webkit-app-region, Chromium's WindowEventFilterLinux: a press starts the move, a double-click maximises or does what the desktop is set to).
 * They must be rendered AFTER everything that drags (App.tsx puts them last): the engine takes those rectangles in document order, and a later drag row takes the buttons' corner back. */
export function WindowCaption({ platform, setup = false }: { platform: string; setup?: boolean }) {
  const maximized = useWindowMaximized(), minimizable = useWindowMinimizable();
  if (captionHost(platform) !== 'interface') return null;
  const control = (command: 'minimize' | 'maximize' | 'close') => () => window.acira?.windowControl?.(command);
  return <div className="window-caption" data-setup={setup ? '' : undefined}>
    {minimizable && <button type="button" className="wc-button wc-min" aria-label={t('window.minimize')} title={t('window.minimize')} onClick={control('minimize')}>
      <svg className="wc-glyph" viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5.5h10"/></svg>
    </button>}
    <button type="button" className="wc-button wc-max" aria-label={maximized ? t('window.restore') : t('window.maximize')} title={maximized ? t('window.restore') : t('window.maximize')} onClick={control('maximize')}>
      {maximized ? <svg className="wc-glyph" viewBox="0 0 10 10" aria-hidden="true"><path d="M.5 2.5h7v7h-7z M2.5 2.5v-2h7v7h-2"/></svg> : <svg className="wc-glyph" viewBox="0 0 10 10" aria-hidden="true"><path d="M.5.5h9v9h-9z"/></svg>}
    </button>
    <button type="button" className="wc-button wc-close" aria-label={t('app.close')} title={t('app.close')} onClick={control('close')}>
      <svg className="wc-glyph" viewBox="0 0 10 10" aria-hidden="true"><path d="M.5.5l9 9M9.5.5l-9 9"/></svg>
    </button>
  </div>;
}
