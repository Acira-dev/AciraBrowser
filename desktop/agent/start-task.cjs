'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Starts a task from text the person typed OUTSIDE the chat (the New Tab composer, the Ask Acira shortcut). Kept free of Electron so it can be tested on its own (panel.cjs calls it).
//   startObjective(agent, objective, announce) -> {chatId, runId} | null
//     agent.invoke(name, payload): the core's IPC (providers.list, acp.status, send)
//     announce(message): a push to the panel on the shell channel ({type:'draft'|'open-chat', ...})
// A model is either a connected provider OR a ready coding agent the person chose (Claude Code / Codex CLI / Gemini CLI over ACP, ACP-1): a person who only has Claude Code can start a task.
// With neither (CH-1) the text is NOT sent anywhere: the panel gets it as a draft with the reason `no-model`, so it lands in the composer next to the "connect a model" card instead of
// failing silently. When the list of models cannot be read, the send is still tried (the core refuses with its own plain message if there is really no model).
// The send names no provider, so the core routes it to the chosen coding agent when there is one, and to the person's own model otherwise.

/** The coding agent the person chose AND that can run a task right now ({id, name}), from an `acp.status` reply; null otherwise. */
function readyCodingAgent(status) {
  if (!status || typeof status !== 'object' || typeof status.engine !== 'string' || !status.engine) return null;
  const row = Array.isArray(status.agents) ? status.agents.find((a) => a && a.id === status.engine) : null;
  if (!(row && row.status === 'ready')) return null;
  // MODEL-MENU: what the agent reported about its models and efforts rides along (names and ids only), so the New Tab box's model menu can list them like the panel's
  const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
  const level = (v) => typeof v === 'string' && /^[a-z][a-z-]{1,19}$/.test(v);
  const models = Array.isArray(row.models) ? row.models.filter((m) => m && typeof m.id === 'string' && m.id).slice(0, 40).map((m) => ({ id: clean(m.id, 120), name: clean(m.name, 80) || clean(m.id, 120), ...(m.fast && typeof m.fast === 'object' ? { fast: clean(m.fast.note, 90) ? { note: clean(m.fast.note, 90) } : {} } : {}) })) : [];
  const efforts = Array.isArray(row.efforts) ? row.efforts.filter(level).slice(0, 8) : [];
  const byModel = row.effortsByModel && typeof row.effortsByModel === 'object' ? Object.fromEntries(Object.entries(row.effortsByModel).slice(0, 40).map(([k, v]) => [clean(k, 120), Array.isArray(v) ? v.filter(level).slice(0, 8) : []]).filter(([, v]) => v.length > 1)) : {};
  return {
    id: String(row.id), name: String(row.name || row.id),
    ...(models.length ? { models } : {}), ...(clean(row.currentModel, 120) ? { currentModel: clean(row.currentModel, 120) } : {}),
    ...(efforts.length ? { efforts, ...(level(row.currentEffort) ? { currentEffort: row.currentEffort } : {}) } : {}), ...(Object.keys(byModel).length ? { effortsByModel: byModel } : {}),
    // MODEL-MENU2: connected but its models are still being read: the menu shows a quiet loading row
    ...(row.loadingModels === true && !models.length ? { loading: true } : {}),
  };
}

/** Asks the core which coding agent (if any) can run a task. `quick` makes the core skip detection when none was chosen. Never throws. */
async function codingAgentReady(agent) {
  try { return readyCodingAgent(await agent.invoke('acp.status', { quick: true })); } catch { return null; }
}

