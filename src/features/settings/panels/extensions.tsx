import { ExtensionManager } from '../../../components/ExtensionManager';
import { SettingAct, SettingCrossLink, SettingGroup, SettingRow, Switch } from '../controls';
import { Behind, Front, Hero, Inside } from '../look/Look';
import type { SettingsPanel, SettingsPanelProps } from '../panels';

import { t } from '../../../i18n';
/** Chrome Web Store install and extension management. The manager itself lives in components/ExtensionManager. */
const STORE_URL = 'https://chromewebstore.google.com/category/extensions';

function Extensions({ state, dispatch }: SettingsPanelProps) {
  const profile = state.browserProfiles.find((item) => item.id === state.activeBrowserProfileId);
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  const about = `${t("ext.settingsDetail")} ${t("extensionmanager.extensionsAreKeptSeparatelyFor")}`;
  const shortcuts = <SettingCrossLink to="shortcuts-extensions" section="Shortcuts" title={t("nativeCore.keyboardShortcuts")} value="" />;
  if (!profile) return null;
  // 22 Dec, as drawn: the box is the extensions themselves and the way to add one; under it Keyboard shortcuts, Allow in private windows and Developer, each a row
  return (
    <ExtensionManager profileId={profile.id} profileName={profile.name} tab={tab} privateMode={Boolean(profile.private)} onGetExtensions={() => dispatch({ type: 'tab.new', url: STORE_URL })} frame={({ box, list, busy, ready, setPrivate, load, refresh }) => {
      const allowed = list.filter((item) => item.privateAllowed).length;
      return <>
        <Hero id="extensions" label={t("privacy.chromeWebStoreExtensions")}><Inside><SettingGroup>
          <div data-setting="extensions-manager" aria-description={about} />
          {box}
        </SettingGroup></Inside></Hero>
        <Front><SettingGroup>{shortcuts}</SettingGroup></Front>
        <Behind>
          {/* H29 (review): with no extension there is nothing to allow in private tabs; the box above already says "No extensions yet" and where to get them */}
          {list.length > 0 && <SettingGroup title={t("ext.privateTitle")} id="extensions-private" foldValue={allowed ? t("extensionmanager.privateCount", { count: allowed, total: list.length }) : t("extensionmanager.off")} foldDetail={t("ext.settingsDetail")}>
            {list.map((item) => <SettingRow key={item.id} title={item.name}>
              <Switch label={`${t("extensionmanager.allowInPrivate")}: ${item.name}`} checked={item.privateAllowed ?? false} disabled={busy || !item.enabled} onChange={(next) => setPrivate(item.id, next)} />
            </SettingRow>)}
          </SettingGroup>}
          <SettingGroup title={t("main.developer")} id="extensions-developer">
            <SettingAct id="extensions-load" title={t("extensionmanager.loadFromFolder")} detail={t("extensionmanager.loadAnExtensionYouAre")} disabled={busy || !ready} onPress={load} />
            <SettingAct id="extensions-refresh" title={t("extensionmanager.refreshExtensions")} disabled={busy} onPress={refresh} />
          </SettingGroup>
        </Behind>
      </>;
    }} />
  );
}

const panel: SettingsPanel = { section: 'Extensions', icon: 'extensions', order: 30, Component: Extensions };
export default panel;
