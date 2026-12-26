// SPDX-License-Identifier: AGPL-3.0-only
/* R101 UI-14: which AI answers and how much it asks first, decided from facts: what a NEW chat in the side panel starts with (the defaults), what the person picked in the New Tab box's
 * controls row, and what the chat is started with. Pure (tests/agent-choice.test.ts). The facts come from main (panel.cjs setup action `composer-choices`: names and ids, never a key). */
import { DEFAULT_POSTURE, chipLabel, connectionTitle, fallbackChoices, isPosture, isIncludedAi, prettyModel, readEfforts, sameModel, shortModelName, type ConnectionFacts, type ModelChoice, type ModelChoices, type PostureId } from './names';
import { canonPick, effortKey, keepEffort, modelOf, pickForModel, type MenuCurrent, type MenuOther } from './menu';

/** A connected AI, as main reports it. */
export interface ChoiceProvider extends ConnectionFacts { id: string; model: string; /** MODEL-MENU: ready, needs setup (no key yet) or signed out (a plan whose sign-in ran out): level 2's quiet state */ state?: 'ready' | 'setup' | 'signedout' }
/** A ready coding agent with what it reported about its models (MODEL-MENU: the model list and the efforts, per model when it lists them that way). */
export interface ChoiceAgent { id: string; name: string; models?: ModelChoice[]; currentModel?: string; efforts?: string[]; currentEffort?: string; effortsByModel?: Record<string, string[]>; /** its models are being read right now */ loading?: boolean }
export interface ComposerSnapshot {
  /** The default posture of a new chat (setting `defaultPosture`, else Ask first). */
  posture: PostureId;
  providers: ChoiceProvider[];
  /** The default AI (setting `defaultProviderId`); the first one when it is not set or no longer exists. */
  defaultProviderId: string | null;
  /** A coding agent the person chose and that is ready (Claude Code, Codex CLI): it answers a new chat first, as in the panel. */
  codingAgent?: ChoiceAgent;
  /** FIX-MENU: the level and Fast switch stored with the default choice ("Use for new chats"), for the AI and model named here. */
  defaultEffort?: { providerId: string; model: string; effort: string };
  /** FIX-MENU: the last pick made for each model (key: effortKey; '' = its own level chosen on purpose). */
  modelEfforts?: Record<string, string>;
}
/** The model the person picked in the box: a provider (or `acp:<coding agent>`) and, when it is not that provider's own saved model, the model id. */
export interface ModelPick { providerId: string; model?: string; /** MODEL-MENU: the "Thinking" level picked for that model (absent: the model's own) */ effort?: string }

export const codingAgentProviderId = (id: string): string => `acp:${id}`;

function readAgent(agent: Record<string, unknown>, text: (v: unknown, max: number) => string): ChoiceAgent {
  const models = Array.isArray(agent.models) ? agent.models.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object' && !!text((m as Record<string, unknown>).id, 120)).slice(0, 40).map(m => ({ id: text(m.id, 120), name: text(m.name, 80) || prettyModel(text(m.id, 120)), ...readEfforts(m) })) : [];
  const efforts = readEfforts({ efforts: agent.efforts }).efforts;
  const byModel = agent.effortsByModel && typeof agent.effortsByModel === 'object' ? Object.fromEntries(Object.entries(agent.effortsByModel as Record<string, unknown>).slice(0, 40).map(([k, v]) => [k.slice(0, 120), readEfforts({ efforts: v }).efforts ?? []]).filter(([, v]) => (v as string[]).length > 0)) as Record<string, string[]> : undefined;
  return {
    id: text(agent.id, 40), name: text(agent.name, 60) || text(agent.id, 40),
    ...(models.length ? { models } : {}), ...(text(agent.currentModel, 120) ? { currentModel: text(agent.currentModel, 120) } : {}),
    ...(efforts ? { efforts, ...(text(agent.currentEffort, 20) && efforts.includes(text(agent.currentEffort, 20)) ? { currentEffort: text(agent.currentEffort, 20) } : {}) } : {}),
    ...(byModel && Object.keys(byModel).length ? { effortsByModel: byModel } : {}),
    ...(agent.loading === true && !models.length ? { loading: true } : {}),
  };
}

