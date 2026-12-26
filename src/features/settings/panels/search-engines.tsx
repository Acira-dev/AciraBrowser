import { useState, type FormEvent } from 'react';
import { runtime } from '../../../runtime/client';
import { type SearchProvider, type SearchProviders } from '../../../runtime/searchProviders';
import type { BrowserAction, BrowserSnapshot } from '../../../runtime/types';
import {currentSearchProviders,sharedProviderList,sharedProvidersConfigured} from '../../../ui/searchSettings';
import { takenName } from '../../../ui/nameTaken';
import {ProfileScope,scopedSetting} from '../ProfileScope';
import { SettingGroup, SettingRow, Select } from '../controls';
import { readable } from '../nativeClient';
import type { SettingsPanel } from '../panels';
import '../native-core.css';

import { t } from '../../../i18n';
const slug = (name: string, taken: readonly string[]) => {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'engine';
  let id = /^[a-z]/.test(base) ? base : `e-${base}`, n = 2;
  while (taken.includes(id)) id = `${base}-${n++}`;
  return id;
};

/** The suggestion address the site of this search address advertises (OpenSearch), if its own search address is on the same host; '' for anything else, silently. */
async function siteSuggestAddress(tabId: string, template: string): Promise<string> {
  try {
    const search = new URL(template.replace('%s', 'x'));
    if (search.protocol !== 'https:') return '';
    const found = (await runtime.service({ type: 'search.opensearch', tabId, url: search.origin + '/' })).opensearch;
    return found?.suggest && new URL(found.template.replace('%s', 'x')).hostname === search.hostname ? found.suggest : '';
  } catch { return ''; }
}

