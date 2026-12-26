const { tm } = require('./tm.cjs');
function createChromeEditMenu({Menu,clipboard,getWindow,getTab,navigate}){
 return async function popup(contents,params){
  if(contents.isDestroyed()||!params.isEditable&&!params.selectionText)return;
  const frame=params.frame||contents.mainFrame,tab=getTab(),url=contents.getURL();
  const valid=()=>!contents.isDestroyed()&&contents.getURL()===url&&getTab()?.id===tab?.id&&!frame.isDestroyed();
  const edit=params.editFlags||{},items=[];
  /* 14.10: the words of the page menu's own commands, in the interface language (they were English in every language) */
  for(const [label,method,flag]of [[tm('toast.undo'),'undo','canUndo'],[tm('pagemenu.redo'),'redo','canRedo'],[tm('pagemenu.cut'),'cut','canCut'],[tm('pagemenu.copy'),'copy','canCopy'],[tm('pagemenu.paste'),'paste','canPaste'],[tm('pagemenu.pastePlain'),'pasteAndMatchStyle','canPaste'],[tm('pagemenu.selectAll'),'selectAll','canSelectAll']]){
   if(!params.isEditable&&!['copy','selectAll'].includes(method))continue;
   items.push({label,enabled:!!edit[flag],click:()=>{if(valid())contents[method]();}});
  }
  const address=params.isEditable&&await contents.executeJavaScript("Boolean(document.activeElement?.matches('.address-bar input'))").catch(()=>false);
  if(address)items.push({type:'separator'},{label:tm("chromeEditMenu.pasteAndGo"),click:async()=>{if(!valid())return;let text='';try{text=String(await clipboard.readText()||'').trim();}catch{return;}if(!valid())return;if(text&&text.length<=4096)navigate(tab.id,text);}});
  if(valid())Menu.buildFromTemplate(items).popup({window:getWindow(),frame,sourceType:params.menuSourceType});
 };
}
/** Where "Paste and go" sends the tab. A payment or sign-in tab (personOnly) is left the way a typed address leaves it: the interface does it (src/runtime/personLeave.ts), because the page has to go first and
 * a plain navigation from here would keep the tab hidden as if the page had moved on by itself. Every other tab goes at once. */
function createPasteAndGo({getTab,dispatch,emit,focus}){
 return (tabId,text)=>{
  const persons=getTab(tabId)?.personOnly===true;
  if(!persons)dispatch({type:'tab.navigate',tabId,url:text});
  /* Paste and go commits the address like Enter does: the field lets go of its draft, shows the new address and gives up focus, and the page takes the keyboard. */
  emit({type:'ui',action:'address-commit',...(persons?{goTo:{tabId,text}}:{})});
  if(!persons&&getTab(tabId)?.contentKind==='web')focus(tabId);/* (the interface hands the keyboard over itself once the new page is there) */
 };
}
module.exports={createChromeEditMenu,createPasteAndGo};