/** Reads main's answer again at the edge: anything that is not exactly the shape is dropped. Null when nothing usable arrived. */
export function readSnapshot(raw: unknown): ComposerSnapshot | null {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!r || !Array.isArray(r.providers)) return null;
  const text = (v: unknown, max: number) => typeof v === 'string' ? v.slice(0, max) : '';
  const providers = r.providers.filter((p): p is Record<string, unknown> => !!p && typeof p === 'object' && !!text((p as Record<string, unknown>).id, 120)).slice(0, 12).map(p => ({
    id: text(p.id, 120), kind: text(p.kind, 40), model: text(p.model, 200), ...(text(p.label, 60) ? { label: text(p.label, 60) } : {}), ...(p.local === true ? { local: true } : {}),
    ...(text(p.subscriptionName, 60) ? { subscriptionName: text(p.subscriptionName, 60) } : {}), ...(text(p.presetName, 60) ? { presetName: text(p.presetName, 60) } : {}),
    ...(p.state === 'setup' || p.state === 'signedout' ? { state: p.state as 'setup' | 'signedout' } : {}),
  }));
  const agent = r.codingAgent && typeof r.codingAgent === 'object' ? r.codingAgent as Record<string, unknown> : null;
  const de = r.defaultEffort && typeof r.defaultEffort === 'object' ? r.defaultEffort as Record<string, unknown> : null;
  const defaultEffort = de && text(de.providerId, 120) && text(de.model, 200) && /^[a-z][a-z-]{1,40}$/.test(text(de.effort, 41)) ? { providerId: text(de.providerId, 120), model: text(de.model, 200), effort: text(de.effort, 41) } : null;
  const memo = r.modelEfforts && typeof r.modelEfforts === 'object' && !Array.isArray(r.modelEfforts) ? Object.fromEntries(Object.entries(r.modelEfforts as Record<string, unknown>).slice(0, 80).filter(([k, v]) => k.length <= 240 && typeof v === 'string' && /^(?:[a-z][a-z-]{1,40})?$/.test(v)).map(([k, v]) => [k, v as string])) : {};
  return {
    ...(defaultEffort ? { defaultEffort } : {}), ...(Object.keys(memo).length ? { modelEfforts: memo } : {}),
    posture: isPosture(r.posture) ? r.posture : DEFAULT_POSTURE,
    providers,
    defaultProviderId: text(r.defaultProviderId, 120) || null,
    ...(agent && text(agent.id, 40) ? { codingAgent: readAgent(agent, text) } : {}),
  };
}

/** What a new chat in the side panel starts with (state/app.ts usesCodingAgent + selectedProvider): a ready coding agent first, else the default AI, else the first. Null: nothing is connected. */
export function defaultSelection(snapshot: ComposerSnapshot | null | undefined): ModelPick | null {
  if (!snapshot) return null;
  if (snapshot.codingAgent) return { providerId: codingAgentProviderId(snapshot.codingAgent.id) };
  const own = defaultProviderOf(snapshot);
  const effort = own ? defaultEffortOf(snapshot, own) : undefined;
  return own ? { providerId: own.id, ...(effort ? { effort } : {}) } : null;
}

/** The default AI (setting `defaultProviderId`), else the first connected one. */
export const defaultProviderOf = (snapshot: ComposerSnapshot | null | undefined): ChoiceProvider | undefined => snapshot ? snapshot.providers.find(p => p.id === snapshot.defaultProviderId) ?? snapshot.providers[0] : undefined;
/** FIX-MENU: the level and Fast switch the default choice carries, when they were stored for this AI's saved model (else none: the model's own).
 *  PICK: every pick is saved as the default of its AI at once, so an AI that is not the default one still has its own: the last pick made for the model it is saved on. */
