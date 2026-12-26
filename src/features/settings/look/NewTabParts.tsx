import { useState, type CSSProperties, type ReactNode } from 'react';
import type { BrowserProfile } from '../../../runtime/types';
import { defaultArtwork, useNewTabPreferences, type NewTabModule } from '../../../ui/newTabPreferences';
import { t, type MessageId } from '../../../i18n';
import { NEWTAB_RESET_ANCHOR, moduleAnchor, moduleTitle, resetNewTabLayout } from '../../NewTabSettings';
import { newTabChanged } from '../changed';
import { BrandLogo } from '../../../components/BrandLogo';
import { Bookmark, Clock3, Search } from '../../../components/AppIcons';
import { profileColorFor } from '../../../runtime/profileColors';
import { usePainting } from './Window';
import './newtab-parts.css';

/**
 * Settings › New tab: this profile's new tab, small, and the control for it (founder, 24 Dec: "make it more visual ... give it life"; the team: let the preview BE a small New Tab, not a
 * diagram of one). Every part is drawn as itself in miniature and stands where it stands on the page, in the page's order: the workspace header with the round profile picture, the Acira
 * mark with the name, the search box, the one row of tiles (shortcuts, bookmarks, recent pages), the painting large in its frame (or behind everything). A press shows or hides that part,
 * there and here: a hidden part stays in its place as a faint ghost of itself with its name written, and the part fades out or in with the same motion both ways. On hover and keyboard
 * focus the foot of the box says what a press will do ("Hide search", "Show shortcuts"); a screen reader gets the part's name, its state and that line. The foot also holds
 * "Reset new-tab layout" while something differs from the defaults.
 */
const NAME: Record<NewTabModule, MessageId> = { workspace: 'ntp.part.workspace', name: 'setup.profile.nameLabel', mark: 'ntp.part.mark', search: 'nt.search', shortcuts: 'ntp.shortcuts', saved: 'bm.title', recent: 'ntp.part.recent', artwork: 'ntp.artwork' };
const HIDE: Record<NewTabModule, MessageId> = { workspace: 'ntp.hide.workspace', name: 'ntp.hide.name', mark: 'ntp.hide.mark', search: 'ntp.hide.search', shortcuts: 'ntp.hide.shortcuts', saved: 'ntp.hide.saved', recent: 'ntp.hide.recent', artwork: 'ntp.hide.artwork' };
const initial = (text: string): string => (Array.from(text.trim())[0] ?? '?').toLocaleUpperCase();

export function NewTabParts({ profile }: { profile: BrowserProfile }) {
  const [prefs, update] = useNewTabPreferences(profile.id, profile.private), painting = usePainting(profile.id, profile.private);
  const [say, setSay] = useState('');
  const framed = prefs.artStyle !== 'full', art = prefs.modules.artwork;
  const colour = profileColorFor(profile.id);
  const shortcuts = prefs.shortcuts.slice(0, 3);
  const noShortcuts = shortcuts.length === 0 && !prefs.frequent;
  const action = (id: NewTabModule, on: boolean) => (on ? t(HIDE[id]) : moduleTitle(id));
  const part = (id: NewTabModule, look: ReactNode, extra = '', style?: CSSProperties) => {
    const on = prefs.modules[id];
    return <button key={id} type="button" role="switch" aria-checked={on} aria-label={t(NAME[id])} aria-description={action(id, on)} className={`ntp-mini__part ${extra}`.trim()} data-part={id}
      data-setting={id === 'artwork' ? undefined : moduleAnchor[id]} style={style}
      onPointerEnter={() => setSay(action(id, on))} onPointerLeave={() => setSay('')} onFocus={() => setSay(action(id, on))} onBlur={() => setSay('')}
      onClick={() => { update({ modules: { ...prefs.modules, [id]: !on } }); setSay(action(id, !on)); }}>
      <span className="ntp-mini__look" aria-hidden="true">{look}</span>
      <span className="ntp-mini__ghost" aria-hidden="true">{t(NAME[id])}</span>
    </button>;
  };
  return <div className="ntp-mini" role="group" aria-label={t('newtabpreview.previewOfTheNewTab')}>
    <div className="ntp-mini__stage" data-framed={framed || undefined} style={!framed && art ? { backgroundImage: `url("${painting}")` } : undefined}>
      {part('workspace', <><i className="ntp-mini__glyph" /><i className="ntp-mini__bar" style={{ width: 64 }} /><i className="ntp-mini__spacer" /><i className="ntp-mini__face" style={{ background: colour }}>{initial(profile.name)}</i></>, 'ntp-mini__head')}
      <div className="ntp-mini__line">
        {part('mark', <BrandLogo mark size={14} />, 'ntp-mini__mark')}
        {part('name', <b className="ntp-mini__name">{profile.name}</b>, 'ntp-mini__who')}
      </div>
      {part('search', <><Search size={11} /><i className="ntp-mini__bar" style={{ width: '46%' }} /></>, 'ntp-mini__search')}
      <div className="ntp-mini__line">
        {part('shortcuts', noShortcuts ? <small className="ntp-mini__none">{t('ntp.noneYet')}</small> : <>{(shortcuts.length ? shortcuts.map(s => initial(s.title)) : ['·', '·']).map((letter, i) => <i key={i} className="ntp-mini__tile">{letter}</i>)}</>, 'ntp-mini__tiles')}
        {part('saved', <><i className="ntp-mini__tile"><Bookmark size={10} /></i><i className="ntp-mini__tile"><Bookmark size={10} /></i></>, 'ntp-mini__tiles')}
        {part('recent', <><i className="ntp-mini__tile"><Clock3 size={10} /></i><i className="ntp-mini__tile"><Clock3 size={10} /></i></>, 'ntp-mini__tiles')}
      </div>
      {framed
        ? part('artwork', <i className="ntp-mini__painting" style={{ backgroundImage: `url("${painting}")` }} />, 'ntp-mini__frame')
        : part('artwork', <><i className="ntp-mini__bar" style={{ width: 46 }} /><i className="ntp-mini__bar ntp-mini__bar--soft" style={{ width: 30 }} /></>, 'ntp-mini__caption')}
    </div>
    <div className="ntp-mini__foot">
      <span className="ntp-mini__say ntp-mini__foot-item" aria-live="polite">{say}</span>
      {newTabChanged(prefs, defaultArtwork) && <button type="button" className="ntp-mini__reset ntp-mini__foot-item" data-setting={NEWTAB_RESET_ANCHOR} onClick={() => resetNewTabLayout(update)}>{t('ntp.resetLayout')}</button>}
    </div>
  </div>;
}
