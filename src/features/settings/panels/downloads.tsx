import { useEffect, useState } from 'react';
import type { DownloadPreferences } from '../../../runtime/nativeCore';
import { Select, SettingGroup, SettingNote, SettingRow, Switch } from '../controls';
import { native, readable } from '../nativeClient';
import type { SettingsPanel } from '../panels';
import { Front, Hero, Inside } from '../look/Look';
import { FolderPicture } from '../look/Pictures';
import '../native-core.css';

import { t } from '../../../i18n';
type Apply = (request: Parameters<typeof native>[0]) => void;
/** 15.1: a screenshot is always copied; this says what else happens. The folder's own line stands right under it while its choice is on; choosing it with no folder yet opens the chooser at once (Cancel there keeps the choice as it was). */
function AfterScreenshot({ prefs, apply }: { prefs: DownloadPreferences; apply: Apply }) {
  const after = prefs.screenshotAfter, folder = prefs.screenshotFolder, choose = () => apply({ type: 'downloads.choose-screenshot-folder' });
  return (<>
    <SettingRow id="downloads-screenshots-folder" title={t('shots.after')} detail={t('shots.afterDetail')}>
      <Select label={t('shots.after')} value={after} options={[{ value: 'copy', label: t('shots.afterCopy') }, { value: 'folder', label: t('shots.afterFolder') }, { value: 'ask', label: t('shots.afterAsk') }]}
        onChange={(value) => (value === 'folder' && !folder ? choose() : apply({ type: 'downloads.preferences.set', screenshotAfter: value }))} />
    </SettingRow>
    {after === 'folder' && <SettingRow title={t('downloads.screenshotsFolder')} say={prefs.screenshotFolderMissing ? t('shots.afterMissing') : undefined}>
      <div className="nc-actions">
        {folder && <span className="nc-mono nc-path" title={folder}>{'‪' + folder}</span>}
        <button type="button" className="st-button" onClick={choose}>{folder ? t('downloads.change') : t('downloads.choose')}</button>
      </div>
    </SettingRow>}
  </>);
}

function Downloads() {
  const [prefs, setPrefs] = useState<DownloadPreferences | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    native({ type: 'downloads.preferences' }).then((result) => setPrefs(result.downloads?.preferences ?? null), (failure) => setError(readable(failure)));
  }, []);
  const apply = (request: Parameters<typeof native>[0]) => {
    setError('');
    native(request).then((result) => result.downloads && setPrefs(result.downloads.preferences), (failure) => setError(readable(failure)));
  };
  if (!prefs) return error ? <p className="nc-message" data-bad role="alert">{error}</p> : null;
  return (
    <>
      <Hero id="downloads" label={t("downloads.saveFiles")}><FolderPicture /><Inside><SettingGroup title={t("downloads.saveFiles")}>
        <SettingRow id="downloads-folder" title={t("nativeCore.downloadLocation")} detail={prefs.folderMissing ? t('downloads.folderMissing') : t('downloads.folderDetail')}>
          <div className="nc-actions">
            <span className="nc-mono nc-path" title={prefs.folder}>{'‪' + prefs.folder}</span>
            <button type="button" className="st-button" onClick={() => apply({ type: 'downloads.choose-folder' })}>{t("downloads.change")}</button>
            {prefs.customFolder && <button type="button" className="nc-link" onClick={() => apply({ type: 'downloads.preferences.set', folder: null })}>{t("downloads.useDefault")}</button>}
          </div>
        </SettingRow>
        <AfterScreenshot prefs={prefs} apply={apply} />
      </SettingGroup></Inside></Hero>
      {error && <p className="nc-message" data-bad role="alert">{error}</p>}
      {/* Easy Files (Beta 14 AB): the pop-up of recent files at a page's upload button. On in normal windows; off in private windows unless allowed. */}
      <Front><SettingGroup title={t("downloads.uploadFiles")}>
        <SettingRow id="downloads-ask" title={t("nativeCore.askWhereToSaveEach")} detail={t("nativeCore.showTheSaveDialogFor")}>
          <Switch checked={prefs.askWhere} label={t("nativeCore.askWhereToSaveEach")} onChange={(askWhere) => apply({ type: 'downloads.preferences.set', askWhere })} />
        </SettingRow>
        <SettingRow id="downloads-offer-files" title={t("downloads.offerFiles")} detail={t("downloads.offerFilesDetail")}>
          <Switch checked={prefs.offerFiles} label={t("downloads.offerFiles")} onChange={(offerFiles) => apply({ type: 'downloads.preferences.set', offerFiles })} />
        </SettingRow>
        <SettingRow id="downloads-offer-files-private" title={t("downloads.offerFilesPrivate")} detail={t("downloads.offerFilesPrivateDetail")}>
          <Switch checked={prefs.offerFilesPrivate} label={t("downloads.offerFilesPrivate")} onChange={(offerFilesPrivate) => apply({ type: 'downloads.preferences.set', offerFilesPrivate })} />
        </SettingRow>
      </SettingGroup></Front>
      {/* a safety notice 14.11 shows for a reason: one short line, the whole of it read out (22 Dec) */}
      <p className="sx-line" data-form-item aria-description={t("downloads.downloadsNeverOpenOnTheir")}>{t("downloads.neverOpenShort")}</p>
    </>
  );
}

const panel: SettingsPanel = { section: 'Downloads', icon: 'inbox', order: 55, Component: Downloads };
export default panel;
