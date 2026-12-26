import { Headline } from '../look/Look';
import { isWindows } from '../../../ui/platform';
import './privacy.css';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { runtime } from '../../../runtime/client';
import type { BrowsingDataCategory, BrowsingDataRange, BrowsingDataStatus, HttpsOnlyStatus, ProtectionRow, ProxyChoice, ProxyStatus } from '../../../runtime/nativeNetwork';
import type { NativeNetworkStatus } from '../../../runtime/nativeNetwork';
import { useConnection } from '../../connection/useConnection';
import { useVpn } from '../../connection/useVpn';
import { currentLocale, useT, t as tr } from '../../../i18n';
import { USAGE_COPY, useMetrics } from '../../metrics/useMetrics';
import {UsageOffNotice} from '../../metrics/UsageOffNotice';
import {UsageSent} from '../../metrics/UsageSent';
import { Select, SettingCrossLink, SettingGroup, SettingNote, SettingRow, Switch } from '../controls';
import { SecuredSettings } from '../../workspaces/SecuredSettings';
import type { SettingsPanel, SettingsPanelProps } from '../panels';
import { Behind, Hero, HeroName, Inside, Picks } from '../look/Look';
import { ConnectionPicture } from '../look/Pictures';
import { Segmented } from '../../../components/Segmented';

/** Privacy panels backed by the native protection services. Every row shows what the running browser really does. */

const message = (error: unknown) => (error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : tr("connection.error.generic"));
const STATE_LABEL: Record<ProtectionRow['state'], string> = { on: tr("usage.on"), off: tr("usage.off"), optional: tr("usage.off"), system: tr("privacy.state.system"), unavailable: tr("privacy.state.unavailable"), preparing: tr("setup.gettingReady") };

function useAsync<T>(load: () => Promise<T>, deps: unknown[]) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    let alive = true;
    load().then((next) => alive && (setValue(next), setError(''))).catch((reason) => alive && setError(message(reason)));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => reload(), [reload]);
  return { value, setValue, error, reload };
}

export function Overview({ bare }: { bare?: boolean } = {}) {
  const { value, error } = useAsync(async () => (await runtime.service({ type: 'protection.status' })).protection, []);
  const active = value?.rows.filter((row) => row.state === 'on').length ?? 0;
  // Linux without Chromium's page sandbox (the system cannot start it): one plain sentence here, where Protection stands; it is not a pop-up at start.
  const sandbox = value?.rows.find((item) => item.id === 'page-sandbox' && item.state === 'off');
  // Design audit A3-40 (25 Dec): "Each one has its own switch below", so the number is the switches drawn in this card that are on, and it follows every press (it was the engine's 13 over 9 switches).
  const [drawn, setDrawn] = useState<number | null>(null);
  useEffect(() => {
    const box = document.querySelector<HTMLElement>('.st-row[data-setting="protection-overview"]')?.closest<HTMLElement>('.sx-hero'); if (!box) { setDrawn(null); return; }
    const count = () => setDrawn(box.querySelectorAll('[role=switch][aria-checked="true"]').length);
    count(); const observer = new MutationObserver(count); observer.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-checked'] });
    return () => observer.disconnect();
  }, [bare, value]);
  const row = <><SettingRow id="protection-overview" title={value ? ((drawn ?? active) ? tr("privacy.protectionIsOn") : tr("privacy.protectionIsOff")) : tr("privacy.protection")} say={error || (value ? tr("privacy.protectionsActive", { count: drawn ?? active }) : tr("privacy.readingProtection"))} />{sandbox && <SettingNote>{sandbox.detail}</SettingNote>}</>;
  // Beta 14.4: `bare` puts the row in Privacy › Protection, under Block ads and trackers (it was an untitled block of its own).
  return bare ? row : <SettingGroup>{row}</SettingGroup>;
}

