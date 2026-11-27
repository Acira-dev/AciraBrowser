import {t,currentLocale} from '../../i18n';
import type {ComputerRow} from '../../runtime/account';
import {agoText} from './syncFlow';

/* The words of "Your computers" and the Security group, kept apart from the drawing so they can be run without a page: what a row is called, how its line reads, how a date reads. Times come from main as ISO text. */

/** A calendar day in the language's own short form ("12 Nov"); a time that cannot be read is a dash. */
export function dateText(iso:string|null|undefined,locale:string):string{
 const at=iso?Date.parse(iso):NaN;
 if(!Number.isFinite(at))return '–';
 try{return new Intl.DateTimeFormat(locale,{day:'numeric',month:'short'}).format(at);}catch{return new Intl.DateTimeFormat('en',{day:'numeric',month:'short'}).format(at);}
}
/** The computer's own name; one that never named itself is "Another computer" (this one: "This computer"). */
export const computerTitle=(row:ComputerRow):string=>row.name??(row.current?t('account.computers.thisOne'):t('account.computers.another'));
export const systemName=(platform:ComputerRow['platform']):string=>platform==='mac'?t('account.system.mac'):platform==='windows'?t('account.system.windows'):platform==='linux'?t('account.system.linux'):t('account.system.other');
/** "Mac · signed in 12 Nov · last used 2 minutes ago". */
export function computerLine(row:ComputerRow,now:number,locale=currentLocale()):string{
 const seen=row.lastSeenAt?Date.parse(row.lastSeenAt):NaN;
 return t('account.computers.row',{system:systemName(row.platform),since:dateText(row.signedInAt,locale),seen:Number.isFinite(seen)?agoText(seen,now):'–'});
}
