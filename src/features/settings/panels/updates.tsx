import { useCallback, useEffect, useRef, useState } from 'react';
import { runtime } from '../../../runtime/client';
import { insiderCall, useFeedbackView } from '../../../runtime/feedback';
import type { UpdateStatus } from '../../../runtime/nativeNetwork';
import type { ReactNode } from 'react';
import { SettingGroup, SettingNote, SettingRow, Switch } from '../controls';
import { Segmented } from '../../../components/Segmented';
import { BrandLogo } from '../../../components/BrandLogo';
import { Front, Hero, HeroName, Keys } from '../look/Look';
import { Key } from '../../agent-ui/Parts';
import type { SettingsPanel } from '../panels';
import { version as aciraVersion } from '../../../../package.json';
import { chromiumSuffix, releaseVersion } from '../../../ui/releaseVersion';

import { t } from '../../../i18n';
import { describe, rowAction } from '../updateRow';
import { lastResortUrl } from '../../updates/useUpdateReady';
const chromium = /Chrome\/(\d+)/.exec(typeof navigator === 'undefined' ? '' : navigator.userAgent)?.[1];

const message = (error: unknown) => (error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : t('connection.error.generic'));

/** 22 Dec, as drawn: About is the mark, the version and its one key in the box, then the rows (the page's own, `children`, go between: Default browser first, Run setup again last). */
export function Updates({ first, last }: { first?: ReactNode; last?: ReactNode }) {
  const [status, setStatus] = useState<UpdateStatus>();
  const [problem, setProblem] = useState('');
  // Beta 14 AH: "Insider builds" is offered only to a profile with a valid Insider pass (and an Insider feed): while the programme is hidden or there is no pass, there is no row.
  const insider = useFeedbackView('updates').insider;
  const refresh = useCallback(async () => { try { setStatus((await runtime.service({ type: 'update.status' })).update); } catch (reason) { setProblem(message(reason)); } }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  // Every change, wherever it came from (the toolbar panel's ring, a look in the background, a failure): without this a download resumed from
  // the panel kept this row on "paused" with Resume download, since the timer below only runs while it checks or downloads.
  useEffect(() => runtime.subscribeBrowser?.((event) => { if (event.type === 'update-changed') void refresh(); }), [refresh]);
  useEffect(() => {
    if (!status || !['checking', 'downloading'].includes(status.status)) return;
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer);
  }, [status, refresh]);
  const refocus = useRef(false), rowButton = () => document.querySelector<HTMLButtonElement>('[data-setting="about-version"] .au-key');
  const act = async (type: 'update.check' | 'update.download' | 'update.pause' | 'update.resume' | 'update.install') => {
    setProblem('');
    // The row's button goes off while a download runs; a keyboard user gets it back, focused, when it ends.
    refocus.current = document.activeElement === rowButton();
    // A Mac's check is answered only when it is over (one to three seconds): say it is checking from the press, not afterwards.
    if (type === 'update.check') setStatus((current) => current && { ...current, status: 'checking', error: null });
    // 14.10 (PL-14): Restart to update held by a running agent task says why on the row's own problem line
    try { const result = await runtime.service({ type }); setStatus(result.update); if (result.held) setProblem(result.held); } catch (reason) { setProblem(message(reason)); }
  };
  const auto = async (enabled: boolean) => {
    setProblem('');
    try { setStatus((await runtime.service({ type: 'update.auto', enabled })).update); } catch (reason) { setProblem(message(reason)); }
  };
  const channel = async (value: 'stable' | 'beta') => {
    setProblem('');
    try { setStatus((await runtime.service({ type: 'update.channel', channel: value })).update); } catch (reason) { setProblem(message(reason)); }
  };
  const busy = status?.status === 'checking' || status?.status === 'downloading', button = rowAction(status);
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    if (document.activeElement === document.body) rowButton()?.focus();
  }, [busy]);
  const key = button.action === 'update.install' ? <Key kind="main" onClick={() => void act('update.install')}>{t("updates.restartToUpdate")}</Key>
    : button.action === 'update.resume' ? <Key kind="main" onClick={() => void act('update.resume')}>{t('updates.resume')}</Key>
    : button.action === 'update.pause' ? <Key onClick={() => void act('update.pause')}>{t('updates.pause')}</Key>
    : button.action === 'update.download' ? <Key kind="main" disabled={button.disabled} onClick={() => void act('update.download')}>{t("updates.download")}</Key>
    : <Key disabled={button.disabled} onClick={() => void act('update.check')}>{button.retry ? t("updates.tryAgain") : t("updates.checkForUpdates")}</Key>;
  return (<>
    <Hero id="about-version" label={t("updates.aciraAciraversionChromium", { aciraVersion: releaseVersion(aciraVersion), chromium: chromiumSuffix(chromium) })}>
      <div className="sx-logo"><BrandLogo mark /></div>
      {/* the version by its name (Chromium's is read out with the box), what the updates are doing, and the one key */}
      <div data-setting="app-updates"><HeroName name={`Acira ${releaseVersion(aciraVersion)}` /* i18n-ignore the product's name and version */} line={describe(status)} /></div>
      <Keys narrow>{key}</Keys>
      {problem && <SettingNote>{problem}</SettingNote>}
      {(status?.status === 'error' || status?.status === 'paused') && status.error && <SettingNote>{t('import.technicalDetails')}: {status.error}</SettingNote>}
      {lastResortUrl(status) && <SettingNote><button type="button" className="acira-button acira-button-quiet" onClick={() => void runtime.dispatch({ type: 'tab.new', url: lastResortUrl(status)! })}>{t('update.lastResort')}</button></SettingNote>}
    </Hero>
    <Front><SettingGroup title={t("updates.updates")}>
      {first}
      <SettingRow id="app-updates-auto" title={t("updates.downloadUpdatesAutomatically")} detail={t("updates.autoDetail")}>
        <Switch label={t("updates.downloadUpdatesAutomatically")} checked={status?.autoDownload ?? true} disabled={!status?.supported} onChange={(next) => void auto(next)} />
      </SettingRow>
      <SettingRow id="app-updates-channel" title={t("updates.updateChannel")} detail={`${status?.channel === 'beta' ? t('updates.betaDetail') : t('updates.stableDetail')} ${t("updates.updatesComeFromGithubReleases")}`}>
        <Segmented<'stable' | 'beta'> label={t("updates.updateChannel")} value={status?.channel ?? 'stable'} off={!status?.supported ? ['stable', 'beta'] : undefined} options={[['stable', t("updates.stable")], ['beta', t("updates.beta")]] as const} onChange={(next) => void channel(next)} />
      </SettingRow>
      {insider.channel.offered && <SettingRow id="app-updates-insider" title={t('insider.settings.title')} detail={t('insider.settings.detail')}>
        <Switch label={t('insider.settings.title')} checked={insider.channel.on} disabled={!status?.supported} onChange={(next) => void insiderCall({ type: 'insider.channel', on: next }).then(() => refresh())} />
      </SettingRow>}
      {last}
    </SettingGroup></Front>
  </>);
}

const panel: SettingsPanel = { section: 'About', order: 50, placed: true, Component: () => <Updates /> };
export default panel;
