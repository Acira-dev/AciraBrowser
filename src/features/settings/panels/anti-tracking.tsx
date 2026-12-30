import { Segmented } from '../../../components/Segmented';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { runtime } from '../../../runtime/client';
import type { AntiTrackingChoice, AntiTrackingStatus, SafeBrowsingStatus } from '../../../runtime/nativeNetwork';
import { Select, SettingGroup, SettingNote, SettingRow, Switch } from '../controls';
import { usePlace } from '../look/Look';
import type { SettingsPanel, SettingsPanelProps } from '../panels';
import { isMac } from '../../../ui/platform';

import { t, translateText } from '../../../i18n';
/** Anti-tracking beyond lists and phishing warnings (stream J). Backed by services `antitracking.*` and `safebrowsing.*`; every note comes from the running browser. */

const message = (error: unknown) => (error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : t('connection.error.generic'));

export function AntiTracking({ disabled, fold, children, part }: { disabled: boolean; fold?: boolean; /** Beta 14.4: Send Global Privacy Control, the same kind of choice, in this group */ children?: ReactNode; /** The switches alone, or the fingerprint choice alone (Protection puts them in two places). */ part?: 'switches' | 'fingerprint' }) {
  const place = usePlace();
  const [status, setStatus] = useState<AntiTrackingStatus>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let alive = true;
    runtime.service({ type: 'antitracking.status' }).then((result) => alive && setStatus(result.antiTracking)).catch((reason) => alive && setProblem(message(reason)));
    return () => { alive = false; };
  }, []);
  const change = useCallback(async (patch: Partial<AntiTrackingChoice>) => {
    setProblem('');
    try { setStatus((await runtime.service({ type: 'antitracking.set', patch })).antiTracking); } catch (reason) { setProblem(message(reason)); }
  }, []);
  const settings = status?.settings;
  return (
    <>
    <SettingGroup title={t("antiTracking.antiTracking")} fold={fold} foldDetail={fold ? t('settings.antiTrackingFoldDetail') : undefined}>
      {part !== 'fingerprint' && <>
      <SettingRow id="anti-cname" title={t("privacy.blockHiddenTrackers")} detail={status ? translateText(status.notes.cname) : t('antiTracking.cnameDetail')}>
        <Switch label={t("antiTracking.blockTrackersHiddenBehindA")} checked={settings?.cnameUncloaking ?? true} disabled={disabled || !settings} onChange={(next) => void change({ cnameUncloaking: next })} />
      </SettingRow>
      <SettingRow id="anti-redirects" title={t("privacy.skipTrackingRedirects")} detail={status ? translateText(status.notes.bounce) : t('privacy.redirects.on')}>
        <Switch label={t("privacy.skipTrackingRedirects")} checked={settings?.skipTrackingRedirects ?? true} disabled={disabled || !settings} onChange={(next) => void change({ skipTrackingRedirects: next })} />
      </SettingRow>
      <SettingRow id="anti-params" title={t("privacy.removeTrackingParameters")} detail={t('privacy.params.on')}>
        <Switch label={t("antiTracking.removeTrackingParametersFromLinks")} checked={settings?.stripTrackingParams ?? true} disabled={disabled || !settings} onChange={(next) => void change({ stripTrackingParams: next })} />
      </SettingRow>
      <SettingRow id="anti-amp" title={t("privacy.openOriginalPagesInsteadOf")} detail={t('antiTracking.ampDetail')}>
        <Switch label={t("privacy.openOriginalPagesInsteadOf")} checked={settings?.deAmp ?? true} disabled={disabled || !settings} onChange={(next) => void change({ deAmp: next })} />
      </SettingRow>
      </>}
      {part !== 'switches' && <>
      <SettingRow id="anti-fingerprint" title={t("privacy.fingerprintProtection")} detail={status ? translateText(status.notes.fingerprint) : t('antiTracking.fingerprintDetail')} say={settings?.pagesUnchanged ? t('antiTracking.fingerprintUnchanged') : undefined}>
        {/* as drawn: Off, Standard or Strict, three words (Strict's note says it can break sites) */}
        <Segmented<'off' | 'standard' | 'strict'> label={t("privacy.fingerprintProtection")} value={settings?.fingerprint ?? 'standard'} off={disabled || !settings || settings.pagesUnchanged ? ['off', 'standard', 'strict'] : undefined} onChange={(next) => void change({ fingerprint: next })} options={[['off', t('antiTracking.fingerprintOff')], ['standard', t("antiTracking.standard")], ['strict', t("antiTracking.strict")]] as const} />
      </SettingRow>
      {!settings?.pagesUnchanged && settings?.fingerprint === 'strict' && <SettingNote>{t("antiTracking.strictAlsoReportsGenericGraphics")}</SettingNote>}
      </>}
      {problem && <SettingNote>{problem}</SettingNote>}
    {children}
    </SettingGroup>
    {/* 15.1, a tester's ask: one switch for a website that does not load or work (desktop/browser-services/page-changes.cjs); one site has its own in the site panel (ShieldsSummary) */}
    {part !== 'switches' && <SettingGroup title={t('settings.unchangedGroup')}>
      <SettingRow id="pages-unchanged" title={t('privacy.pagesUnchanged.title')} detail={t('privacy.pagesUnchanged.detail')} say={place === 'front' || place === 'hero' ? t('settings.unchangedGroup') : undefined}>
        <Switch label={t('privacy.pagesUnchanged.title')} checked={settings?.pagesUnchanged ?? false} disabled={disabled || !settings} onChange={(next) => void change({ pagesUnchanged: next })} />
      </SettingRow>
    </SettingGroup>}
    </>
  );
}

