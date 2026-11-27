import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { Check, FolderOpen } from '../../components/AppIcons';
import { EdgeThumb } from '../../components/EdgeThumb';
import { currentLocale, t, useT } from '../../i18n';
import type { EasyFileItem, EasyFilesOffer } from '../../runtime/types';
import { FileGlyph } from '../Library';
import { answerEasyFiles, forgetEasyFilesOffer, ownShown, useEasyFiles } from './store';
import { downloadsOf, EF, easyFilesFit, gridRows, gridStep, picturesHeight, picturesOf, rowsBlock, type EasyFilesFit } from './layout';
import { nameLines } from './names';
import './easy-files.css';

/**
 * Easy Files (Beta 14, section AB; the grid of 14.6): the pop-up a page's upload button opens.
 *   Pictures   a grid, three to a row: a 96 tall preview over the file name (the clipboard picture first, then the newest screenshots); at most two rows show, and the rest are reached by
 *              scrolling a whole row at a time. Never a part of a row: the pop-up is only as tall as whole rows (layout.ts easyFilesFit).
 *   Downloads  the same tiles (a file that is not a picture: a large file-type icon).
 *   Browse all files…  the system window, always on screen.
 * A name that needs more than two lines keeps its start and its end (the extension); hovering a tile gives the full name, size and age.
 * One click attaches (with several allowed: a click ticks, "Attach 3" attaches); Esc or a click away cancels, and the page's input hears it.
 * Keys: the arrows move through the grid (Down from its last row to the rows below), Enter picks (or ticks), Ctrl/Cmd+Enter attaches the ticked, Esc cancels.
 */