/** Beta 14.4: Privacy › Cookies and banners: third-party cookies, then the two cookie-banner rows (children, from ContentFilters part="banners"). */
export function Cookies({ disabled, children }: { disabled: boolean; children?: ReactNode }) {
  const { value, setValue, error } = useAsync(async () => (await runtime.service({ type: 'network.status' })).network, []);
  const [problem, setProblem] = useState('');
  const mode = value?.saved.cookies ?? 'block';
  const change = async (next: 'block' | 'allow') => {
    if (!value) return;
    setProblem('');
    try {
      const result = await runtime.service({ type: 'network.set', choice: { gpc: value.saved.gpc, dns: value.saved.dns, cookies: next } });
      if (result.network) setValue(result.network as NativeNetworkStatus);
    } catch (reason) { setProblem(message(reason)); }
  };
  const running = value?.engine?.thirdPartyCookies;
  return (
    <SettingGroup title={tr("settings.cookiesBannersGroup")}>
      <SettingRow id="third-party-cookies" title={tr("privacy.cookiesOtherSites")} detail={tr("privacy.cookiesDetail")}>
        <Segmented<'block' | 'allow'> label={tr("privacy.cookiesOtherSites")} value={mode} off={disabled || !value ? ['block', 'allow'] : undefined} onChange={(next) => void change(next)} options={[['block', tr("permission.block")], ['allow', tr("permission.allow")]] as const} />
      </SettingRow>
      {(error || problem) && <SettingNote>{error || problem}</SettingNote>}
      {value && running && running !== mode && <SettingNote>{tr(running === 'block' ? "privacy.restartCookiesBlocked" : "privacy.restartCookiesAllowed")}</SettingNote>}
    {children}
    </SettingGroup>
  );
}

/** Beta 14.4: `bare` gives the row alone, for the one Protection lists fold (there were two groups with that title). */
export function ListUpdates({ disabled, bare }: { disabled: boolean; bare?: boolean }) {
  const { value, setValue, error } = useAsync(async () => (await runtime.service({ type: 'filters.lists-status' })).filterLists, []);
  const [problem, setProblem] = useState('');
  const toggle = async (enabled: boolean) => {
    setProblem('');
    try { setValue((await runtime.service({ type: 'filters.lists-auto', enabled })).filterLists); } catch (reason) { setProblem(message(reason)); }
  };
  const rows = (
    <>
      <SettingRow id="filter-lists-auto" title={tr("privacy.updateListsAutomatically")} detail={tr("privacy.listsDetail")}>
        <Switch label={tr("privacy.updateProtectionListsAutomatically")} checked={value?.automatic ?? true} disabled={disabled || !value} onChange={(next) => void toggle(next)} />
      </SettingRow>
      {(error || problem) && <SettingNote>{error || problem}</SettingNote>}
    </>
  );
  return bare ? rows : <SettingGroup title={tr("privacy.protectionLists")} fold>{rows}</SettingGroup>;
}

export function Https({ disabled }: { disabled: boolean }) {
  const { value, setValue, error } = useAsync(async () => (await runtime.service({ type: 'https.status' })).https as HttpsOnlyStatus | undefined, []);
  const [problem, setProblem] = useState('');
  const toggle = async (enabled: boolean) => {
    setProblem('');
    try { setValue({ profile: (await runtime.service({ type: 'https.set', enabled })).https as HttpsOnlyStatus['profile'] }); } catch (reason) { setProblem(message(reason)); }
  };
  return (
    <SettingGroup title={tr("privacy.secureConnections")}>
      <SettingRow id="https-only" title={tr("privacy.alwaysUseHttps")} detail={tr("privacy.httpsDetail")}>
        <Switch label={tr("privacy.alwaysUseHttps")} checked={Boolean(value?.profile?.enabled)} disabled={disabled || !value?.profile} onChange={(next) => void toggle(next)} />
      </SettingRow>
      {(error || problem) && <SettingNote>{error || problem}</SettingNote>}
    </SettingGroup>
  );
}

