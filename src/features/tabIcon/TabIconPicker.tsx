import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Check, Search } from '../../components/AppIcons';
import { OwnIconMark } from '../../components/OwnIconMark';
import { drawsOwnIcon, OWN_DRAWINGS, OwnDrawing } from '../../components/ownIconShapes';
import { ScrollRegion } from '../../components/ScrollRegion';
import { Segmented } from '../../components/Segmented';
import { SiteIdentityIcon } from '../../components/SiteIdentityIcon';
import { t } from '../../i18n';
import { isEmoji, makeOwnIcon, OWN_ICON_COLORS, parseOwnIcon, wearableText, type OwnIcon, type OwnIconColor } from '../../runtime/ownIcon';
import { tabIsPinned } from '../../runtime/tabGroups';
import type { BrowserAction, BrowserSnapshot } from '../../runtime/types';
import { favoriteEditTarget } from '../../ui/favoriteEdit';
import { updateSidebarApp, useSidebarApps } from '../../ui/sidebarApps';
import { useSiteIcons } from '../../ui/siteIcons';
import { tileStep } from '../../ui/tabPictures';
import { ownIconColor } from '../../ui/ownIconColor';
import { drawingName, drawingWords, found, typedWords } from './iconWords';
import { EMOJI, noteEmoji, offeredEmoji, recentEmoji, type EmojiGroup } from './emoji';
import './tab-icon.css';

const GROUP: Record<EmojiGroup, () => string> = {
  smileys: () => t('tabicon.smileys'), people: () => t('tabicon.people'), nature: () => t('tabicon.nature'), food: () => t('tabicon.food'), places: () => t('tabicon.places'),
  activities: () => t('tabicon.activities'), objects: () => t('tabicon.objects'), symbols: () => t('tabicon.symbols'), flags: () => t('tabicon.flags'),
};
const COLOR: Record<OwnIconColor, () => string> = {
  blue: () => t('workspaces.colorBlue'), purple: () => t('workspaces.colorPurple'), pink: () => t('workspaces.colorPink'), red: () => t('workspaces.colorRed'), orange: () => t('workspaces.colorOrange'),
  yellow: () => t('workspaces.colorYellow'), green: () => t('workspaces.colorGreen'), cyan: () => t('workspaces.colorCyan'), grey: () => t('workspaces.colorGrey'),
};
const WORDS = new Map(EMOJI.flatMap(group => group.list).map(item => [item.value, item.words]));

/**
 * 15.1: "Change icon" on a pinned tab or a Favorite: the person's own icon for it, a drawing of the app's family (in the text color or a tab group color), an emoji, or one or two typed letters. A click sets it at once, so the
 * tab beside the picker is the preview; the picker stays open until Escape or a click outside. "Use the site's icon" is there only while an own icon is.
 */