const WORDS: Record<string, string> = {
  off: t('protection.phishing.off'),
  loading: t('antiTracking.listsLoading'),
  downloading: t('antiTracking.listsDownloading'),
  updating: t('antiTracking.listsUpdating'),
  stale: t('antiTracking.listsStale'),
};

/** The one switch for phishing and malware warnings (R4-07): its own row at the top of Privacy & security, with the same name and
 * explanation as setup's Privacy step, reading and writing the same `phishingLists` choice through `antitracking.set`. */
/** `bare`: the row alone, for Privacy › Phishing and malware (Beta 14.4: it was an untitled block of its own). */
export function PhishingProtection({ disabled, bare }: { disabled: boolean; bare?: boolean }) {
  const [status, setStatus] = useState<AntiTrackingStatus>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let alive = true;
    runtime.service({ type: 'antitracking.status' }).then((result) => alive && setStatus(result.antiTracking)).catch((reason) => alive && setProblem(message(reason)));
    return () => { alive = false; };
  }, []);
  const lists = status?.stats.threats;
  const total = lists?.lists.reduce((sum, item) => sum + item.entries, 0) ?? 0;
  const detail = !status ? t('antiTracking.readingState')
    : !status.settings.phishingLists ? WORDS.off
    : lists?.state === 'error' ? t('antiTracking.listsFailed', { error: lists.lastError ?? t('protection.phishing.unknownError') })
    : lists && ['active', 'partial', 'updating', 'stale'].includes(lists.state) && total ? `${lists.state === 'stale' ? WORDS.stale + ' ' : ''}${t('antiTracking.listsActive', { count: total })}${lists.warned ? ' ' + t('antiTracking.listsWarned', { count: lists.warned }) : ''}`
    : WORDS[lists?.state ?? 'downloading'] ?? WORDS.downloading;
  const change = async (next: boolean) => {
    setProblem('');
    try { setStatus((await runtime.service({ type: 'antitracking.set', patch: { phishingLists: next } })).antiTracking); } catch (reason) { setProblem(message(reason)); }
  };
  const rows = (
    <>
      <SettingRow id="phishing-lists" title={t("privacy.phishingProtection")} detail={detail} info={t("setup.phishing.info")}>
        <Switch label={t("privacy.phishingProtection")} checked={status?.settings.phishingLists ?? true} disabled={disabled || !status} onChange={(next) => void change(next)} />
      </SettingRow>
      {problem && <SettingNote>{problem}</SettingNote>}
    </>
  );
  return bare ? rows : <SettingGroup>{rows}</SettingGroup>;
}

