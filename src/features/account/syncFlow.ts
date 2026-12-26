import {t,currentLocale} from '../../i18n';
import type {MessageId} from '../../i18n';
import {SYNC_LIMIT,type SyncView} from '../../runtime/sync';

/* The logic of the Sync group, kept apart from the drawing so it can be run without a page: which kinds get a row, which one calm line the state gets, how full the storage is and how a time reads. */

/** The kinds the engine really syncs, in the order of the page, with the catalog ids of their words. A kind the engine marks "not available" (identity, favorites, customize, tabs, and any kind whose own switch is off) gets no row, and a
 *  kind this list does not know gets none either: the page never draws a row it has no plain words for. */
export const SYNC_SECTIONS:readonly {section:string;title:MessageId;detail:MessageId}[]=[
 {section:'bookmarks',title:'sync.section.bookmarks.title',detail:'sync.section.bookmarks.detail'},
 {section:'spaces',title:'sync.section.spaces.title',detail:'sync.section.spaces.detail'},
 {section:'favorites',title:'sync.section.favorites.title',detail:'sync.section.favorites.detail'},
 {section:'look',title:'sync.section.look.title',detail:'sync.section.look.detail'},
 {section:'customize',title:'sync.section.customize.title',detail:'sync.section.customize.detail'},
 {section:'settings',title:'sync.section.settings.title',detail:'sync.section.settings.detail'},
 {section:'extensions',title:'sync.section.extensions.title',detail:'sync.section.extensions.detail'},
 {section:'permissions',title:'sync.section.permissions.title',detail:'sync.section.permissions.detail'},
 {section:'history',title:'sync.section.history.title',detail:'sync.section.history.detail'},
 {section:'signins',title:'sync.section.signins.title',detail:'sync.section.signins.detail'},
 /* Round 4 (history, sign-back-in list, passwords): drawn only when the engine lists the kind as usable (its own switch constant; for passwords also protected storage and two-step sign-in): until then the view says `available: false` and no row appears. Off until the person turns it on; never in the first choice. */
 {section:'passwords',title:'sync.section.passwords.title',detail:'sync.section.passwords.detail'},
 {section:'tabs',title:'sync.section.tabs.title',detail:'sync.section.tabs.detail'},
];

/** The rows to draw: only kinds the view lists as real (not `available: false`, status not 'unavailable'). */
export const visibleSections=(view:SyncView)=>SYNC_SECTIONS.filter(({section})=>{
 const entry=view.sections[section];
 return Boolean(entry)&&entry.available!==false&&entry.status!=='unavailable';
});

export type StateLine='offline'|'failed'|'signed-out'|'waiting';
/** The one calm line above "Sync now" (null: none). A failure comes before changes that wait; storage has its own line under the bar. */
export function stateLine(view:SyncView):StateLine|null{
 if(view.lastError==='offline')return 'offline';
 if(view.lastError==='signed-out')return 'signed-out';
 if(view.lastError)return 'failed';
 if(view.waiting>0)return 'waiting';
 return null;
}

/** The titles of the kinds that wait for "Sync now", in the page's order (a kind the page has no words for is left out). */
export const waitingTitles=(view:SyncView):string[]=>SYNC_SECTIONS.filter(({section})=>view.waitingSections.includes(section)).map(({title})=>t(title));
export function listOf(names:readonly string[]):string{
 try{return new Intl.ListFormat(currentLocale(),{style:'long',type:'conjunction'}).format(names);}catch{return names.join(', ');}
}

/** What is synced, in one line for the folded "What to sync" group: the kinds that are on, in the page's order, the first three by name and the rest as a count
 *  ("On: Bookmarks, Workspaces, Favorites and 7 more."). `sections` are the rows the page draws (visibleSections); none on reads "Nothing is chosen yet." */
export function whatIsSynced(view:SyncView,sections:readonly {section:string;title:MessageId}[]):string{
 const on=sections.filter(({section})=>view.sections[section]?.on).map(({title})=>t(title));
 if(!on.length)return t('sync.what.none');
 const names=on.length>4?[...on.slice(0,3),t('sync.what.more',{count:on.length-3})]:on;
 return t('sync.what.on',{names:listOf(names)});
}

export type StorageLevel='normal'|'near'|'full';
/** `fraction` 0..1 for the bar; 'near' from 90 %, 'full' at the limit. */
export function storageState(storage:{used:number;limit:number}):{fraction:number;level:StorageLevel;used:number;limit:number}{
 const limit=storage.limit>0?storage.limit:SYNC_LIMIT,used=Math.max(0,storage.used);
 const ratio=used/limit;
 return {fraction:Math.min(1,ratio),level:ratio>=1?'full':ratio>=0.9?'near':'normal',used,limit};
}
const MB=1024*1024;
/** Megabytes with one decimal at most (4.2, 16): the number the line shows. */
export const megabytes=(bytes:number):number=>Math.round(bytes/MB*10)/10;

/** "2 minutes ago", "yesterday": the language's own words (Intl). Under a minute reads "now". */
export function agoText(at:number,now:number):string{
 const seconds=Math.max(0,Math.round((now-at)/1000));
 let format:Intl.RelativeTimeFormat;
 try{format=new Intl.RelativeTimeFormat(currentLocale(),{numeric:'auto'});}catch{format=new Intl.RelativeTimeFormat('en',{numeric:'auto'});}
 if(seconds<60)return format.format(0,'second');
 const minutes=Math.floor(seconds/60);
 if(minutes<60)return format.format(-minutes,'minute');
 const hours=Math.floor(minutes/60);
 if(hours<24)return format.format(-hours,'hour');
 return format.format(-Math.floor(hours/24),'day');
}