export function TabIconPicker({ state, dispatch, contextId, close }: { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void; /** The pinned tab; empty for a Favorite, which the sidebar leaves in the Favorites' hand-off (ui/favoriteEdit.ts). */ contextId: string; close: () => void }) {
  const [target] = useState(() => contextId ? { tabId: contextId } : { favorite: favoriteEditTarget() });
  const tab = target.tabId ? state.tabs.find(item => item.id === target.tabId) : undefined, favorite = target.favorite;
  const app = useSidebarApps(favorite?.profileId ?? '', false).apps.find(item => item.id === favorite?.appId);
  const there = tab ? tabIsPinned(state, tab) : !!app;
  useEffect(() => { if (!there) close(); }, [there]);// eslint-disable-line react-hooks/exhaustive-deps
  const own = tab ? tab.ownIcon : app?.own, worn = drawsOwnIcon(own) ? parseOwnIcon(own) : null, wornEmoji = worn?.kind === 'text' && isEmoji(worn.value);
  const [kind, setKind] = useState<'icons' | 'emoji'>(wornEmoji ? 'emoji' : 'icons');
  const [color, setColor] = useState(worn?.color);
  const [query, setQuery] = useState('');
  const [recent] = useState(recentEmoji); // as it was when the picker opened: a cell never moves away from under the pointer
  const stored = useSiteIcons(state), root = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);

  // It opens on the icon the tab wears: a row further down is brought to the middle of the list, before the first frame.
  useLayoutEffect(() => {
    const view = list.current?.parentElement, at = view?.querySelector('.tabicon-cell[aria-checked=true]')?.getBoundingClientRect(), box = view?.getBoundingClientRect();
    if (view && at && box && at.bottom > box.bottom - at.height / 2) view.scrollTop += at.top - box.top - (box.height - at.height) / 2;
  }, []);

  const set = (icon: OwnIcon | null) => {
    const value = icon && makeOwnIcon(icon);
    if (tab) dispatch({ type: 'tab.icon', id: tab.id, icon: value }); else if (favorite) updateSidebarApp(favorite.profileId, false, favorite.appId, { own: value });
    if (icon?.kind === 'text' && isEmoji(icon.value)) noteEmoji(icon.value);
  };
  /** The colors dress drawings and letters; an emoji has its own. */
  const tint = (next?: OwnIconColor) => { setColor(next); if (worn && !wornEmoji) set({ kind: worn.kind, value: worn.value, color: next }); };

  const typed = typedWords(query), text = wearableText(query), textIcon: OwnIcon = { kind: 'text', value: text, ...(color && !isEmoji(text) ? { color } : {}) };
  const drawings = typed.length ? OWN_DRAWINGS.filter(item => found(drawingWords(item), typed)) : OWN_DRAWINGS;
  const offered = offeredEmoji(document.documentElement.dataset.platform), matches = typed.length ? offered.flatMap(group => group.list).filter(item => found(item.words, typed)).slice(0, 80) : [];

  // Arrow keys walk the cells by where they stand, through the groups; Down leaves the search field, Up from the first row goes back to it. A letter typed on a cell goes into the search.
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const cells = [...root.current!.querySelectorAll<HTMLElement>('[data-cell]')], at = cells.indexOf(document.activeElement as HTMLElement), inField = event.target === field.current;
    const take = () => { event.preventDefault(); event.stopPropagation(); };
    if (inField) {
      if (event.key === 'ArrowDown' && cells.length) { take(); (cells.find(cell => cell.getAttribute('aria-checked') === 'true') ?? cells[0]).focus(); }
      else if (event.key === 'Enter' && query.trim()) { take(); cells[0]?.click(); }
      return;
    }
    if (at < 0) return;
    if (event.key.length === 1 && event.key !== ' ') { field.current?.focus({ preventScroll: true }); return; }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    take();
    const to = tileStep(cells.map(cell => { const box = cell.getBoundingClientRect(); return { x: box.left, y: box.top }; }), at, event.key, document.documentElement.dir === 'rtl');
    if (to < 0) field.current?.focus({ preventScroll: true }); else cells[to].focus();
  };

  const cell = (icon: OwnIcon, label: string, key: string, first: boolean) => {
    const on = !!worn && worn.kind === icon.kind && worn.value === icon.value;
    return <button key={key} type="button" role="radio" data-cell className="tabicon-cell" aria-checked={on} aria-label={label} title={label} tabIndex={on || first && !worn ? 0 : -1} onClick={() => set(icon)}>
      {icon.kind === 'icon' ? <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" style={color ? { color: ownIconColor(color) } : undefined}><OwnDrawing id={icon.value} /></svg> : <span className="own-emoji" aria-hidden="true">{icon.value}</span>}</button>;
  };
  const drawingCells = drawings.map((item, at) => cell({ kind: 'icon', value: item.id, ...(color ? { color } : {}) }, drawingName(item.id), item.id, at === 0));
  const emojiCells = (items: readonly { value: string }[], id: string, first = false) => items.map((item, at) => cell({ kind: 'text', value: item.value }, WORDS.get(item.value) ?? item.value, id + item.value, first && at === 0));
  const part = (id: string, name: string, cells: React.ReactNode) => <section key={id} className="tabicon-part"><h3 className="tabicon-name">{name}</h3><div className="tabicon-grid">{cells}</div></section>;

  const results = [drawings.length > 0 && part('icons', t('tabicon.icons'), drawingCells), matches.length > 0 && part('emoji', t('tabicon.emoji'), emojiCells(matches, 'm'))];
  const label = t('tabicon.change'), site = tab ? { url: tab.url, favicon: tab.favicon, name: tab.customTitle || tab.title } : app ? { url: app.url, favicon: app.icon ?? '', name: app.title } : null;
  return <div ref={root} className="tabicon" onKeyDown={keys}>
    <Segmented label={label} value={kind} options={[['icons', t('tabicon.icons')], ['emoji', t('tabicon.emoji')]]} onChange={next => { setKind(next); if (list.current?.parentElement) list.current.parentElement.scrollTop = 0; }} />
    <label className="popup-search tabicon-search"><Search size={16} /><input ref={field} data-initial-focus="true" value={query} onChange={event => setQuery(event.target.value)} placeholder={t('tabicon.search')} aria-label={t('tabicon.search')} autoComplete="off" spellCheck={false} maxLength={60} /></label>
    {kind === 'icons' && <div className="tabicon-colors" role="radiogroup" aria-label={t('workspaces.color')}>
      {[undefined, ...OWN_ICON_COLORS].map(item => { const name = item ? COLOR[item]() : t('workspaces.colorNone'), on = color === item;
        return <button key={item ?? 'none'} type="button" role="radio" data-cell className="tabicon-color" data-none={!item || undefined} aria-checked={on} aria-label={name} title={name} tabIndex={on ? 0 : -1} style={item ? { '--dot': ownIconColor(item) } as CSSProperties : undefined} onClick={() => tint(item)}><i className="tabicon-dot" aria-hidden="true">{on && item && <Check size={12} />}</i></button>; })}
    </div>}
    <ScrollRegion contentRef={list} contentClass="tabicon-list" byDesign>
      <div role="radiogroup" aria-label={kind === 'icons' ? t('tabicon.icons') : t('tabicon.emoji')}>
        {text && <button type="button" data-cell className="menu-row tabicon-use" onClick={() => set(textIcon)}><OwnIconMark own={makeOwnIcon(textIcon)} /><span>{t('tabicon.use', { text })}</span></button>}
        {typed.length ? kind === 'icons' ? results : results.reverse()
          : kind === 'icons' ? <div className="tabicon-grid">{drawingCells}</div>
          : <>{recent.length > 0 && part('recent', t('tabicon.recent'), emojiCells(recent.map(value => ({ value })), 'r', true))}{offered.map((group, at) => part(group.id, GROUP[group.id](), emojiCells(group.list, group.id, !recent.length && at === 0)))}</>}
        {typed.length > 0 && !text && !drawings.length && !matches.length && <p className="tabicon-none">{t('tabicon.none')}</p>}
      </div>
    </ScrollRegion>
    {own && site && <div className="tabicon-site"><button type="button" className="menu-row" onClick={() => { set(null); field.current?.focus({ preventScroll: true }); }}><SiteIdentityIcon url={site.url} favicon={site.favicon || stored(site.url)} name={site.name} /><span>{t('tabicon.siteIcon')}</span></button></div>}
  </div>;
}
