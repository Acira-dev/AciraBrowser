import { Segmented } from '../../components/Segmented';
import { SettingRow, Switch } from './controls';
import type { Settings } from '../../runtime/types';
import { t } from '../../i18n';

type Row = { settings: Pick<Settings, 'linkPreview' | 'linkPreviewSize' | 'linkPreviewOwn' | 'moveTabs'>; update: (patch: Partial<Settings>) => void };
type PreviewSize = 'small' | 'medium' | 'large' | 'own';
const SIZES = ['small', 'medium', 'large'] as const;

/** Settings › Tabs › Previews: how big a link preview opens (desktop/rewind/peek-size.cjs). "Your size" is there, chosen, only while an edge of a preview was dragged to a size of one's own; picking one of
 *  the three drops it. Greyed while link previews are off, as the choice is kept. */
export function PreviewSizeRow({ settings, update }: Row) {
  const own = Boolean(settings.linkPreviewOwn), off = settings.linkPreview === false, value: PreviewSize = own ? 'own' : settings.linkPreviewSize ?? 'medium';
  const options = [...SIZES.map(size => [size, t(`previewsize.${size}`)] as const), ...(own ? [['own', t('previewsize.own')] as const] : [])];
  return (
    <SettingRow id="link-preview-size" title={t('previewsize.title')} detail={t('previewsize.detail')}>
      <Segmented<PreviewSize> label={t('previewsize.title')} value={value} options={options} off={off ? [...SIZES, 'own'] : undefined}
        onChange={size => { if (size !== 'own') update({ linkPreviewSize: size, linkPreviewOwn: null }); }} />
    </SettingRow>
  );
}

/** Settings › Appearance › Size and motion: whether pages move as tabs open, close and change (desktop/tab-travel.cjs). With animations off (the setting above, or the system's Reduce motion) nothing moves
 *  whatever this says: the switch is greyed and the line says why. */
export function MoveTabsRow({ settings, still, update }: Row & { still: boolean }) {
  return (
    <SettingRow id="move-tabs" title={t('movetabs.title')} detail={t(still ? 'movetabs.offDetail' : 'movetabs.detail')}>
      <Switch label={t('movetabs.title')} checked={settings.moveTabs !== false && !still} disabled={still} onChange={moveTabs => update({ moveTabs })} />
    </SettingRow>
  );
}
