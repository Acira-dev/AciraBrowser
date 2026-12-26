import type { ReactNode } from 'react';
import type { Settings } from '../../runtime/types';
import { Hero, HeroName, Ring } from './look/Look';
import { t } from '../../i18n';

/**
 * Settings > Appearance > "Light or dark": Acira's OWN Light / Dark / Auto, the one control in Settings that changes it (the top bar's Appearance pop-up is the
 * other, on the same setting). It leads the page as your window in each look, the colours under it (`children`); the colour editor's Light / Dark / Auto only shows
 * its preview in another mode (founder, 18 Dec). `onChange` writes `appearance` where it applies now. `windowOf` draws the small window; Auto is its two halves.
 */
const modes = [['light', 'appearancecontrols.light'], ['dark', 'appearancecontrols.dark'], ['system', 'appearancecontrols.auto']] as const;
export function AppearanceModeRow({ value, onChange, windowOf, children }: { value: Settings['appearance']; onChange: (appearance: Settings['appearance']) => void; windowOf?: (dark: boolean) => ReactNode; children?: ReactNode }) {
  return <Hero id="appearance-mode" label={t('settings.lightOrDark')}>
    <Ring size="window" label={t('app.appearance')} value={value} onPick={onChange}
      items={modes.map(([id, name]) => ({ id, label: t('appearancecontrols.labelAppearance', { label: t(name) }), art: id === 'system' ? <span className="sx-halves">{windowOf?.(false)}{windowOf?.(true)}</span> : windowOf?.(id === 'dark') }))} />
    <HeroName name={t(modes.find(([id]) => id === value)?.[1] ?? 'appearancecontrols.auto')} />
    {children}
  </Hero>;
}
