import type {CSSProperties} from 'react';
import {t} from '../../i18n';
import type {SyncBody,SyncView} from '../../runtime/sync';
import {SettingGroup,SettingNote,SettingRow,Switch} from '../settings/controls';
import {Behind,Front,Picks} from '../settings/look/Look';
import {isFirstChoicePending} from './firstSyncFlow';
import {agoText,listOf,megabytes,stateLine,storageState,visibleSections,waitingTitles,whatIsSynced} from './syncFlow';

/** Sync in Settings > Account, drawn from the engine's view (no hooks: the tests render it for every view). The caller draws it only when the view is `available`.
 *  The rows a person meets: the main switch with when it last ran, one calm line when something is in the way (offline, failed, signed out, or changes that wait) with "Sync now", and the storage with its bar (amber from 90 %, red and one plain
 *  line when full). The kinds are behind one row that names what is on: each has its check box; search opens it. While the switch is off only the switch is drawn: nothing else can be asked of the engine. While the first choice is pending (the
 *  switch is on but the person has not chosen what to sync: FirstSyncSheet.tsx is open) the switch and one calm line are drawn and nothing else. `now` is the clock (the tests hand one). */
export function SyncGroup({view,busy,send,now,tabViewer}:{view:SyncView;busy:boolean;send:(body:SyncBody)=>void;now:number;/** Round 4 (S2): the tab viewer's own switch for the tabs on the person's other computers (runtime/otherTabs.ts); drawn with the kinds, only while tabs are one of them. */tabViewer?:{on:boolean;set:(on:boolean)=>void}}){
 const off=busy;
 const pending=isFirstChoicePending(view);
 const line=view.on&&!pending?stateLine(view):null;
 const storage=storageState(view.storage);
 const sections=visibleSections(view),tabs=sections.some(({section})=>section==='tabs');
 const waiting=waitingTitles(view);
 const shown=`${t('sync.storage.of',{used:megabytes(storage.used),limit:megabytes(storage.limit)})}`;
 const live=view.on&&!pending;
 {/* 22 Dec, as drawn: Sync between computers (when it last ran under it), What to sync, Storage: one card; Sync now is inside What to sync (in front while there is nothing to choose) */}
 const whatHere=live&&sections.length>0;
 return <>
  <Front><SettingGroup title={t('sync.group')} id="sync">
   <SettingRow id="sync-on" title={t('sync.on.title')} detail={live?t('sync.on.detailOn'):t('sync.on.detail')} say={pending?t('sync.first.pending.detail'):live?view.running?t('sync.now.running'):view.lastSyncAt?t('sync.now.last',{when:agoText(view.lastSyncAt,now)}):t('sync.now.never'):undefined}>
    <Switch checked={view.on} label={t('sync.on.title')} disabled={off} onChange={next=>send({type:'sync.set-on',on:next})} />
   </SettingRow>
   {live&&line&&<SettingRow id="sync-state" title={t(line==='offline'?'sync.state.offline.title':line==='failed'?'sync.state.failed.title':line==='signed-out'?'sync.state.signedOut.title':'sync.state.waiting.title')}
     say={line==='offline'?t('sync.state.offline.detail'):line==='failed'?t('sync.state.failed.detail'):line==='signed-out'?t('sync.state.signedOut.detail'):t('sync.state.waiting.detail',{names:waiting.length?listOf(waiting):t('sync.state.waiting.some')})} />}
   {live&&!whatHere&&<>
    <SettingRow id="sync-now" title={view.running?t('sync.now.running'):view.lastSyncAt?t('sync.now.last',{when:agoText(view.lastSyncAt,now)}):t('sync.now.never')}>
     <button type="button" className="st-button" disabled={off||view.running} onClick={()=>send({type:'sync.now'})}>{t('sync.now.button')}</button>
    </SettingRow>
   </>}
  </SettingGroup></Front>
  {live&&sections.length>0&&<Behind><SettingGroup title={t('sync.what.group')} id="sync-what" fold foldValue={whatIsSynced(view,sections)}>
   <SettingRow id="sync-now" title={view.running?t('sync.now.running'):view.lastSyncAt?t('sync.now.last',{when:agoText(view.lastSyncAt,now)}):t('sync.now.never')}>
     <button type="button" className="st-button" disabled={off||view.running} onClick={()=>send({type:'sync.now'})}>{t('sync.now.button')}</button>
    </SettingRow>
   <Picks label={t('sync.what.group')} picks={sections.map(({section,title,detail})=>{
    const entry=view.sections[section];
    return {id:`sync-section-${section}`,title:t(title),note:entry.count?t('sync.first.count',{count:entry.count}):undefined,detail:t(detail),on:entry.on,disabled:off,onChange:(next:boolean)=>send({type:'sync.set-section',section,on:next})};
   })} />
   {tabs&&tabViewer&&<SettingRow id="sync-tabs-viewer" title={t('sync.tabsViewer.title')} detail={t('sync.tabsViewer.detail')}>
    <Switch checked={tabViewer.on} label={t('sync.tabsViewer.title')} onChange={tabViewer.set} />
   </SettingRow>}
   <SettingNote>{t(sections.some(({section})=>section==='passwords')?'sync.never.noPasswords':'sync.never')}</SettingNote>
  </SettingGroup></Behind>}
  {live&&<Front><SettingGroup title={t('sync.storage.title')} id="sync-storage-group">
    <SettingRow id="sync-storage" title={t('sync.storage.title')} detail={t('sync.storage.detail')} say={storage.level==='full'?t('sync.storage.full'):undefined}>
     <span className="sx-meter" role="progressbar" aria-label={t('sync.storage.title')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(storage.fraction*100)} aria-valuetext={shown} data-level={storage.level}>
      <b className="sx-meter__bar" style={{'--k':storage.fraction} as CSSProperties} />
     </span>
     <span className="st-muted">{shown}</span>
    </SettingRow>
  </SettingGroup></Front>}
 </>;
}
