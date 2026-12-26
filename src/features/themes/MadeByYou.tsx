import type { CSSProperties } from 'react';
import { t } from '../../i18n';
import { ConfirmAction } from '../Library';
import type { BrowserAction, BrowserSnapshot, Settings } from '../../runtime/types';
import { ownThemeInUse, removeOwnTheme, ownThemePatch, type OwnTheme } from '../../runtime/ownThemes';
import { LookPiece } from '../settings/colourEditor/LookPreview';
import { editOwnTheme, ownThemePlate, useAppDark } from '../settings/colourEditor/ownThemeUi';
import './made-by-you.css';

/**
 * MADE BY YOU (b149, the founder 7 Dec: "create ur own theme ... for now itll be still simple"): your own themes on the Themes page, after the shop's. Simple next
 * to the shop's themes: each card is Acira itself in that look (the colour editor's own preview, cropped: no picture, no plate), its name, and Use / In use,
 * Edit (the theme goes on and Settings opens the colour editor on it) and Remove (asked once). The page only reads your themes: they are kept by the colour
 * editor (runtime/ownThemes.ts). With none there is no section.
 */
export function MadeByYou({ state, dispatch }: { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void }) {
  const s = state.settings, themes = s.ownThemes ?? [], inUse = ownThemeInUse(s), dark = useAppDark();
  if (!themes.length) return null;
  const update = (patch: Partial<Settings>) => dispatch({ type: 'settings.update', patch } as BrowserAction);
  const card = (theme: OwnTheme) => {
    const on = inUse?.id === theme.id, plate = ownThemePlate(s, theme, dark);
    return <article key={theme.id} className="mine-card" aria-labelledby={`mine-name-${theme.id}`} data-own-theme={theme.id} data-state={on ? 'in-use' : 'use'} data-tone={plate.tone} data-dark={dark || undefined}
      style={{ '--mine-field': plate.field } as CSSProperties}>
      <div className="mine-pic" aria-hidden="true"><LookPiece settings={{ ...s, ...ownThemePatch(s, theme) } as Settings} dark={dark} width={276} height={104} /></div>
      <span className="mine-name" id={`mine-name-${theme.id}`}>{theme.name}</span>
      <div className="mine-foot">
        <button type="button" className="acira-button mine-button" data-state={on ? 'in-use' : 'use'} aria-pressed={on || undefined} aria-disabled={on || undefined}
          aria-label={`${t(on ? 'themes.inUse' : 'themes.use')}: ${theme.name}`} onClick={() => { if (!on) update(ownThemePatch(s, theme)); }}>{t(on ? 'themes.inUse' : 'themes.use')}</button>
        <button type="button" className="acira-button mine-button" data-edit aria-label={`${t('ownthemes.edit')}: ${theme.name}`} onClick={() => editOwnTheme(state, dispatch, theme)}>{t('ownthemes.edit')}</button>
        <ConfirmAction className="mine-remove" label={t('themes.remove')} confirmLabel={t('themes.removeConfirm', { title: theme.name })} ariaLabel={t('ownthemes.remove', { name: theme.name })} onConfirm={() => update({ ownThemes: removeOwnTheme(themes, theme.id) })} />
      </div>
    </article>;
  };
  return <section className="themes-mine" aria-labelledby="themes-mine-head" style={{ '--mine-count': themes.length } as CSSProperties}>
    <header className="lib-section-head themes-head"><h2 id="themes-mine-head">{t('ownthemes.madeByYou')}</h2></header>
    <p className="themes-mine-lede">{t('ownthemes.madeByYouLede')}</p>
    <div className="themes-mine-grid">{themes.map(card)}</div>
  </section>;
}
