import { runtime } from '../runtime/client';
import { isWebsite } from '../runtime/newTabPage';
import { siteLeftOut } from '../runtime/privacyMode';
import type { BrowserSnapshot, TabSession } from '../runtime/types';
import { SwitchRow } from '../components/PanelParts';
import { Glyph } from './dialogs/glyphs';
import { t } from '../i18n';
import '../styles/privacy-mark.css';

/** The mark in the site button's place while Privacy mode covers the page. */
export const PrivacyMark = () => <span className="address-privacy-mark"><Glyph name="eyeOff"/></span>;

/** The same eye in the page's right-click menu. */
export const PrivacyMenuIcon = ({ size = 16 }: { size?: number }) => <Glyph name="eyeOff" className={size === 16 ? 'acira-menu-icon' : ''}/>;

/** The site panel's row (the pop-up from that button): Privacy mode on this site. It is there only while Privacy mode is on. */
export function PrivacySiteRow({ state, tab }: { state: BrowserSnapshot; tab: TabSession }) {
  if (state.settings.privacyMode !== true || !isWebsite(tab) || tab.error) return null;
  return <SwitchRow id={`privacy-mode-${tab.id}`} icon={<Glyph name="eyeOff" className="acira-menu-icon"/>} label={t('privacyMode.onThisSite')} checked={!siteLeftOut(state.settings, tab.url)} onChange={() => void runtime.dispatch({ type: 'privacy.site' })}/>;
}