export function sizeText(bytes: number) {
  const number = (value: number, digits: number) => new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: digits }).format(value);
  return bytes < 1024 ? `${number(bytes, 0)} B` : bytes < 1024 * 1024 ? `${number(Math.round(bytes / 1024), 0)} KB` : `${number(Math.round(bytes / 1024 / 1024 * 10) / 10, bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
/** "Just now", "18 min ago", "1 h 12 min ago" (under six hours the minutes stay, so a row of hour-old screenshots does not all read "1 h ago"), "5 h ago", "Yesterday", then the date. */
export function ageText(at: number, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (minutes < 1) return t('easyfiles.justNow');
  if (minutes < 60) return t('easyfiles.minAgo', { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 && hours < 6 ? t('easyfiles.hMinAgo', { hours, minutes: minutes % 60 }) : t('easyfiles.hAgo', { hours });
  if (hours < 48) return t('easyfiles.yesterday');
  return new Date(at).toLocaleDateString(currentLocale(), { day: 'numeric', month: 'short' });
}

/** A tile's preview: the picture itself (cropped to fill), or a large file-type icon for a file that is not a picture. A picture still on its way is the quiet tint. */
function Preview({ item, src, ticked }: { item: EasyFileItem; src?: string; ticked?: boolean }) {
  // A picture that was ready when the pop-up opened is simply there; one that arrives afterwards fades in over the quiet tint.
  const first = useRef(Boolean(src));
  return <span className="ef-thumb ef-thumb-tile" data-picture={src ? '' : undefined} data-ticked={ticked || undefined} aria-hidden="true">
    {src ? <img className="ef-img" src={src} alt="" draggable={false} data-late={first.current ? undefined : ''} /> : item.picture ? null : <span className="ef-kind"><FileGlyph name={item.name} bare size={40} /></span>}
    {ticked !== undefined && <span className="ef-tick"><Check size={11} strokeWidth={2.4} /></span>}
  </span>;
}

/** The name under a tile (names.ts): measured with the caption's own type before the first frame is drawn, and once more when the interface's font has arrived. */
function TileName({ name }: { name: string }) {
  const host = useRef<HTMLSpanElement>(null), ruler = useRef<HTMLSpanElement>(null);
  const [lines, setLines] = useState<{ name: string; lines: string[] } | null>(null);
  useLayoutEffect(() => {
    let live = true;
    const fit = () => {
      const width = (host.current?.clientWidth ?? 0) - 3, rule = ruler.current;   // the line's own 1px padding each side, and the whole-pixel rounding of the ruler
      if (!live || !rule || width <= 0) return;
      const made = nameLines(name, width, text => { rule.textContent = text; return rule.offsetWidth; });
      setLines(old => old?.name === name && old.lines.join('\n') === made.join('\n') ? old : { name, lines: made });
    };
    fit();
    // A tile that gets its width later (a pop-up still being laid out) is fitted then, before it is drawn.
    const observer = typeof ResizeObserver === 'function' && host.current ? new ResizeObserver(fit) : null;
    if (observer && host.current) observer.observe(host.current);
    void document.fonts?.ready.then(fit);
    return () => { live = false; observer?.disconnect(); };
  }, [name]);
  return <span ref={host} className="ef-name">
    {(lines?.name === name ? lines.lines : [name]).map((line, index) => <span key={index} className="ef-name-line" dir="auto">{line}</span>)}
    <span ref={ruler} className="ef-ruler" aria-hidden="true" />
  </span>;
}

function Tile({ item, src, multiple, ticked, choose }: { item: EasyFileItem; src?: string; multiple: boolean; ticked: boolean; choose: (id: string) => void }) {
  const clipboard = item.section === 'clipboard', name = clipboard ? t('easyfiles.clipboard') : item.name;
  const detail = clipboard ? item.detail ?? '' : `${sizeText(item.bytes)} · ${ageText(item.at)}`;
  return <button type="button" role={multiple ? 'checkbox' : 'listitem'} aria-checked={multiple ? ticked : undefined} data-ef-tile data-ef-item className="ef-tile"
    title={`${name}\n${detail}`} aria-label={clipboard ? t('easyfiles.clipboardAria', { size: item.detail ?? '' }) : t('easyfiles.tileAria', { name: item.name, age: ageText(item.at) })} onClick={() => choose(item.id)}>
    <Preview item={item} src={src} ticked={multiple ? ticked : undefined} />
    <TileName name={name} />
  </button>;
}

/** The pictures: a grid of at most two rows; the others are reached by scrolling, which rests on whole rows (the app's thin overlay thumb shows while it scrolls). */
function Pictures({ items, thumbs, multiple, ticked, choose, fit }: { items: EasyFileItem[]; thumbs: Readonly<Record<string, string>>; multiple: boolean; ticked: ReadonlySet<string>; choose: (id: string) => void; fit: EasyFilesFit | null }) {
  const scroller = useRef<HTMLDivElement>(null);
  const style = { '--ef-natural': `${picturesHeight(items.length)}px`, ...(fit ? { '--ef-fit': `${rowsBlock(fit.rows, fit.picture)}px`, '--ef-preview': `${fit.picture}px` } : {}) } as CSSProperties;
  return <div className="ef-pictures-box" style={style}>
    <div ref={scroller} className="ef-grid ef-pictures" role="list">
      {items.map(item => <Tile key={item.id} item={item} src={thumbs[item.id]} multiple={multiple} ticked={ticked.has(item.id)} choose={choose} />)}
    </div>
    <EdgeThumb scroller={scroller} />
  </div>;
}

/** Bring a focused tile's whole row into view (the pictures rest on whole rows). */
function reveal(tile: HTMLElement) {
  const scroller = tile.closest<HTMLElement>('.ef-pictures'); if (!scroller) return;
  const top = tile.offsetTop - EF.gridTop, bottom = tile.offsetTop + tile.offsetHeight + EF.gridBottom;
  if (top < scroller.scrollTop) scroller.scrollTo({ top, behavior: 'smooth' });
  else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTo({ top: bottom - scroller.clientHeight, behavior: 'smooth' });
}

/** One panel per request: a request that arrives while the last pop-up is still leaving gets a panel of its own (its own answered state and ticks), never the old one. */
export function EasyFilesPanel({ close }: { close: () => void }) {
  useT();
  // Each pop-up keeps the offer it opened for: while it is still leaving, the store may already hold the next request (the page asked again), and a panel that followed it would
  // answer for it when it unmounts (a cancel that closes the new pop-up).
  const own = useRef<ReturnType<typeof useEasyFiles> | null>(null);
  own.current = ownShown(own.current, useEasyFiles());
  const { offer, thumbs } = own.current;
  if (!offer) return null;
  return <EasyFilesBody key={offer.token} offer={offer} thumbs={thumbs} close={close} />;
}

function EasyFilesBody({ offer, thumbs, close }: { offer: EasyFilesOffer; thumbs: Readonly<Record<string, string>>; close: () => void }) {
  const answered = useRef(false), root = useRef<HTMLElement>(null), lastColumn = useRef(0);
  // The height the pop-up was given (placed with the same rule, ui/popup.ts): its rows are laid out for it before the first frame is drawn, and again if it is ever given another.
  const [placed, setPlaced] = useState(0);
  useLayoutEffect(() => {
    const host = root.current?.closest<HTMLElement>('.browser-popup'); if (!host) return;
    const read = () => { if (host.clientHeight > 0) setPlaced(host.clientHeight); };
    read();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => flushSync(read)) : null;
    observer?.observe(host);
    return () => observer?.disconnect();
  }, []);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  // Closing without an answer (Esc, a click elsewhere, the tab changing, the window) is a cancel: the page's input hears 'cancel', as from the system window.
  // A late answer to a pop-up that is no longer the pending one is refused by its token, so this can never act on a newer request.
  useEffect(() => () => {
    if (!answered.current) void answerEasyFiles({ token: offer.token, type: 'cancel', reason: 'closed' });
    forgetEasyFilesOffer(offer.token);
  }, []);
  // The pop-up root holds focus when it opens: listen there, in the capture phase, so the very first arrow already lands in the panel's own model.
  const keysRef = useRef<(event: globalThis.KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const host = root.current?.closest<HTMLElement>('.browser-popup'); if (!host) return;
    const on = (event: globalThis.KeyboardEvent) => keysRef.current(event);
    host.addEventListener('keydown', on, true);
    return () => host.removeEventListener('keydown', on, true);
  }, []);
  const { multiple } = offer, pictures = picturesOf(offer.items), files = downloadsOf(offer.items).slice(0, EF.maxDownloads);
  const fit = placed ? easyFilesFit(offer, placed) : null;
  const finish = (request: Parameters<typeof answerEasyFiles>[0]) => { if (answered.current) return; answered.current = true; void answerEasyFiles(request); close(); };
  const choose = (id: string) => {
    if (!multiple) return finish({ token: offer.token, type: 'pick', ids: [id] });
    setTicked(previous => { const next = new Set(previous); if (!next.delete(id)) next.add(id); return next; });
  };
  const attach = () => { const ids = offer.items.map(item => item.id).filter(id => ticked.has(id)); if (ids.length) finish({ token: offer.token, type: 'pick', ids }); };
  const browse = () => finish({ token: offer.token, type: 'browse' });
  const keys = (event: globalThis.KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && multiple) { event.preventDefault(); event.stopPropagation(); attach(); return; }
    if (!/^(Arrow|Home$|End$)/.test(event.key)) return;
    root.current?.closest('[data-input-mode]')?.setAttribute('data-input-mode', 'keyboard');
    const tiles = [...(root.current?.querySelectorAll<HTMLElement>('[data-ef-tile]') || [])], actions = [...(root.current?.querySelectorAll<HTMLButtonElement>('[data-ef-row]') || [])].filter(row => !row.disabled);
    const active = document.activeElement as HTMLElement | null, host = root.current?.closest('.browser-popup');
    if (active && active !== host && !root.current?.contains(active)) return;
    const grid = gridRows([pictures.length, files.length]), at = active ? tiles.indexOf(active) : -1, inList = active ? actions.indexOf(active as HTMLButtonElement) : -1;
    // Left and Right are what the person sees: in a right-to-left interface the next tile is on the left.
    const rtl = Boolean(root.current) && getComputedStyle(root.current!).direction === 'rtl', forward = rtl ? 'ArrowLeft' : 'ArrowRight', back = rtl ? 'ArrowRight' : 'ArrowLeft';
    const focusTile = (index: number) => {
      const tile = tiles[index]; if (!tile) return false;
      const row = grid.find(entry => entry.includes(index)); if (row) lastColumn.current = row.indexOf(index);
      tile.focus({ preventScroll: true }); reveal(tile); return true;
    };
    const focusRow = (index: number) => { const row = actions[Math.max(0, Math.min(actions.length - 1, index))]; if (!row) return false; row.focus(); return true; };
    let handled = false;
    if (at >= 0) {
      const to = gridStep(grid, at, event.key === forward ? 'next' : event.key === back ? 'previous' : event.key === 'ArrowDown' ? 'down' : event.key === 'ArrowUp' ? 'up' : event.key === 'Home' ? 'home' : 'end');
      handled = to === 'below' ? focusRow(0) : focusTile(to);
    } else if (inList >= 0) {
      if (event.key === 'ArrowDown') handled = focusRow(inList + 1);
      else if (event.key === 'ArrowUp' && inList === 0 && grid.length) { const last = grid[grid.length - 1]; handled = focusTile(last[Math.min(lastColumn.current, last.length - 1)]); }
      else if (event.key === 'ArrowUp') handled = focusRow(inList - 1);
      else handled = true;
    } else {
      // The first key lands on the first tile in view, so a grid scrolled by hand never jumps back to its start.
      const view = root.current?.querySelector<HTMLElement>('.ef-pictures'), top = view && view.scrollTop > 0 ? view.getBoundingClientRect().top : null;
      const first = top === null ? 0 : Math.max(0, tiles.findIndex(tile => tile.getBoundingClientRect().top >= top - 1));
      handled = (event.key === forward || event.key === 'ArrowDown') && tiles.length ? focusTile(first) : focusRow(event.key === 'ArrowUp' || event.key === 'End' ? actions.length - 1 : 0);
    }
    if (handled) { event.preventDefault(); event.stopPropagation(); }
  };
  keysRef.current = keys;
  const count = ticked.size;
  return <section ref={root} className="easy-files" aria-label={t('easyfiles.title')}>
    <div className="ef-body">
      {pictures.length > 0 && <>
        <div className="acira-menu-label ef-label">{t('easyfiles.pictures')}</div>
        <Pictures items={pictures} thumbs={thumbs} multiple={multiple} ticked={ticked} choose={choose} fit={fit} />
      </>}
      {files.length > 0 && <>
        <div className="acira-menu-label ef-label">{t('easyfiles.downloads')}</div>
        <div className="ef-grid ef-downloads" role="list" style={fit ? { '--ef-preview': `${fit.download}px` } as CSSProperties : undefined}>{files.map(item => <Tile key={item.id} item={item} src={thumbs[item.id]} multiple={multiple} ticked={ticked.has(item.id)} choose={choose} />)}</div>
      </>}
    </div>
    {(pictures.length > 0 || files.length > 0) && <hr className="acira-menu-sep" />}
    {multiple && <button type="button" data-ef-row data-ef-item className="acira-menu-row ef-attach" disabled={count === 0} onClick={attach}><Check size={16} className="acira-menu-icon" /><span className="acira-menu-title">{count ? t('easyfiles.attachCount', { count }) : t('easyfiles.attach')}</span><span /></button>}
    <button type="button" data-ef-row data-ef-item className="acira-menu-row ef-browse" onClick={browse}><FolderOpen size={16} className="acira-menu-icon" /><span className="acira-menu-title">{t('easyfiles.browse')}</span><span /></button>
  </section>;
}