export const defaultEffortOf = (snapshot: ComposerSnapshot | null | undefined, provider: { id: string; model: string }): string | undefined => {
  const d = snapshot?.defaultEffort;
  if (d && d.providerId === provider.id && sameModel(d.model, provider.model)) return d.effort || undefined;
  return snapshot?.modelEfforts?.[effortKey(provider.id, provider.model)] || undefined;
};
/** FIX-MENU: what picking `modelId` of AI `providerId` starts with (the pick remembered for it, else the default's, else `carried`), `next` the model's row when its levels are known. */
export function pickFor2(snapshot: ComposerSnapshot | null | undefined, providerId: string, modelId: string, next: Parameters<typeof pickForModel>[0], carried?: string): string | undefined {
  const remembered = snapshot?.modelEfforts?.[effortKey(providerId, modelId)];
  const provider = snapshot?.providers.find(p => p.id === providerId);
  const isDefault = !!provider && defaultProviderOf(snapshot)?.id === provider.id && sameModel(modelId, provider.model);
  return pickForModel(next, { ...(remembered !== undefined ? { remembered } : {}), ...(isDefault ? { defaultPick: defaultEffortOf(snapshot, provider) ?? '' } : {}), ...(carried !== undefined ? { carried } : {}) });
}
/** FIX-MENU: the pick for another AI chosen in level 2: the model it would use and what was remembered or stored for it. */
export function pickAiIn(snapshot: ComposerSnapshot | null | undefined, key: string): ModelPick {
  const agent = key.startsWith('a:');
  const providerId = agent ? `acp:${key.slice(2)}` : key.slice(2);
  const provider = snapshot?.providers.find(p => p.id === providerId);
  const effort = provider ? pickFor2(snapshot, providerId, provider.model, undefined) : undefined;
  return { providerId, ...(effort ? { effort } : {}) };
}

export interface ShownModel {
  kind: 'none' | 'provider' | 'agent';
  providerId?: string;
  modelId?: string;
  /** The whole name ("Claude Sonnet 5.5", "Ollama · Qwen3 8B"): the chip's tooltip and label. */
  label: string;
  /** The chip's words: the short name ("Sonnet 5.5"). */
  name: string;
  /** The provider's kind, for its mark. */
  mark?: string;
  /** MODEL-MENU: the "Thinking" level the person picked for this model (absent: the model's own). */
  effort?: string;
}

/** The model the next chat goes out with: the pick, else the default; named as the panel's chip names it. */
export function shownModel(snapshot: ComposerSnapshot | null | undefined, pick: ModelPick | undefined, lists: Record<string, ModelChoices | undefined> = {}): ShownModel {
  const none: ShownModel = { kind: 'none', label: '', name: '' };
  if (!snapshot) return none;
  const base = defaultSelection(snapshot);
  const providerId = pick?.providerId ?? base?.providerId;
  if (!providerId) return none;
  if (providerId.startsWith('acp:') && snapshot.codingAgent && codingAgentProviderId(snapshot.codingAgent.id) === providerId) {
    const agent = snapshot.codingAgent, picked = pick?.model ? pick.model : '';
    // the model the agent runs on: the pick, else its own current one (as the panel's chip names it); only a pick is ever sent
    const on = picked || agent.currentModel || '';
    const model = agent.models?.find(m => m.id === on)?.name ?? (on ? prettyModel(on) : '');
    const label = model ? `${agent.name} · ${model}` : agent.name;
    return { kind: 'agent', providerId, ...(picked ? { modelId: picked } : {}), ...(pick?.effort ? { effort: pick.effort } : {}), label, name: label, mark: 'agent' };
  }
  const provider = snapshot.providers.find(p => p.id === providerId) ?? snapshot.providers[0];
  if (!provider) return none;
  // a model picked for another provider never carries over: the pick belongs to the provider it was made for
  const modelId = pick?.model && pick.providerId === provider.id ? pick.model : provider.model;
  const named = lists[provider.id]?.models.find(m => m.id === modelId || m.aliases?.includes(modelId))?.name;
  const label = chipLabel(provider, provider.kind === 'acira' ? (named ?? 'Acira Auto') : (named ?? prettyModel(modelId)));
  // FIX-MENU: a chat that picked nothing starts with the stored default's level and Fast switch; a pick (even "its own level") is the whole choice for this chat
  const effort = pick ? (pick.providerId === provider.id ? pick.effort : undefined) : base?.providerId === provider.id ? base.effort : undefined;
  return { kind: 'provider', providerId: provider.id, modelId, ...(effort ? { effort } : {}), label, name: shortModelName(label), mark: provider.kind };
}

