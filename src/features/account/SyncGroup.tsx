import type {CSSProperties} from 'react';
import {t} from '../../i18n';
import type {SyncBody,SyncView} from '../../runtime/sync';
import {SettingGroup,SettingNote,SettingRow,Switch} from '../settings/controls';
import {isFirstChoicePending} from './firstSyncFlow';
import {agoText,listOf,megabytes,stateLine,storageState,visibleSections,waitingTitles} from './syncFlow';
import './sync-rows.css';

/** The Sync group of Settings > Account, drawn from the engine's view (no hooks: the tests render it for every view). The caller draws it only when the view is `available`.
 *  Rows: the main switch; while it is on, one calm state line (offline, failed, signed out, or changes that wait), "Sync now" with when it last ran, one row with a switch for each kind the engine really syncs, and the storage
 *  line with its bar (always there; amber from 90 %, red and one plain line when full). While the switch is off only the switch is drawn: nothing else can be asked of the engine. While the first choice is pending (the switch is
 *  on but the person has not chosen what to sync: the sheet of FirstSyncSheet.tsx is open) the switch and one calm line, "Waiting for your choice", are drawn and nothing else. `now` is the clock (the tests hand one). */
export function SyncGroup({view,busy,send,now,tabViewer}:{view:SyncView;busy:boolean;send:(body:SyncBody)=>void;now:number;/** Round 4 (S2): the tab viewer's own switch for the tabs on the person's other computers (runtime/otherTabs.ts); drawn under the "Tabs on this computer" row, only while that kind is real. */tabViewer?:{on:boolean;set:(on:boolean)=>void}}){
 const off=busy;
 const pending=isFirstChoicePending(view);
 const line=view.on&&!pending?stateLine(view):null;
 const storage=storageState(view.storage);
 const everySection=visibleSections(view),sections=everySection.filter(({section})=>section!=='tabs'),tabsRow=everySection.find(({section})=>section==='tabs');
 const waiting=waitingTitles(view);
 const shown=`${t('sync.storage.of',{used:megabytes(storage.used),limit:megabytes(storage.limit)})}`;
 return <>
  <SettingGroup title={t('sync.group')} id="sync">
   <SettingRow id="sync-on" title={t('sync.on.title')} detail={t('sync.on.detail')}>
    <Switch checked={view.on} label={t('sync.on.title')} disabled={off} onChange={next=>send({type:'sync.set-on',on:next})} />
   </SettingRow>
   {pending&&<SettingRow id="sync-first" title={t('sync.first.pending.title')} detail={t('sync.first.pending.detail')} />}
   {view.on&&!pending&&<>
    {line&&<SettingRow id="sync-state" title={t(line==='offline'?'sync.state.offline.title':line==='failed'?'sync.state.failed.title':line==='signed-out'?'sync.state.signedOut.title':'sync.state.waiting.title')}
     detail={line==='offline'?t('sync.state.offline.detail'):line==='failed'?t('sync.state.failed.detail'):line==='signed-out'?t('sync.state.signedOut.detail'):t('sync.state.waiting.detail',{names:waiting.length?listOf(waiting):t('sync.state.waiting.some')})} />}
    <SettingRow id="sync-now" title={t('sync.now.title')} detail={view.running?t('sync.now.running'):view.lastSyncAt?t('sync.now.last',{when:agoText(view.lastSyncAt,now)}):t('sync.now.never')}>
     <button type="button" className="st-button" disabled={off||view.running} onClick={()=>send({type:'sync.now'})}>{t('sync.now.button')}</button>
    </SettingRow>
    {sections.map(({section,title,detail})=>{
     const entry=view.sections[section];
     return <SettingRow key={section} id={`sync-section-${section}`} title={t(title)} detail={entry.count?`${t(detail)} ${t('sync.section.count',{count:entry.count})}`:t(detail)}>
      <Switch checked={entry.on} label={t(title)} disabled={off} onChange={next=>send({type:'sync.set-section',section,on:next})} />
     </SettingRow>;
    })}
    <SettingRow id="sync-storage" title={t('sync.storage.title')} detail={t('sync.storage.detail')}>
     <span className="st-muted">{shown}</span>
     <span className="st-meter" role="progressbar" aria-label={t('sync.storage.title')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(storage.fraction*100)} aria-valuetext={shown} data-level={storage.level}>
      <b className="st-meter-fill" style={{'--k':storage.fraction} as CSSProperties} />
     </span>
    </SettingRow>
    {storage.level==='full'&&<SettingRow id="sync-storage-full" title={t('sync.storage.full')} />}
   </>}
  </SettingGroup>
  {view.on&&!pending&&tabsRow&&<SettingGroup title={t('sync.tabs.group')} id="sync-tabs">
   <SettingRow id={`sync-section-${tabsRow.section}`} title={t(tabsRow.title)} detail={t(tabsRow.detail)}>
    <Switch checked={view.sections.tabs.on} label={t(tabsRow.title)} disabled={off} onChange={next=>send({type:'sync.set-section',section:'tabs',on:next})} />
   </SettingRow>
   {tabViewer&&<SettingRow id="sync-tabs-viewer" title={t('sync.tabsViewer.title')} detail={t('sync.tabsViewer.detail')}>
    <Switch checked={tabViewer.on} label={t('sync.tabsViewer.title')} onChange={tabViewer.set} />
   </SettingRow>}
  </SettingGroup>}
  {view.on&&!pending&&<SettingNote>{t(sections.some(({section})=>section==='passwords')?'sync.never.noPasswords':'sync.never')}</SettingNote>}
 </>;
}
