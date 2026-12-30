import { EyeOff, Settings2 } from 'lucide-react';
import type { BrowserAction, BrowserSnapshot } from '../../runtime/types';
import { MenuToggle } from '../../components/MenuToggle';
import { t } from '../../i18n';
import { useIslandTold } from './islandStore';

/** The island's right-click menu in the window (15.1): to the top of the Mac's screen where that has its camera (into the notch, or below a round camera), off, and its settings. Up there the Mac itself draws the menu (desktop/island-notch.cjs `menu`). */
export const ISLAND_MENU = 'island';
const NotchGlyph = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="4" width="19" height="15" rx="2.5"/><path d="M8 4v1.6A2.4 2.4 0 0 0 10.4 8h3.2A2.4 2.4 0 0 0 16 5.6V4"/></svg>;
const TopGlyph = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="4" width="19" height="15" rx="2.5"/><path d="M9.5 8.5h5"/></svg>;
export function IslandMenu({ state, dispatch, close, onSettings }: { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void; close: () => void; onSettings: () => void }) {
  const { notch } = useIslandTold(true), attached = state.settings.islandNotch === true;
  return <>
    {notch && <><MenuToggle icon={notch.kind === 'camera' ? TopGlyph : NotchGlyph} label={t(notch.kind === 'camera' ? 'island.toTop' : 'island.toNotch')} on={attached} onToggle={() => { dispatch({ type: 'settings.update', patch: { islandNotch: !attached } }); close(); }}/><hr/></>}
    <button type="button" className="menu-row" onClick={() => { dispatch({ type: 'settings.update', patch: { island: 'off' } }); close(); }}><EyeOff size={16}/><span>{t('island.turnOff')}</span></button>
    <button type="button" className="menu-row" onClick={onSettings}><Settings2 size={16}/><span>{t('island.settings')}</span></button>
  </>;
}