export interface ModelGroup { key: string; title: string; providerId: string; kind: string; agent?: boolean; models: ModelChoice[]; /** the model each row of this group means when it is the provider's own */ current: string }

/** The switcher's groups, one per connection (a coding agent last), each with its models (the saved one until the live list arrives). */
/** The words the caller translates (the catalog); English by default. */
export interface GroupWords { agentTitle(name: string): string; agentOwn(name: string): string }
const ENGLISH: GroupWords = { agentTitle: name => `${name} (your coding agent)`, agentOwn: name => `Uses ${name}'s own setting` };
export function modelGroups(snapshot: ComposerSnapshot | null | undefined, lists: Record<string, ModelChoices | undefined> = {}, words: GroupWords = ENGLISH): ModelGroup[] {
  if (!snapshot) return [];
  const groups: ModelGroup[] = snapshot.providers.map(p => ({ key: `p:${p.id}`, title: connectionTitle(p), providerId: p.id, kind: p.kind, current: p.model, models: (lists[p.id] ?? fallbackChoices(p.id, p.model)).models }));
  if (snapshot.codingAgent) groups.push({ key: `a:${snapshot.codingAgent.id}`, title: words.agentTitle(snapshot.codingAgent.name), providerId: codingAgentProviderId(snapshot.codingAgent.id), kind: 'agent', agent: true, current: '', models: [{ id: '', name: words.agentOwn(snapshot.codingAgent.name) }] });
  return groups;
}

/** Is this row the checked one? */
export function isPicked(group: ModelGroup, model: ModelChoice, shown: ShownModel): boolean {
  if (shown.providerId !== group.providerId) return false;
  if (group.agent) return (model.id || undefined) === shown.modelId;
  return sameModel(model.id, shown.modelId) || Boolean(model.aliases?.some(a => sameModel(a, shown.modelId)));
}

/** The pick for a row: the provider's own model needs no model id (as the panel's pickModel). */
export function pickFor(group: ModelGroup, model: ModelChoice): ModelPick {
  if (group.agent) return { providerId: group.providerId, ...(model.id ? { model: model.id } : {}) };
  return { providerId: group.providerId, ...(sameModel(model.id, group.current) ? {} : { model: model.id }) };
}

export interface RequestChoice { posture?: PostureId; provider_id?: string; model?: string; effort?: string; attach_tabs?: string[] }

/** What the chat starts with beyond the defaults: only what the person picked here and that differs from what a new chat would have (so an untouched row sends nothing at all). */
export function requestChoice(snapshot: ComposerSnapshot | null | undefined, picks: { posture?: PostureId; model?: ModelPick; tabs?: readonly string[] }): RequestChoice {
  const out: RequestChoice = {};
  if (picks.posture && picks.posture !== (snapshot?.posture ?? DEFAULT_POSTURE)) out.posture = picks.posture;
  const base = defaultSelection(snapshot);
  // FIX-MENU: with a level stored in the default, a pick of the model's own level still goes out (it is the person's choice against the default)
  if (picks.model && (picks.model.providerId !== base?.providerId || picks.model.model || picks.model.effort || base?.effort)) {
    out.provider_id = picks.model.providerId;
    if (picks.model.model) out.model = picks.model.model;
    if (picks.model.effort) out.effort = picks.model.effort;
  }
  if (picks.tabs?.length) out.attach_tabs = [...new Set(picks.tabs)].slice(0, 8);
  return out;
}

// ---- MODEL-MENU: what the shared menu (ModelMenu.tsx) draws, from the snapshot, the lists and the pick -----------------------------------------------------------------------------------