/** The proxy / VPN-app choice. Its home is Settings › Connection (panels/proxy.tsx renders it: R3-74); the code stays with the other native network panels. */
export function ProxySettings({ disabled: profileLocked }: { disabled: boolean }) {
  const c = useConnection(), vpn = useVpn();
  const retrying=useRef(false);
  useEffect(()=>{if(c.ready&&retrying.current){retrying.current=false;if(document.activeElement===document.body)document.querySelector('[data-setting="connection"]')?.querySelector<HTMLElement>('button:not([disabled]),select:not([disabled])')?.focus({preventScroll:true});}},[c.ready]);
  const proxy = c.mode === 'proxy';
  // An extension that holds the profile's proxy (chrome.proxy.settings) wins over the person's choice until it lets go; the choice below stays saved.
  const held = c.controlledBy;
  const disabled = profileLocked || Boolean(held);
  const heldMode = held ? { direct: tr("connection.controlled.mode.direct"), system: tr("connection.controlled.mode.system"), auto_detect: tr("connection.controlled.mode.auto_detect"), pac_script: tr("connection.controlled.mode.pac_script"), fixed_servers: tr("connection.controlled.mode.fixed_servers") }[held.mode] : '';
  return (
    <><Hero id="connection" label={tr("connection.proxyGroup")}>
      <ConnectionPicture proxy={proxy} />
      <HeroName name={tr("privacy.howThisProfileConnects")} line={tr(proxy ? "privacy.proxyOnDetail" : "privacy.proxyVpnDetail")} />
      <div className="sx-mode" data-setting="proxy"><Segmented label={tr("privacy.connection")} value={c.mode} off={disabled || !c.ready ? ['vpn', 'proxy'] : undefined} onChange={c.setMode} options={[['vpn', tr("privacy.useMyVpnApp")], ['proxy', tr("connection.proxyGroup")]] as const} /></div>
      <Inside><SettingGroup title={tr("connection.proxyGroup")}>
      {!c.ready&&c.loading&&!c.problem&&<SettingNote><span role="status">{tr("local.loadingConnection")}</span></SettingNote>}
      {!c.ready&&c.problem&&<SettingNote><span role="alert">{c.problem}</span> <button type="button" className="st-button" disabled={disabled} aria-disabled={c.loading} aria-busy={c.loading} onClick={()=>{if(!c.loading){retrying.current=true;c.reload();}}}>{c.loading?tr("cleanup.checking"):tr("ne.tryAgain")}</button></SettingNote>}
      {held && (
        <SettingRow id="proxy-controlled" title={tr("connection.controlled.title", { name: held.name })} detail={tr("connection.controlled.detail", { name: held.name, mode: heldMode })} stacked>
          <button type="button" className="st-button primary" disabled={profileLocked || c.busy} onClick={() => void c.takeBack()}>{tr("connection.controlled.takeBack")}</button>
        </SettingRow>
      )}
      {c.detected.length > 0 && <SettingNote>{tr("privacy.vpnDetected", { count: c.detected.length, names: c.detected.map((item) => item.name).join(' / ') })}</SettingNote>}
      {proxy && (
        <>
          <SettingRow title={tr("privacy.proxyType")} detail={tr("privacy.proxyTypeDetail")}>
            <Select label={tr("privacy.proxyType")} value={c.scheme} disabled={disabled} onChange={c.setScheme} options={[{ value: 'http', label: tr("privacy.httpOrHttps") }, { value: 'socks5', label: 'SOCKS5' }]} />
          </SettingRow>
          <SettingRow title={tr("acirasidebar.address")} detail={tr("privacy.addressDetail")}>
            <input className="st-input ab-input" aria-label={tr("privacy.proxyHost")} placeholder="proxy.example.com" value={c.host} disabled={disabled} onChange={(event) => c.setHost(event.target.value)} />
            <input className="st-input ab-input" style={{ width: 84, marginLeft: 8 }} aria-label={tr("privacy.proxyPort")} inputMode="numeric" placeholder="8080" value={c.port} disabled={disabled} onChange={(event) => c.setPort(event.target.value)} />
          </SettingRow>
          <SettingRow title={tr("privacy.test")} detail={tr("privacy.testDetail")}>
            <button type="button" className="st-button" disabled={disabled || c.busy || !c.valid} onClick={() => void c.runTest()}>{tr("privacy.testProxy")}</button>
          </SettingRow>
          {c.test && <SettingNote>{c.test.ok ? tr("privacy.works") : tr("privacy.problem")}{c.test.message}</SettingNote>}
        </>
      )}
      {/* the key says what it does, so the row has no name of its own; only an unconfirmed route is said beside it */}
      {/* always there, as in 14.11 (Save network preferences): it also re-applies a route the system dropped */}
      <div className="st-row" data-key-only><div className="st-copy">{c.status?.applied === false && <p>{tr("privacy.applyDetail")}</p>}</div>
        <div className="st-control"><button type="button" className="st-button primary" disabled={disabled || c.busy || !c.ready || !c.valid} onClick={() => void c.apply()}>{tr("privacy.apply")}</button></div>
      </div>
      {((c.ready&&c.problem) || c.done) && <SettingNote>{c.problem || c.done}</SettingNote>}
      </SettingGroup></Inside></Hero>
      {c.providers.length > 0 && <SettingGroup title={tr("privacy.getAVpnApp")} id="vpn-apps" foldValue={c.providers.map((provider) => provider.name).slice(0, 3).join(', ')}>
        {/* one row per app: its name and what it is, then two flat keys, Get it (the app's site) and Help (its help page), as 14.11 had (back on the team's word, 23 Dec) */}
        {c.providers.map((provider) => { const help = vpn.status?.providers.find((item) => item.id === provider.id)?.help; return (
          <SettingRow key={provider.id} id={`vpn-app-${provider.id}`} title={provider.name} say={provider.note}>
            <button type="button" className="st-button" aria-label={`${tr('setup.vpn.get')}: ${provider.name}`} onClick={() => c.openProvider(provider.url)}>{tr('setup.vpn.get')}</button>
            {help && <button type="button" className="st-button" aria-label={`${tr('vpn.control.help')}: ${provider.name}`} onClick={() => void runtime.dispatch({ type: 'tab.new', url: help })}>{tr('vpn.control.help')}</button>}
          </SettingRow>
        ); })}
      </SettingGroup>}
    </>
  );
}