export function PhishingLists({ disabled, children, after, fold }: { disabled: boolean; children?: ReactNode; /** rows after the scam-page row (Safe Browsing with your own key) */ after?: ReactNode; fold?: boolean }) {
  const inBox = usePlace() === 'hero'; // the lists' long words wait behind the row's i there
  const [status, setStatus] = useState<AntiTrackingStatus>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let alive = true;
    runtime.service({ type: 'antitracking.status' }).then((result) => alive && setStatus(result.antiTracking)).catch((reason) => alive && setProblem(message(reason)));
    return () => { alive = false; };
  }, []);
  const changePage = async (next: boolean) => {
    setProblem('');
    try { setStatus((await runtime.service({ type: 'antitracking.set', patch: { pageWarnings: next } })).antiTracking); } catch (reason) { setProblem(message(reason)); }
  };
  return (
    <SettingGroup title={t("settings.scamsGroup")} fold={fold} foldDetail={fold ? t('settings.phishingFoldDetail') : undefined}>
      {children}
      <SettingRow id="page-warnings" title={t("privacy.warnAboutScamPages")} detail={(isMac() ? t('antiTracking.pageWarningsDetailMac') : t('antiTracking.pageWarningsDetail')) + ' ' + t("antiTracking.usesThreePublicListsDownloaded")}>
        <Switch label={t("privacy.warnAboutScamPages")} checked={status?.settings.pageWarnings ?? true} disabled={disabled || !status} onChange={(next) => void changePage(next)} />
      </SettingRow>
      {problem && <SettingNote>{problem}</SettingNote>}
      {after}
    </SettingGroup>
  );
}

/** "Passkeys and security keys" (28 Oct; Beta 15: on for Windows until the person turns it off). Reads and writes the `passkeys` choice through `antitracking.set`; the passkey guard
 * in every web frame asks the main process at each call, so turning it off applies to open pages at once. Pages loaded while it was off carry a Permissions-Policy
 * header denying passkeys (the engine's own backstop), so turning it on reaches them after a reload: the note says so. */
export function Passkeys({ disabled }: { disabled: boolean }) {
  const [status, setStatus] = useState<AntiTrackingStatus>();
  const [problem, setProblem] = useState('');
  const [justOn, setJustOn] = useState(false);
  useEffect(() => {
    let alive = true;
    runtime.service({ type: 'antitracking.status' }).then((result) => alive && setStatus(result.antiTracking)).catch((reason) => alive && setProblem(message(reason)));
    return () => { alive = false; };
  }, []);
  const change = async (next: boolean) => {
    setProblem('');
    try { setStatus((await runtime.service({ type: 'antitracking.set', patch: { passkeys: next } })).antiTracking); setJustOn(next); } catch (reason) { setProblem(message(reason)); }
  };
  return (
    <SettingGroup title={t("settings.passkeysGroup")}>
      <SettingRow id="passkeys" title={t("privacy.passkeysAndSecurityKeys")} detail={t("privacy.passkeysDetail")}>
        <Switch label={t("privacy.passkeysAndSecurityKeys")} checked={status?.settings.passkeys ?? false} disabled={disabled || !status} onChange={(next) => void change(next)} />
      </SettingRow>
      {problem && <SettingNote>{problem}</SettingNote>}
      {justOn && !problem && <SettingNote>{t("privacy.passkeysReload")}</SettingNote>}
    </SettingGroup>
  );
}