/** One entry per connected AI, the checked one marked; `current` is level 1 (the AI in use). The names of a model come from its list (the saved one until the list arrives). */
export function menuOf(snapshot: ComposerSnapshot | null | undefined, lists: Record<string, ModelChoices | undefined>, shown: ShownModel, words: { agentOwn(name: string): string }, markOf: (what: { kind?: string; agent?: string; local?: boolean; subscription?: string }) => string): { current: MenuCurrent | null; others: MenuOther[] } {
  if (!snapshot) return { current: null, others: [] };
  const nameIn = (providerId: string, model: string): string => lists[providerId]?.models.find(m => sameModel(m.id, model) || m.aliases?.some(a => sameModel(a, model)))?.name ?? prettyModel(model);
  const others: MenuOther[] = snapshot.providers.map(p => ({ key: `p:${p.id}`, title: connectionTitle(p), mark: markOf({ kind: p.kind, local: p.local, subscription: p.subscriptionName }), model: isIncludedAi(p.kind) ? 'Acira Auto' : nameIn(p.id, p.model), state: p.state ?? 'ready', current: shown.providerId === p.id }));
  const agent = snapshot.codingAgent;
  if (agent) others.push({ key: `a:${agent.id}`, title: agent.name, mark: markOf({ agent: agent.name }), model: agent.models?.find(m => m.id === agent.currentModel)?.name ?? words.agentOwn(agent.name), state: 'ready', current: shown.providerId === codingAgentProviderId(agent.id) });
  if (shown.kind === 'agent' && agent) {
    const models = (agent.models ?? []).map(m => ({ ...m, ...agentEfforts(agent, m.id) }));
    return { current: { key: `a:${agent.id}`, title: agent.name, mark: markOf({ agent: agent.name }), models, modelId: shown.modelId ?? agent.currentModel ?? '', ...(shown.effort ? { effort: shown.effort } : {}), ...(models.length === 0 ? { ownSetting: words.agentOwn(agent.name) } : {}), ...(agent.loading && models.length === 0 ? { loading: true } : {}) }, others };
  }
  const provider = snapshot.providers.find(p => p.id === shown.providerId);
  if (shown.kind !== 'provider' || !provider) return { current: null, others };
  const models = (lists[provider.id] ?? fallbackChoices(provider.id, provider.model)).models;
  const included = isIncludedAi(provider.kind);
  const modelId = shown.modelId ?? provider.model;
  return { current: { key: `p:${provider.id}`, title: connectionTitle(provider), mark: markOf({ kind: provider.kind, local: provider.local, subscription: provider.subscriptionName }), models, modelId, ...(shown.effort ? { effort: shown.effort } : {}), ...(included ? { plan: true } : {}) }, others };
}

/** The levels a hosted agent takes for one model: its own list for that model when it lists them per model, else its agent-wide ones; its own current level is the default. */
export function agentEfforts(agent: ChoiceAgent, model: string): Pick<ModelChoice, 'efforts' | 'defaultEffort'> {
  const levels = agent.effortsByModel ? agent.effortsByModel[model] : agent.efforts;
  return levels && levels.length >= 2 ? { efforts: levels, ...(agent.currentEffort && levels.includes(agent.currentEffort) ? { defaultEffort: agent.currentEffort } : {}) } : {};
}

/** The pick after the person chose a model in the menu: that model, and the level only when the new model takes it too. */
export function pickModelIn(current: MenuCurrent, shown: ShownModel, snapshot: ComposerSnapshot | null | undefined, modelId: string): ModelPick {
  const next = modelOf(current.models, modelId, sameModel);
  const provider = shown.providerId ?? '';
  // FIX-MENU: the pick remembered for the new model (or the default's, or the one this chat had when the model takes it)
  const effort = pickFor2(snapshot, provider, modelId, next, shown.effort);
  const own = current.key.startsWith('p:') ? snapshot?.providers.find(p => p.id === provider)?.model : '';
  return { providerId: provider, ...(modelId && !sameModel(modelId, own) ? { model: modelId } : {}), ...(effort ? { effort } : {}) };
}
