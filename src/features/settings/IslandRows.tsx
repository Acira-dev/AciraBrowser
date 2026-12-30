import { Select, SettingRow, Switch } from './controls';
import type { BrowserAction, BrowserSnapshot } from '../../runtime/types';
import { islandMode, type IslandMode } from '../island/islandItems';
import { useIslandTold } from '../island/islandStore';
import { t } from '../../i18n';

/** 15.1, Settings › Tabs › Sidebar: the island (src/features/island): when it is there, whether it goes to the top of this Mac's screen (into the notch, or below a round camera; no row on a Mac with neither), and whether it may show sign-in codes from an open inbox. */
export function IslandRows({ state, dispatch }: { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void }) {
  const mode = islandMode(state.settings), { notch } = useIslandTold(true), top = t(notch?.kind === 'camera' ? 'island.toTop' : 'island.toNotch'), set = (patch: Partial<BrowserSnapshot['settings']>) => dispatch({ type: 'settings.update', patch });
  return <>
    <SettingRow id="island" title={t('island.when')} detail={t('island.whenHint')}>
      <Select<IslandMode> label={t('island.when')} value={mode} onChange={island => set({ island })} options={[{ value: 'off', label: t('island.off') }, { value: 'hidden', label: t('island.whenHidden') }, { value: 'always', label: t('island.always') }]}/>
    </SettingRow>
    {notch && <SettingRow id="island-notch" title={top} {...(notch.kind === 'camera' ? { say: t('island.toTopHint') } /* said in the row: switched on, nothing changes until another app is in front */ : { detail: t('island.toNotchHint') })}>
      <Switch label={top} checked={state.settings.islandNotch === true} disabled={mode === 'off'} onChange={islandNotch => set({ islandNotch })}/>
    </SettingRow>}
    <SettingRow id="island-codes" title={t('island.codes')} say={t('island.codesHint')}>
      <Switch label={t('island.codes')} checked={state.settings.islandCodes === true} disabled={mode === 'off'} onChange={islandCodes => set({ islandCodes })}/>
    </SettingRow>
  </>;
}
