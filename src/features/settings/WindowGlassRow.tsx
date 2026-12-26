import { Segmented } from '../../components/Segmented';
import { SettingRow } from './controls';
import { frameMaterialOf } from '../../runtime/ownColours';
import type { BrowserSnapshot, Settings, WindowGlass } from '../../runtime/types';
import { t, type MessageId } from '../../i18n';

/** Windows glass (14.12, founder 21 Dec, a Discord member's ask): which Windows 11 backdrop sits behind the window, in Electron's names
 *  ('tabbed' is Mica Alt). Main asks Windows for it (desktop/window-backdrop.cjs); the default, and a profile without the key, is Acrylic. */
export const WINDOW_GLASSES: readonly WindowGlass[] = ['acrylic', 'mica', 'tabbed'];
export const windowGlassOf = (s: Pick<Settings, 'windowGlass'>): WindowGlass => WINDOW_GLASSES.includes(s.windowGlass as WindowGlass) ? s.windowGlass as WindowGlass : 'acrylic';

/** Why the glass cannot show in this window now, the first reason first; null when it can. The row stays, greyed, never gone, with its
 *  choice kept: Windows below 11 22H2 (main's `windowsGlass`; absent counts as ready, main always sends it on Windows), Windows' own
 *  Transparency effects off or Energy saver (`systemReducedTransparency`), a solid window (Window opacity at 100 % or Reduce
 *  transparency), or the Material above set to Matte or Glossy (an opaque frame: nothing shows through it). */
export type GlassBlock = 'windows-10' | 'windows-11' | 'system-off' | 'solid' | 'material';
export function windowGlassBlock(state: Pick<BrowserSnapshot, 'windowsGlass' | 'systemReducedTransparency' | 'userReducedTransparency' | 'settings'>): GlassBlock | null {
  const s = state.settings;
  if (state.windowsGlass === 'windows-10' || state.windowsGlass === 'windows-11') return state.windowsGlass;
  if (state.systemReducedTransparency) return 'system-off';
  if ((state.userReducedTransparency ?? s.reducedTransparency) || s.glassOpacity >= 100) return 'solid';
  if (frameMaterialOf(s) !== 'glass') return 'material';
  return null;
}
export const GLASS_REASON: Record<GlassBlock, MessageId> = {
  'windows-10': 'settings.windowsGlassWindows10',
  'windows-11': 'settings.windowsGlassWindows11',
  'system-off': 'settings.windowsGlassSystemOff',
  solid: 'settings.windowsGlassSolid',
  material: 'settings.windowsGlassMaterial',
};

/** Settings › Appearance › Windows glass, right under Material: Acrylic | Mica | Mica Alt in the house segments. Drawn on Windows only
 *  (BrowserSettings.tsx; search offers it only there: availability 'windows-glass'). Greyed, the line under the title says why in the
 *  words of what to change; otherwise it says what each one does. */
export function WindowGlassRow({ state, update }: { state: Pick<BrowserSnapshot, 'windowsGlass' | 'systemReducedTransparency' | 'userReducedTransparency' | 'settings'>; update: (patch: Partial<Settings>) => void }) {
  const value = windowGlassOf(state.settings), block = windowGlassBlock(state);
  // the line under the title: what the three do, or, greyed, the reason (what they do is then read out and shown on the pointer, as on Material)
  return <SettingRow id="windows-glass" title={t('settings.windowsGlass')} detail={block ? t('settings.windowsGlassDetail') : undefined} say={block ? t(GLASS_REASON[block]) : t('settings.windowsGlassDetail')}>
    <Segmented<WindowGlass> label={t('settings.windowsGlass')} value={value} off={block ? WINDOW_GLASSES : undefined}
      options={[['acrylic', t('settings.glassAcrylic')], ['mica', t('settings.glassMica')], ['tabbed', t('settings.glassMicaAlt')]] as const}
      onChange={(windowGlass) => update({ windowGlass })} />
  </SettingRow>;
}