// DI-3: `opts.posture` 'read_only' is the Acira box's Ask mode (an answer that reads, never clicks or types: no permission card can come up). R101 UI-14: the New Tab box's controls row
// may also carry the person's choice there: any of the three postures, a provider and model, and tabs to read (read-only); each is ignored when it is not exactly valid, so the chat's own
// defaults apply (what the panel's composer would start a new chat with).
const POSTURES = ['read_only', 'ask_first', 'skip_confirmations'];
/** FIX-MENU: the level and Fast switch stored with the default choice ("Use for new chats"), when they were stored for the default connection's saved model; null otherwise. */
function storedDefaultPick(agent, providers) {
  const settings = agent && agent.store && agent.store.settings;
  if (!settings || typeof settings.get !== 'function' || !Array.isArray(providers)) return null;
  const saved = settings.get('defaultProviderId', null);
  const row = providers.find((p) => p && typeof saved === 'string' && p.id === saved) || providers[0];
  if (!row) return null;
  const d = settings.get('defaultEffort', null);
  // PICK: the default level is the one stored with the default choice for this model; an AI whose stored default is of another model (or none) falls back to the last pick made for the model it is saved on
  let effort = d && typeof d === 'object' && d.providerId === row.id && d.model === row.model ? d.effort : undefined;
  if (effort === undefined) {
    const memo = settings.get('modelEfforts', null);
    const v = memo && typeof memo === 'object' && !Array.isArray(memo) ? memo[(String(row.id) + '::' + String(row.model)).slice(0, 240)] : undefined;
    effort = typeof v === 'string' ? v : undefined;
  }
  return typeof effort === 'string' && /^[a-z][a-z-]{1,24}$/.test(effort) ? { providerId: String(row.id), effort } : null;
}

async function startObjective(agent, objective, announce, opts = {}) {
  const posture = opts && POSTURES.includes(opts.posture) ? opts.posture : undefined;
  let providerId = opts && typeof opts.providerId === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(opts.providerId) ? opts.providerId : undefined;
  const model = providerId && typeof opts.model === 'string' && opts.model && opts.model.length <= 200 ? opts.model : undefined;
  // MODEL-MENU: the "Thinking" level picked in the model menu: a plain word, for that AI only; the core sends it only when the model takes it
  let effort = providerId && typeof opts.effort === 'string' && /^[a-z][a-z-]{1,24}$/.test(opts.effort) ? opts.effort : undefined;
  // R101 W-RULES A (the card light): `forceCard` (the literal true only) asks for the plan card for THIS message, which only exists under Ask first: the message goes out as Ask first (never loosening Read only),
  // while the chat keeps the mode the person chose (`posture`, announced below): the next message goes back to it. The core validates `forceCard` again and recomputes the engine's own reading from the words.
  const forceCard = !!opts && opts.forceCard === true;
  const sendPosture = forceCard ? (posture === 'read_only' ? 'read_only' : 'ask_first') : posture;
  const attachments = opts && Array.isArray(opts.attachTabs) ? opts.attachTabs.filter((id) => typeof id === 'string' && /^[\w:.-]{1,100}$/.test(id)).slice(0, 8).map((tabId) => ({ tabId, allowActions: false })) : [];
  let providers = null;
  try { providers = await agent.invoke('providers.list'); } catch { providers = null; }
  if (Array.isArray(providers) && providers.length === 0 && !(await codingAgentReady(agent))) {
    announce({ type: 'draft', text: objective, reason: 'no-model', ...(posture ? { posture } : {}) });
    return null;
  }
  // FIX-MENU: a start that names no AI of its own begins like a new chat in the panel: with the stored default's level and Fast switch (and never over a coding agent the person chose)
  if (!providerId && Array.isArray(providers) && providers.length > 0) {
    const stored = storedDefaultPick(agent, providers);
    if (stored && !(await codingAgentReady(agent))) { providerId = stored.providerId; effort = stored.effort; }
  }
  // ACCT-NT1: every channel runs as the profile that asked and a call with no profile is the signed-out answer (compose.ts ACCT3), so a hand-over (New Tab box, address bar) says which profile it comes from,
  // exactly as the panel and the chat page do for theirs. No profile given = no scope = refused on a build with accounts, as it must be.
  const profileId0 = opts && typeof opts.profileId === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(opts.profileId) ? opts.profileId : undefined;
  const started = await agent.invoke('send', { text: objective, source: 'composer', ...(sendPosture ? { posture: sendPosture } : {}), ...(forceCard ? { forceCard: true } : {}), ...(providerId ? { providerId } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(attachments.length ? { attachments } : {}) }, profileId0 ? { via: 'chrome', profileId: profileId0 } : undefined);
  const chatId = started && started.chatId, runId = started && started.runId;
  announce({ type: 'open-chat', chatId, runId, ...(posture ? { posture } : {}), ...(providerId ? { providerId, ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : {}) });
  return { chatId, runId };
}

module.exports = { startObjective, readyCodingAgent, codingAgentReady };