function SearchEngines({ state,dispatch }: { state: BrowserSnapshot; dispatch:(action:BrowserAction)=>void }) {
  const providers = currentSearchProviders(state);
  const [error, setError] = useState(''), [showAll, setShowAll] = useState(false);
  const [form, setForm] = useState({ name: '', keyword: '', template: '', suggest: '' });
  const save = async (next: SearchProviders | null) => {
    setError('');
    try { await runtime.dispatch({ type: 'settings.update', patch: { searchProviders: next } }); return true; } catch (failure) { setError(readable(failure)); return false; }
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    // Two engines with one name read the same in the default-engine menu and the list: the second is refused.
    const taken = takenName(form.name, providers.engines.map((item) => item.name));
    if (taken) { setError(t("searchEngines.nameTaken", { name: taken })); return; }
    let suggest = form.suggest.trim();
    // Beta 14 W: with suggestions on, a site that advertises its own suggestion address (OpenSearch) hands it over when the person adds it as an engine. Only then, only that site.
    if (!suggest && state.settings.engineSuggestions) suggest = await siteSuggestAddress(state.activeTabId, form.template.trim());
    const engine: SearchProvider = { id: slug(form.name, providers.engines.map((item) => item.id)), name: form.name.trim(), keyword: form.keyword.trim().replace(/^!/, '').toLowerCase(), template: form.template.trim(), ...(suggest ? { suggest } : {}) };
    if (await save(sharedProviderList(state,[...providers.engines, engine]))) setForm({ name: '', keyword: '', template: '', suggest: '' });
  };
  // H45 (review): removing the engine everything typed goes to asks once, naming the one that takes its place; every removal then says so, with Undo (the list as it was)
  const [asking, setAsking] = useState<string | null>(null);
  const remove = async (id: string) => {
    const gone = providers.engines.find((item) => item.id === id); if (!gone) return;
    const index = providers.engines.findIndex((item) => item.id === id), engines = providers.engines.filter((item) => item.id !== id);
    // Undo puts back only this engine (at its place, and as the default if it was) on top of the list as it is then: an engine added meanwhile stays (security review LOW)
    const restore = { engine: gone, index, wasDefault: id === sharedProviderList(state, providers.engines).defaultId };
    setAsking(null);
    if (await save(sharedProviderList(state,engines))) dispatch({ type: 'toast', text: t('searchEngines.removed', { name: gone.name }), action: { label: t('toast.undo'), labelId: 'toast.undo', command: { type: 'settings.update', patch: { searchProvidersRestore: restore } } } });
  };
  const nextAfter = (id: string) => providers.engines.filter((item) => item.id !== id)[0]?.name ?? '';
  const stock = !sharedProvidersConfigured(state);
  const custom = !stock || !['google','duckduckgo','bing'].includes(providers.defaultId);
  return (
    <>
      <SettingGroup title={t("searchEngines.more")} id="search-engines-group" fold foldValue={String(providers.engines.length)} about={`${t("searchEngines.typeAShortcutBeforeYour")} ${t("searchEngines.dPrivateBrowsers")}${t("searchEngines.toUseThatEngineOnce")}`}>
        {custom && (
          <SettingRow id="search-default-engine" title={t("nativeCore.defaultSearchEngine")} detail={t("nativeCore.usedForAnythingTypedIn")}>
            <Select value={providers.defaultId} label={t("nativeCore.defaultSearchEngine")} options={providers.engines.map((item) => ({ value: item.id, label: item.name }))} onChange={(defaultId) => scopedSetting(state,dispatch,'searchProviderId',defaultId,()=>void save({...providers,defaultId}))} />
          </SettingRow>
        )}
        {custom && <ProfileScope state={state} dispatch={dispatch} setting="searchProviderId" id="search-scope" />}
        <div data-setting="search-engine-list">
          <div className="nc-table-head nc-engine" aria-hidden="true"><span>{t("acirasidebar.name")}</span><span>{t("searchEngines.shortcut")}</span><span>{t("acirasidebar.address")}</span><span /></div>
          {(showAll ? providers.engines : providers.engines.filter((engine) => engine.id === providers.defaultId)).map((engine) => (
            <div className="nc-engine" key={engine.id}>
              <span>{engine.name}{engine.id === providers.defaultId ? t("searchEngines.default") : ''}</span>
              <span className="nc-mono">{engine.keyword ? `!${engine.keyword}` : '—'}</span>
              <span className="nc-mono" title={engine.template}>{engine.template.replace(/^https:\/\//, '')}{engine.suggest && <small className="nc-engine-suggest" title={engine.suggest}>{engine.suggest.replace(/^https:\/\//, '')}</small>}</span>
              <button type="button" className="nc-link" disabled={providers.engines.length < 2 || asking === engine.id} aria-label={t("extensionmanager.removeNamed", { name: engine.name })} onClick={() => engine.id === providers.defaultId ? setAsking(engine.id) : void remove(engine.id)}>{t("acirasidebar.remove")}</button>
              {asking === engine.id && <div className="nc-engine-ask" role="alertdialog" aria-labelledby={`engine-ask-${engine.id}`}>
                <span className="nc-engine-ask__text" id={`engine-ask-${engine.id}`}>{t('searchEngines.removeDefaultQuestion', { name: engine.name, next: nextAfter(engine.id) })}</span>
                <button type="button" className="st-button" autoFocus onClick={() => setAsking(null)}>{t('ext.dlgCancel')}</button>
                <button type="button" className="st-button primary" onClick={() => void remove(engine.id)}>{t('acirasidebar.remove')}</button>
              </div>}
            </div>
          ))}
        </div>
        {providers.engines.length > 1 && <div className="nc-actions" style={{ marginTop: 8 }}><button type="button" className="st-button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? t("searchEngines.showOnlyTheOneIn") : t('searchEngines.moreEngines', { count: providers.engines.length - 1 })}</button></div>}
        <form className="nc-form" data-setting="search-engine-add" onSubmit={add}>
          <input className="st-input ab-input" aria-label={t("searchEngines.engineName")} placeholder={t("acirasidebar.name")} maxLength={80} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          <input className="st-input ab-input" aria-label={t("searchEngines.shortcutKeyword")} placeholder={t("searchEngines.keyword")} maxLength={25} value={form.keyword} onChange={(event) => setForm({ ...form, keyword: event.target.value })} />
          <input className="st-input ab-input" aria-label={t("searchEngines.searchAddressWithS")} placeholder="https://example.com/search?q=%s" value={form.template} onChange={(event) => setForm({ ...form, template: event.target.value })} />
          <button type="submit" className="st-button primary" disabled={!form.name.trim() || !form.template.trim()}>{t("searchEngines.add")}</button>
          <input className="st-input nc-form-suggest" dir="ltr" aria-label={t("searchsuggest.engineAddress")} placeholder={t("searchsuggest.engineAddress")} value={form.suggest} onChange={(event) => setForm({ ...form, suggest: event.target.value })} />
        </form>
        {error && <p className="nc-message" data-bad role="alert">{error}</p>}
        <div className="nc-actions" style={{ marginTop: 12 }}>
          <button type="button" className="st-button" disabled={stock} onClick={() => void save(null)}>{t("searchEngines.restoreDefaultEngines")}</button>
        </div>
      </SettingGroup>
    </>
  );
}

const panel: SettingsPanel = { section: 'Search', order: 40, Component: SearchEngines as SettingsPanel['Component'] };
export default panel;
