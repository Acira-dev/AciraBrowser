'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Preload of the agent panel (sandboxed, contextIsolation, no Node). It exposes ONE object, window.aciraAgent = {invoke, on}, and
// nothing else: no ipcRenderer, no event objects, no channel that is not on the allow-lists below. Main re-checks the sender on every call
// (bridge.cjs), so this list narrows the surface but is not the security boundary.
// A sandboxed preload cannot require local files, so the lists are literals; tests/agent-shell/preload.test.cjs keeps them equal to
// IPC_INVOKE / IPC_PUSH in packages/agent-core/src/contracts.ts.
const {contextBridge,ipcRenderer}=require('electron');

const PREFIX='acira-agent:';
const INVOKE=[
 'send','stop','stopAll','approval.answer','card.apply','card.edit',
 'card.discuss','card.discard','plan.get','plan.apply','rules.list','rules.upsert',
 'rules.delete','rules.revisions','rules.revert','rules.backtest','rules.draftFromWords','rules.explain',
 'rules.sensitive','learned.list','learned.forget','learned.forgetAll','learned.setEnabled','siteContent.list',
 'siteContent.revoke','providers.list','providers.save','providers.test','providers.remove','providers.detectLocal',
 'providers.models','providers.prepare','providers.presets','providers.catalog','chats.list','chats.get',
 'chats.delete','chats.rename','chats.fork','chats.setCare','chats.failureSeen','chats.search',
 'chats.deleteAll','replay.get','replay.unlock','replay.lock','replay.protectedStatus','replay.protectedFrame',
 'audit.export','activity.list','activity.get','activity.export','audit.sessions','audit.steps',
 'enterprise.status','enterprise.set','enterprise.pause','enterprise.resume','recordings.list','recordings.usage',
 'recordings.delete','recordings.deleteAll','grants.list','grants.answer','grants.revoke','quarantine.details',
 'quarantine.makeRule','takeover.handback','takeover.hold','takeover.start','tabs.list','tabs.activate',
 'quarantine.allowOnce','mcp.status','mcp.toggle','mcp.pair','mcp.revoke','mcp.connect',
 'mcp.leaseAnswer','connectors.list','connectors.add','connectors.remove','connectors.toggle','connectors.directory',
 'connectors.directory.entry','connectors.directory.add','connectors.directory.settings','schedules.list','schedules.upsert','schedules.delete',
 'schedules.answer','skills.list','skills.save','skills.delete','skills.run','memory.list',
 'memory.answer','memory.delete','memory.update','vault.meta','vault.totp','vault.bitwarden',
 'vault.bridges','vault.item','import.sources','import.run','import.csv','import.hub',
 'phone.status','phone.pair','phone.revoke','settings.get','settings.set','safety.report',
 'elements.pick','account.state','account.signIn','account.cancelSignIn','account.signOut','account.refresh',
 'account.upgrade','account.portal','subscriptions.list','subscriptions.signIn','subscriptions.paste','subscriptions.cancel',
 'subscriptions.signOut','subscriptions.details','integrations.list','integrations.platform','integrations.account','integrations.channel',
 'integrations.registry','integrations.share','acp.status','acp.select','acp.setup','providers.detectAll',
 'providers.useEnvKey','usage.get','guard.link','shell.info','shell.expand','shell.close',
 'open-link','panel.ready','panel.expand','panel.close','quickask.get','quickask.set',
 'files.saveAs','files.open','files.reveal','files.folder','files.chooseFolder','shell.notify',
 'diagnostics.preview','diagnostics.export','account.info','account.verifyCode','account.focusSignInTab','account.focusCheckout',
 'account.cancelCheckout','account.buyer','account.restore','account.insiderLink','account.acceptTerms','account.delete',
 'account.export','feedback.send','feedback.settings','about.info','about.openLegal'];
const PUSH=['chunk','event','shell'];
const invokeSet=new Set(INVOKE.map(name=>PREFIX+name)),pushSet=new Set(PUSH.map(name=>PREFIX+name));
const full=channel=>typeof channel==='string'?(channel.startsWith(PREFIX)?channel:PREFIX+channel):'';

contextBridge.exposeInMainWorld('aciraAgent',Object.freeze({
 /** invoke('send', {...}) or invoke('acira-agent:send', {...}). Rejects for a channel that is not allowed. */
 invoke(channel,payload){
  const name=full(channel);
  if(!invokeSet.has(name))return Promise.reject(new Error('Channel not allowed'));
  return ipcRenderer.invoke(name,payload);
 },
 /** on('chunk'|'event'|'shell', cb) -> unsubscribe. The callback gets the payload only, never the IPC event. */
 on(channel,callback){
  const name=full(channel);
  if(!pushSet.has(name)||typeof callback!=='function')throw new Error('Channel not allowed');
  const listener=(_event,data)=>{try{callback(data);}catch(error){console.error('aciraAgent listener failed',error&&error.message);}};
  ipcRenderer.on(name,listener);
  return()=>{ipcRenderer.removeListener(name,listener);};
 },
 version:1,
}));