const CATEGORIES: { id: BrowsingDataCategory; title: string; detail: string }[] = [
  { id: 'history', title: tr("privacy.browsingHistory"), detail: tr("privacy.pagesYouVisitedAndThe") },
  { id: 'downloads', title: tr("privacy.downloadRecords"), detail: tr("privacy.theListOfDownloadsDownloaded") },
  { id: 'cookies', title: tr("privacy.cookies"), detail: tr("privacy.signsYouOutOfWebsites") },
  { id: 'storage', title: tr("privacy.siteStorage"), detail: tr("privacy.localStorageIndexeddbAndService") },
  { id: 'cache', title: tr("privacy.cachedFiles"), detail: tr("privacy.imagesAndFilesSavedTo") },
];
const RANGES: { value: BrowsingDataRange; label: string }[] = [
  { value: 'hour', label: tr("privacy.lastHour") }, { value: 'day', label: tr("privacy.last24Hours") }, { value: 'week', label: tr("privacy.last7Days") }, { value: 'month', label: tr("privacy.last4Weeks") }, { value: 'all', label: tr("privacy.allTime") },
];

export function ClearData({ disabled }: { disabled: boolean }) {
  const { value } = useAsync(async () => (await runtime.service({ type: 'data.status' })).dataClear as BrowsingDataStatus | undefined, []);
  const [picked, setPicked] = useState<Set<BrowsingDataCategory>>(new Set(['history']));
  const [range, setRange] = useState<BrowsingDataRange>('all');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const chosen = [...picked];
  const allTimeOnly = chosen.some((id) => value && !value.capabilities[id].includes('hour'));
  const effective: BrowsingDataRange = allTimeOnly ? 'all' : range;
  const flip = (id: BrowsingDataCategory, on: boolean) => { setConfirming(false); setResult(''); setPicked((old) => { const next = new Set(old); if (on) next.add(id); else next.delete(id); return next; }); };
  const clear = async () => {
    setBusy(true); setResult('');
    try {
      const done = (await runtime.service({ type: 'data.clear', categories: chosen, range: effective })).dataCleared;
      const names = { history: tr("privacy.cleared.history"), downloads: tr("privacy.cleared.downloads"), cookies: tr("privacy.cleared.cookies"), storage: tr("privacy.cleared.storage"), cache: tr("privacy.cleared.cache") };
      setResult(done ? tr(done.reloadRequired ? "privacy.clearedResultReload" : "privacy.clearedResult", { categories: done.results.map((item) => names[item.category]).join(tr("privacy.cleared.separator")) }) : tr("forgetsitepanel.nothingWasCleared"));
    } catch (reason) { setResult(message(reason)); } finally { setBusy(false); setConfirming(false); }
  };
  return (
    <SettingGroup title={tr("privacy.clearBrowsingData")} id="clear-browsing-data-group">
      {/* 22 Dec, as drawn: the box's heading and its line, the check boxes, then Time range with Clear data… beside it */}
      <Headline id="clear-browsing-data" title={tr("privacy.clearBrowsingData")} line={tr("privacy.clearNote")} />
      <Picks label={tr("privacy.whatToClear")} picks={CATEGORIES.map((category) => ({ id: `clear-${category.id}`, title: category.title, detail: category.detail, on: picked.has(category.id), disabled: disabled || !value, onChange: (on: boolean) => flip(category.id, on) }))} />
      <SettingRow id="clear-browsing-data-range" title={tr("privacy.timeRange")} detail={tr(allTimeOnly ? "privacy.timeRangeAllOnly" : "privacy.timeRangeShort")}>
        <Select label={tr("privacy.timeRange")} value={effective} disabled={disabled || !value || allTimeOnly} onChange={(next) => { setRange(next); setConfirming(false); }} options={RANGES} />
        {!confirming && <button type="button" className="st-button" disabled={disabled || busy || !chosen.length} onClick={() => setConfirming(true)}>{tr("privacy.clearData")}</button>}
      </SettingRow>
      <SettingCrossLink to="rewind-clear" section="Tabs" title={tr("rewind.deleteHistory")} />
      {/* the press asks once more, in place: what goes, and that it cannot be undone */}
      {confirming && <SettingRow title={tr("privacy.clearTheseNowThisCannot")}>
        <button type="button" className="st-button" disabled={busy} onClick={() => setConfirming(false)}>{tr("dialog.cancel")}</button>
        <button type="button" className="st-button primary" style={{ marginLeft: 8 }} disabled={disabled || busy || !chosen.length} onClick={() => void clear()}>{tr("privacy.clearData2")}</button>
      </SettingRow>}
      {result && <SettingNote>{result}</SettingNote>}
    </SettingGroup>
  );
}

