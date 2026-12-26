import {useState,type KeyboardEvent,type ReactNode,type Ref} from 'react';
import {t} from '../../i18n';
import {Eye} from '../../components/AppIcons';

/* The fields of the account's questions (sign-in, the account's sheets, a profile): one soft field with its name in it. They hold nothing: a password lives only in its own field, uncontrolled, and is read once by the question that shows it. */

/** Tab stays inside the question. */
export function trapTab(event:KeyboardEvent<HTMLElement>,panel:HTMLElement|null):void{
 if(event.key!=='Tab')return;
 const controls=[...(panel?.querySelectorAll<HTMLElement>('input:not(:disabled):not([hidden]):not([type=radio]:not(:checked)),button:not(:disabled):not([tabindex="-1"])')??[])].filter(node=>!node.closest('.sx-q__gone')),first=controls[0],last=controls.at(-1);
 if(!first){event.preventDefault();panel?.focus();}
 else if(event.shiftKey&&(document.activeElement===first||document.activeElement===panel)){event.preventDefault();last?.focus();}
 else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
}

export interface FieldProps{id:string;name:string;field:Ref<HTMLInputElement>;type?:'text'|'email'|'password';disabled?:boolean;start?:string;hint?:string;bad?:boolean;maxLength?:number;digits?:boolean;/** Right-to-left pages keep words and codes left to right. */ltr?:boolean;onFocus?:()=>void;onInput?:()=>void;children?:ReactNode}
/** `type=password`: an eye shows what was typed while it is pressed on; the value itself never leaves the field. */
export function Field({id,name,field,type='text',disabled,start,hint,bad,maxLength=1024,digits,ltr,onFocus,onInput,children}:FieldProps){
 const [shown,setShown]=useState(false);
 return <div data-row="">
  <div className="sx-field" data-bad={bad||undefined}>
   <label className="sx-field__name" htmlFor={id}>{name}</label>
   <input id={id} className="sx-field__input" type={type==='password'&&shown?'text':type} ref={field} disabled={disabled} maxLength={maxLength} autoComplete="off" autoCapitalize="none" spellCheck={false} defaultValue={type==='email'?start:undefined} aria-invalid={bad||undefined} aria-describedby={hint?id+'-hint':undefined} dir={ltr?'ltr':undefined} onFocus={onFocus} onInput={onInput} {...(digits?{inputMode:'numeric' as const,pattern:'[0-9]*'}:{})}/>
   {type==='password'&&<button type="button" className="sx-field__eye" aria-label={t('transfer.file.showPassword')} title={t('transfer.file.showPassword')} aria-pressed={shown} disabled={disabled} onClick={()=>setShown(on=>!on)}><Eye size={17}/></button>}
   {children}
  </div>
  {hint&&<p className="sx-small" id={id+'-hint'}>{hint}</p>}
 </div>;
}