/** `bare`: the row alone, for Protection › Scams, phishing and malware (Beta 14.4: one group for the three). */
export function SafeBrowsing({ disabled, bare }: { disabled: boolean; bare?: boolean }) {
  const [status, setStatus] = useState<SafeBrowsingStatus>();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let alive = true;
    runtime.service({ type: 'safebrowsing.status' }).then((result) => alive && setStatus(result.safeBrowsing)).catch((reason) => alive && setProblem(message(reason)));
    return () => { alive = false; };
  }, []);
  const run = async (request: { type: 'safebrowsing.set-key'; key: string } | { type: 'safebrowsing.clear-key' }) => {
    setBusy(true); setProblem('');
    try { setStatus((await runtime.service(request)).safeBrowsing); setKey(''); } catch (reason) { setProblem(message(reason)); } finally { setBusy(false); }
  };
  const detail = !status ? t('antiTracking.readingState')
    : status.state === 'off-no-key' ? t('antiTracking.safeBrowsingNoKey')
    : status.state === 'ready' ? t('antiTracking.safeBrowsingReady')
    : status.state === 'error' ? t('antiTracking.safeBrowsingError', { error: status.lastError ?? t('antiTracking.safeBrowsingListsFailed') })
    : t('protection.phishing.listDownloading');
  return (
    bare ? <>
      <SettingRow id="safe-browsing-key" title={t("privacy.safeBrowsingWithYourOwn")} detail={`${detail} ${t("antiTracking.anExtraForPeopleWho")}`} stacked>
        {status?.hasKey ? (
          <button type="button" className="st-button" disabled={disabled || busy} onClick={() => void run({ type: 'safebrowsing.clear-key' })}>{t("antiTracking.removeKey")}</button>
        ) : (
          <div style={{ display: 'flex', gap: 8, width: '100%', minWidth: 0 }}>
            <input className="st-input ab-input" style={{ flex: 1, minWidth: 0 }} type="password" autoComplete="off" spellCheck={false} aria-label={t("antiTracking.googleSafeBrowsingApiKey")} placeholder={t("antiTracking.pasteYourGoogleSafeBrowsing")} value={key} disabled={disabled || busy} onChange={(event) => setKey(event.target.value)} />
            <button type="button" className="st-button primary" disabled={disabled || busy || !key.trim()} onClick={() => void run({ type: 'safebrowsing.set-key', key })}>{t("antiTracking.turnOn")}</button>
          </div>
        )}
      </SettingRow>
      {problem && <SettingNote>{problem}</SettingNote>}
    </> : <SettingGroup title={t("antiTracking.googleSafeBrowsingOptional")} fold>
      <SettingRow id="safe-browsing-key" title={t("privacy.safeBrowsingWithYourOwn")} detail={`${detail} ${t("antiTracking.anExtraForPeopleWho")}`} stacked>
        {status?.hasKey ? (
          <button type="button" className="st-button" disabled={disabled || busy} onClick={() => void run({ type: 'safebrowsing.clear-key' })}>{t("antiTracking.removeKey")}</button>
        ) : (
          <div style={{ display: 'flex', gap: 8, width: '100%', minWidth: 0 }}>
            <input className="st-input ab-input" style={{ flex: 1, minWidth: 0 }} type="password" autoComplete="off" spellCheck={false} aria-label={t("antiTracking.googleSafeBrowsingApiKey")} placeholder={t("antiTracking.pasteYourGoogleSafeBrowsing")} value={key} disabled={disabled || busy} onChange={(event) => setKey(event.target.value)} />
            <button type="button" className="st-button primary" disabled={disabled || busy || !key.trim()} onClick={() => void run({ type: 'safebrowsing.set-key', key })}>{t("antiTracking.turnOn")}</button>
          </div>
        )}
      </SettingRow>
      {problem && <SettingNote>{problem}</SettingNote>}
    </SettingGroup>
  );
}

function Panel({ state }: SettingsPanelProps) {
  const profile = state.browserProfiles.find((item) => item.id === state.activeBrowserProfileId);
  const disabled = Boolean(profile?.private);
  return (
    <>
      <AntiTracking disabled={disabled} />
      <PhishingLists disabled={disabled} />
      {/* No passkey choice on a Mac: the guard answers there with no setting (passkey-guard-preload.cjs), so the switch did nothing. */}
      {!isMac() && <Passkeys disabled={disabled} />}
      <SafeBrowsing disabled={disabled} />
    </>
  );
}

const panel: SettingsPanel = { section: 'Protection', order: 21, placed: true, Component: Panel };
export default panel;