/** Beta 14 (brief section C): the switch with the same two links as the notice, and when the last message was sent. The exact message and what each field means are on acira://usage. */
export function Usage({ disabled, dispatch }: { disabled: boolean; dispatch: SettingsPanelProps['dispatch'] }) {
  const t = useT();
  const m = useMetrics();
  const lastSentAt = m.status?.lastSentAt || 0;
  const lastSent = lastSentAt ? t('usage.settings.lastSent', { when: new Date(lastSentAt).toLocaleString(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' }) }) : t('usage.settings.neverSent');
  const openPage = () => dispatch({ type: 'tab.new', url: 'acira://usage' });
  return (
    <SettingGroup title={t('usage.title')} fold>
      <SettingRow id="usage-metrics" title={t('usage.switchLabel')} detail={m.enabled ? t('usage.settings.detail') : t('usage.offDetail')} info={t('help.usage')}>
        <Switch label={t('usage.switchLabel')} checked={m.enabled} disabled={disabled || !m.ready || m.busy} onChange={(next) => void m.set(next, 'settings')} />
      </SettingRow>
      {m.status && !m.status.configured && <SettingNote>{t('usage.notConfigured')}</SettingNote>}
      {m.offNotice && <UsageOffNotice onClose={m.dismissOffNotice}/>}
      {m.enabled && <SettingRow id="usage-ratings" title={t('usage.askRatings')} detail={t('usage.askRatingsDetail')}>
        <Switch label={t('usage.askRatings')} checked={m.askRatings} disabled={disabled || !m.ready || m.busy} onChange={(next) => void m.setAskRatings(next)} />
      </SettingRow>}
      <SettingRow id="usage-metrics-payload" title={t('usage.notice.see')} detail={m.status ? lastSent : undefined}>
        <button type="button" className="st-button" onClick={openPage}>{t('app.open')}</button>
      </SettingRow>
      {m.problem && <SettingNote>{m.problem}</SettingNote>}
    </SettingGroup>
  );
}

function PrivacyExtras({ state, dispatch }: SettingsPanelProps) {
  const profile = state.browserProfiles.find((item) => item.id === state.activeBrowserProfileId);
  const disabled = Boolean(profile?.private);
  return (
    <>
      <Overview />
      <Cookies disabled={disabled} />
      <Https disabled={disabled} />
      <SecuredSettings state={state} dispatch={dispatch} disabled={disabled} />
      <ListUpdates disabled={disabled} />
      <Usage disabled={disabled} dispatch={dispatch} />
      <ClearData disabled={disabled} />
    </>
  );
}

const panel: SettingsPanel = { section: 'Privacy', order: 20, placed: true, Component: PrivacyExtras };
export default panel;
