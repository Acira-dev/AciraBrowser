'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The IPC channel names of the agent panel. CORE mirrors IPC_INVOKE in packages/agent-core/src/contracts.ts (a test keeps them equal);
// SHELL channels are answered by the shell itself (docking, page context, link opening), never by the agent core.
const PREFIX='acira-agent:';
const CORE=[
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
 'providers.useEnvKey','usage.get','guard.link'];
// Names the panel uses that are not in IPC_INVOKE yet (REQUEST to the lead to add them to contracts.ts). Routed to the core like CORE. Empty while contracts.ts has them all.
const EXTRA_CORE=[];
// account.info/verifyCode/restore/acceptTerms/delete/export and feedback.send/settings (builder P2): Acira Cloud account extras and the in-app feedback / opt-in crash reports, answered by cloud-shell.cjs.
// Answered by the shell itself: dock state, page context, safe link opening, watching a tab, recordings on disk.
// panel.* are aliases of shell.* (the panel build uses shell.*; U's notes name panel.*).
// files.saveAs {suggestedName, mediaType, content, encoding?}: the OS save dialog, then the file (save-as.cjs); shell.notify {title, body, chatId, runId, tag}: an OS notification whose click opens the panel on that chat.
const SHELL=['shell.info','shell.expand','shell.close','open-link','tabs.activate','panel.ready','panel.expand','panel.close','quickask.get','quickask.set','files.saveAs','files.open','files.reveal','files.folder','files.chooseFolder','shell.notify','diagnostics.preview','diagnostics.export',
 'account.info','account.verifyCode','account.focusSignInTab','account.focusCheckout','account.cancelCheckout','account.buyer','account.restore','account.insiderLink','account.acceptTerms','account.delete','account.export','feedback.send','feedback.settings',
 // Settings > About (about.cjs): about.info {} -> version, licence, notices, source and legal links of this release; about.openLegal {which:'license'|'notices'|'source'} opens a file that ships in resources/legal
 'about.info','about.openLegal'];
// shell: {type:'expanded'|'visibility'|'open-chat'|'appearance'|'context'|'focus-composer'|'target'|'draft'|'profile', ...}
const PUSH={chunk:PREFIX+'chunk',event:PREFIX+'event',shell:PREFIX+'shell'};
module.exports={PREFIX,CORE,EXTRA_CORE,SHELL,PUSH};
