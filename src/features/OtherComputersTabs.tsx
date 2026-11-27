import {useState} from 'react';
import {Monitor} from '../components/AppIcons';
import {SiteIdentityIcon} from '../components/SiteIdentityIcon';
import {t} from '../i18n';
import {useOtherComputers,useTabViewerSwitch,type OtherComputer,type OtherTab} from '../runtime/otherTabs';
import {agoText} from './account/syncFlow';
import './other-tabs.css';

/* Tabs on your other computers (round 4, S2): a read-only list, one block per computer with the time it last uploaded. Two looks, one list:
   - `OtherComputersCards`  in History, one card per computer above the days (pictures 11b / Q1-final);
   - `OtherComputersGroups` in the tab viewer (Alt+T), a group per computer under the person's own tabs (picture 11a), filtered by the viewer's search.
   Clicking a row calls `onOpen(url)`, which opens it as a NEW tab here; nothing from another computer is ever opened, closed or changed by itself. At most 8 rows per computer at first, then "Show all". The rows are untrusted text
   from another computer: they are drawn as text only (never as markup) and only web addresses reach this file (runtime/otherTabs.ts). */

const FIRST=8;
const hostOf=(url:string)=>{try{return new URL(url).host.replace(/^www\./,'');}catch{return url;}};
const addressOf=(url:string)=>{try{const parsed=new URL(url);return (parsed.host.replace(/^www\./,'')+parsed.pathname.replace(/\/$/,'')+parsed.search).slice(0,240);}catch{return url;}};
const matches=(tab:OtherTab,needle:string)=>!needle||`${tab.title} ${tab.url} ${tab.workspace}`.toLowerCase().includes(needle);

/** The first rows of a computer, or all of them once the person asked. */
function useShown(total:number){
 const [all,setAll]=useState(false);
 return {count:all?total:Math.min(total,FIRST),more:!all&&total>FIRST,showAll:()=>setAll(true)};
}

export function OtherComputersCards({computers,onOpen,now}:{computers:readonly OtherComputer[];onOpen:(url:string)=>void;now?:number}){
 if(!computers.length)return null;
 return <div className="other-tabs-cards" role="region" aria-label={t('othertabs.title')}>
  {computers.map(computer=><OtherCard key={computer.part} computer={computer} onOpen={onOpen} now={now??Date.now()}/>)}
 </div>;
}
function OtherCard({computer,onOpen,now}:{computer:OtherComputer;onOpen:(url:string)=>void;now:number}){
 const shown=useShown(computer.tabs.length);
 return <CardView computer={computer} count={shown.count} more={shown.more} onShowAll={shown.showAll} onOpen={onOpen} now={now}/>;
}
/** One computer's card, drawn from what it is given (no state of its own: the tests call it). */
export function CardView({computer,count,more,onShowAll,onOpen,now}:{computer:OtherComputer;count:number;more:boolean;onShowAll:()=>void;onOpen:(url:string)=>void;now:number}){
 return <section className="other-tabs-card" aria-label={computer.name||t('othertabs.computer')}>
  <header className="other-tabs-head"><Monitor size={16} className="other-tabs-icon"/><strong className="other-tabs-name">{computer.name||t('othertabs.computer')}</strong>
   <span className="other-tabs-when">{computer.updatedAt?t('othertabs.meta',{when:agoText(computer.updatedAt,now)}):t('othertabs.metaNone')}</span></header>
  {computer.tabs.slice(0,count).map((tab,at)=><button type="button" className="other-tabs-row" key={at} title={`${tab.title} · ${tab.url}`} aria-label={t('othertabs.openAria',{title:tab.title})} onClick={()=>onOpen(tab.url)}>
   <SiteIdentityIcon url={tab.url} size={16} className="lib-site"/>
   <span className="other-tabs-text"><span className="other-tabs-title">{tab.title}</span><span className="other-tabs-host">{hostOf(tab.url)}</span></span>
  </button>)}
  {more&&<button type="button" className="other-tabs-more" onClick={onShowAll}>{t('othertabs.showAll',{count:computer.tabs.length})}</button>}
 </section>;
}

export function OtherComputersGroups({computers,query='',onOpen,now}:{computers:readonly OtherComputer[];query?:string;onOpen:(url:string)=>void;now?:number}){
 const needle=query.trim().toLowerCase();
 const shownComputers=computers.map(computer=>({computer,tabs:computer.tabs.filter(tab=>matches(tab,needle))})).filter(entry=>entry.tabs.length);
 if(!shownComputers.length)return null;
 return <div className="other-tabs-groups" role="region" aria-label={t('othertabs.title')}>
  {shownComputers.map(({computer,tabs})=><OtherGroup key={computer.part} computer={computer} tabs={tabs} searching={Boolean(needle)} onOpen={onOpen} now={now??Date.now()}/>)}
 </div>;
}
function OtherGroup({computer,tabs,searching,onOpen,now}:{computer:OtherComputer;tabs:OtherTab[];searching:boolean;onOpen:(url:string)=>void;now:number}){
 const shown=useShown(tabs.length);
 return <GroupView computer={computer} tabs={tabs} count={searching?tabs.length:shown.count} more={!searching&&shown.more} onShowAll={shown.showAll} onOpen={onOpen} now={now}/>;
}
/** One computer's group in the tab viewer, drawn from what it is given (no state of its own: the tests call it). */
export function GroupView({computer,tabs,count,more,onShowAll,onOpen,now}:{computer:OtherComputer;tabs:OtherTab[];count:number;more:boolean;onShowAll:()=>void;onOpen:(url:string)=>void;now:number}){
 return <div className="other-tabs-group" role="group" aria-label={computer.name||t('othertabs.computer')}>
  <div className="other-tabs-ghead"><Monitor size={14} className="other-tabs-icon"/><span className="other-tabs-gname">{computer.name||t('othertabs.computer')}</span>{computer.updatedAt>0&&<span className="other-tabs-when">{t('othertabs.updated',{when:agoText(computer.updatedAt,now)})}</span>}</div>
  {tabs.slice(0,count).map((tab,at)=><div className="tab-result-row other-tabs-vrow" key={at}>
   <button type="button" className="tab-result" title={tab.url} aria-label={t('othertabs.openAria',{title:tab.title})} onClick={()=>onOpen(tab.url)}>
    <span className="tab-result-tile"><SiteIdentityIcon url={tab.url} size={16}/></span>
    <span className="tab-result-label"><strong>{tab.title}</strong><small>{addressOf(tab.url)}</small></span>
    <span className="other-tabs-hint" aria-hidden="true">{t('othertabs.open')}</span>
   </button>
  </div>)}
  {more&&<button type="button" className="other-tabs-more" onClick={onShowAll}>{t('othertabs.showAll',{count:tabs.length})}</button>}
 </div>;
}

/** The tab viewer's part (Alt+T): under the person's own tabs, only while the person's switch is on (on by default; Settings > Account) and another computer has tabs to show. Asks nothing while the switch is off. */
export function TabViewerOtherComputers({profileId,query,onOpen}:{profileId:string;query:string;onOpen:(url:string)=>void}){
 const on=useTabViewerSwitch(profileId),computers=useOtherComputers(profileId,on);
 return on?<OtherComputersGroups computers={computers} query={query} onOpen={onOpen}/>:null;
}
