import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { runtime } from '../../runtime/client';
import { navigationTitle } from '../../runtime/navigation';
import type { BrowserSnapshot, PageTimelineData } from '../../runtime/types';
import { useSiteIcons } from '../../ui/siteIcons';
import { t } from '../../i18n';
import { SiteIdentityIcon } from '../../components/SiteIdentityIcon';
import { stopSite, stopTitle, stopWhere } from './timeline';
import '../../styles/page-timeline.css';

/** The page timeline (Beta 14.6): right-click or hold Back or Forward. The tab's whole history, the first page at the top and the last forward page at the bottom, on one line:
 *  the stretch behind the page on screen is lit, the stretch ahead is dim with hollow dots, and the page on screen glows. A click goes to a stop; Cmd or Ctrl with the click, or the
 *  middle button, opens it in a background tab. Main makes the rows and goes to them (desktop/history-timeline.cjs). */
export function PageTimeline({ state, tabId, close, keyboard = false }: { state: BrowserSnapshot; tabId: string; close: () => void; keyboard?: boolean }) {
  const [data, setData] = useState<PageTimelineData | null>(null);
  // The page on screen holds the keyboard from the start; its ring shows only once the keyboard is in use (a right-click opens a list with the glow on the current page, no box round it).
  const [keys, setKeys] = useState(keyboard);
  const [round, setRound] = useState(0);
  const iconFor = useSiteIcons(state);
  const list = useRef<HTMLOListElement>(null), placed = useRef(false);
  const tab = state.tabs.find(item => item.id === tabId);
  // The list is read again when the tab moves while it is open (a page that sends itself on).
  const stamp = `${tabId}|${tab?.historyIndex}|${tab?.history.length}|${tab?.url}`;
  useEffect(() => {
    let live = true;
    void runtime.service({ type: 'history.timeline', tabId }).then(result => { if (live) setData(result.timeline ?? { tabId, rows: [], current: -1 }); }, () => { if (live) setData({ tabId, rows: [], current: -1 }); });
    return () => { live = false; };
  }, [stamp, round]);
  // Opens with the page on screen in view, in the middle of a long list; the keyboard starts on it, so Up and Down step from where the person is.
  useLayoutEffect(() => {
    if (placed.current || !data) return;
    const here = list.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!here) return;
    placed.current = true;
    const scroller = here.closest<HTMLElement>('.popup-scroll');
    if (scroller) { const box = scroller.getBoundingClientRect(), row = here.getBoundingClientRect(); scroller.scrollTop += row.top - box.top - (box.height - row.height) / 2; }
    here.focus({ preventScroll: true });
  }, [data]);
  const go = async (index: number, url: string, newTab: boolean) => {
    try {
      const result = await runtime.service({ type: 'history.go', tabId, index, url, newTab });
      // the list changed under the pointer: read it again and keep it open
      if (result.went === false) { setRound(value => value + 1); return; }
    } catch { return; }
    close();
  };
  const press = (event: ReactMouseEvent, index: number, url: string) => { event.preventDefault(); void go(index, url, event.metaKey || event.ctrlKey); };
  /* Still reading: the popup measures once the list is in (data-popup-pending). */
  if (!data) return <span hidden data-popup-pending />;
  return <ol ref={list} className="page-timeline" aria-label={t('timeline.title')} data-keys={keys ? '' : undefined} onKeyDown={event => {
    if (['ArrowUp', 'ArrowDown', 'Home', 'End', 'Tab'].includes(event.key)) setKeys(true);
    if (event.key !== 'Home' && event.key !== 'End') return;
    const stops = [...(list.current?.querySelectorAll<HTMLElement>('.timeline-stop') ?? [])], next = event.key === 'Home' ? stops[0] : stops.at(-1);
    if (!next) return;
    event.preventDefault(); next.focus({ preventScroll: true }); next.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }}>
    {data.rows.map((row, index) => {
      const where = stopWhere(index, data.current), title = stopTitle(row, navigationTitle), site = stopSite(row.url);
      return <li key={`${index}|${row.url}`} className="timeline-item">
        <button type="button" className="timeline-stop" data-where={where} aria-current={where === 'current' ? 'page' : undefined} data-initial-focus={where === 'current' ? 'true' : undefined} title={row.url}
          onClick={event => press(event, index, row.url)}
          onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
          onAuxClick={event => { if (event.button !== 1) return; event.preventDefault(); void go(index, row.url, true); }}>
          <span className="timeline-rail" aria-hidden="true">
            {index > 0 && <span className={`timeline-line timeline-line-above${index <= data.current ? ' timeline-line-lit' : ''}`} />}
            <span className="timeline-dot" />
            {index < data.rows.length - 1 && <span className={`timeline-line timeline-line-below${index < data.current ? ' timeline-line-lit' : ''}`} />}
          </span>
          <SiteIdentityIcon url={row.url} favicon={(where === 'current' ? tab?.favicon : '') || iconFor(row.url)} size={16} className="timeline-icon" privacy={where === 'current' && (tab?.privacy === 'private' || tab?.privacy === 'tor') ? tab.privacy : undefined} />
          <span className="timeline-text"><span className="timeline-title" dir="auto">{title}</span><span className="timeline-site" dir="ltr">{site}</span></span>
        </button>
      </li>;
    })}
  </ol>;
}
