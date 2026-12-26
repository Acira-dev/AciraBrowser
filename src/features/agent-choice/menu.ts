// SPDX-License-Identifier: AGPL-3.0-only
/* MODEL-MENU (founder, 22 Nov): the model menu, ONE for the composer in the side panel, the New Tab box and the chat page. Level 1 is the AI in use: its models, its "Thinking" levels and "Choose another AI"; level 2 is the other AIs. This file is the pure part both hosts share (names of levels, the rule for which level is checked, what a pick keeps); the drawing is
 * ModelMenu.tsx. The levels come from main (`efforts` on a model: agent-core providers/capabilities.ts for Acira's own loop, the agent's own list for a hosted coding agent); nothing is invented here. */

/** The levels, least to most. An id a hosted agent reports that is not in this list is shown capitalised as it came. */
export const LEVEL_IDS = ['provider-default', 'none', 'on', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'default'] as const;
const KNOWN = new Set<string>(LEVEL_IDS);

/** Catalog id of a level's words ("Low", "Extra high"); `short` for a track with many segments ("X-high"). Undefined: not a level Acira words (the caller shows the raw name). */
export const levelMessageId = (level: string, short = false): string | undefined => KNOWN.has(level) ? (short && level === 'xhigh' ? 'mm.level.xhigh.short' : `mm.level.${level}`) : undefined;
/** THINKING-ROW: catalog id of a level's one-line hint in the model menu ("Balanced speed and depth"). Undefined for a level Acira has no words for (its row then has none). */
export const levelHintId = (level: string): string | undefined => KNOWN.has(level) ? `mm.level.${level}.hint` : undefined;
export const rawLevelName = (level: string): string => level ? level[0]!.toUpperCase() + level.slice(1).replace(/[-_]+/g, ' ') : '';

/** One model row of level 1. `efforts` are the levels this model takes (two at least); `defaultEffort` the one it runs on when nothing is chosen. */
export interface MenuModel { id: string; name: string; efforts?: string[]; defaultEffort?: string; aliases?: string[]; /** EFFORT-FIX: the model has a faster tier ("Fast mode"); the note is the provider's own words */ fast?: { note?: string } }

/** EFFORT-FIX: the chat's pick is ONE word that carries the Thinking level and the Fast switch ("high", "fast", "high-fast"); the same encoding as agent-core providers/capabilities.ts splitSpeed. */
export function splitPick(pick: string | undefined): { level?: string; fast: boolean } {
  const p = (pick ?? '').trim().toLowerCase();
  if (p === 'fast') return { fast: true };
  if (p.endsWith('-fast')) return { level: p.slice(0, -5), fast: true };
  return p ? { level: p, fast: false } : { fast: false };
}
export const joinPick = (level: string | undefined, fast: boolean): string | undefined => fast ? (level ? `${level}-fast` : 'fast') : level || undefined;
/** The Fast row of a model: undefined when it has none, else whether it is on and the provider's own note. */
export const fastView = (model: Pick<MenuModel, 'fast'> | undefined, picked: string | undefined): { on: boolean; note?: string } | undefined => model?.fast ? { on: splitPick(picked).fast, ...(model.fast.note ? { note: model.fast.note } : {}) } : undefined;
/** A chip's name in two parts: the AI ("ChatGPT (Codex)") and the model ("GPT-6.1 Sol"). A chip that has to cut its text cuts the AI first and never the model. */
export function splitChipName(name: string): { ai?: string; model: string } {
  const at = name.indexOf(' · ');
  return at > 0 ? { ai: name.slice(0, at), model: name.slice(at + 3) } : { model: name };
}

/** The AI in use, as level 1 draws it. */
export interface MenuCurrent {
  key: string;
  /** The AI's name ("Codex", "Gemini (API key)", "Ollama (this computer)"). */
  title: string;
  mark: string;
  models: MenuModel[];
  /** The checked model id ('' = the agent's own setting). */
  modelId: string;
  /** The picked level for the checked model, when the person picked one. */
  effort?: string;
  /** The included AI: a "Credits and plan" row instead. */
  plan?: boolean;
  /** An agent with no model list: the words of its one row ("Uses Codex's own setting"). */
  ownSetting?: string;
  /** An agent whose models are being read right now (connected, never run): a quiet loading row instead of an empty list. */
  loading?: boolean;
}

/** A connection in level 2. */
export interface MenuOther { key: string; title: string; mark: string; /** the model it would use, named */ model: string; state: 'ready' | 'setup' | 'signedout'; /** ENTERPRISE: the organisation's policy does not list this connection (shown unavailable, cannot be picked) */ forbidden?: boolean; current: boolean }

/** The nearest level BELOW `level` among `levels` (the lowest of them when none is lower); undefined for a level this ladder does not know or for Auto. */
export function nearestLower(levels: readonly string[], level: string): string | undefined {
  const rank = (l: string): number => LEVEL_IDS.indexOf(l as (typeof LEVEL_IDS)[number]);
  const at = rank(level);
  if (at < 0 || level === 'provider-default' || level === 'default') return undefined;
  const ladder = levels.filter(l => l !== 'provider-default' && l !== 'default' && rank(l) >= 0).sort((a, b) => rank(a) - rank(b));
  const lower = ladder.filter(l => rank(l) < at);
  return lower.length ? lower[lower.length - 1] : ladder[0];
}

export interface EffortView { levels: string[]; value: string }

/** The "Thinking" control of the checked model: its levels (two at least, else no control), and the checked one (the pick if it is a level of this model, else the model's own default). */
export function effortView(model: Pick<MenuModel, 'efforts' | 'defaultEffort'> | undefined, picked: string | undefined): EffortView | undefined {
  // an agent's "default" level ("the agent chooses") reads first, before the ladder it sits outside of (Claude Code lists it last)
  const own = (model?.efforts ?? []).filter((l, i, all) => l && all.indexOf(l) === i);
  const levels = [...own.filter(l => l === 'default' || l === 'provider-default'), ...own.filter(l => l !== 'default' && l !== 'provider-default')];
  if (levels.length < 2) return undefined;
  const lv = splitPick(picked).level;
  // LEVELS: a stored level this model does not offer maps to the nearest LOWER one it has (the lowest when none is lower), never to an error
  const near = lv && !levels.includes(lv) ? nearestLower(levels, lv) : undefined;
  const value = lv && levels.includes(lv) ? lv : near ? near : model?.defaultEffort && levels.includes(model.defaultEffort) ? model.defaultEffort : levels.includes('medium') ? 'medium' : levels[0]!;
  return { levels, value };
}

/** What a new model pick keeps of the level: the same level when the new model takes it, else nothing (its own default). */
export function keepEffort(picked: string | undefined, next: Pick<MenuModel, 'efforts' | 'fast'> | undefined): string | undefined {
  const p = splitPick(picked);
  return joinPick(p.level && next?.efforts?.includes(p.level) ? p.level : undefined, p.fast && !!next?.fast);
}

/** FIX-MENU: the key one model's last pick is remembered under (the AI's id and the model id). */
export const effortKey = (providerId: string, model: string): string => `${providerId}::${model}`.slice(0, 240);

/** FIX-MENU: a pick written the one way it is compared and stored: a level this model does not offer, its own default level and a Fast switch it has none of are dropped. A model whose levels are not known yet (its list is still being read) keeps the pick as it is. */
export function canonPick(model: Pick<MenuModel, 'efforts' | 'defaultEffort' | 'fast'> | undefined, pick: string | undefined): string | undefined {
  const p = splitPick(pick);
  if (!model) return joinPick(p.level, p.fast);
  // LEVELS: a level this model does not offer becomes the nearest lower one it has (a stored level never errors); the model's own default level is not stored
  const own = p.level && model.efforts && model.efforts.length >= 2 && !model.efforts.includes(p.level) ? nearestLower(model.efforts, p.level) : p.level;
  const level = own && model.efforts?.includes(own) && own !== model.defaultEffort ? own : undefined;
  return joinPick(level, p.fast && !!model.fast);
}

/** FIX-MENU: what a model gets when it is picked in a chat: the pick remembered for it ('' = its own level, chosen on purpose), else the stored default's when this is the default model ('' = no level stored), else the pick the chat had (kept only when the new model takes it). */
export function pickForModel(next: Pick<MenuModel, 'efforts' | 'fast'> | undefined, source: { remembered?: string; defaultPick?: string; carried?: string }): string | undefined {
  const keep = (p: string | undefined): string | undefined => next ? keepEffort(p || undefined, next) : (p || undefined);
  if (source.remembered !== undefined) return keep(source.remembered);
  if (source.defaultPick !== undefined) return keep(source.defaultPick);
  return keep(source.carried);
}

/** The checked model of a list: the one whose id (or alias) is the choice. */
export function modelOf(models: MenuModel[], id: string | undefined, same: (a?: string, b?: string) => boolean = (a, b) => a === b): MenuModel | undefined {
  return models.find(m => same(m.id, id) || m.aliases?.some(a => same(a, id)));
}

/** A level's name in the person's language ("Low", "Extra high"); a level Acira has no words for is shown as the agent named it. */
export const levelName = (t: (id: string, params?: Record<string, unknown>) => string, level: string, short = false): string => { const id = levelMessageId(level, short); return id ? t(id) : rawLevelName(level); };

/** A model's words with its Thinking level after them ("Sonnet 5.5 · High"). A hosted agent's label already ends with its level in the agent's own word ("Codex · 6.1 Sol · high"): it is worded once, in the person's language. */
export function withLevel(t: (id: string, params?: Record<string, unknown>) => string, label: string, effort?: string | null): string {
  const { name, level } = splitLevel(t, label, effort);
  return level ? `${name} · ${level}` : name;
}

/** The same words in two parts: the model's name and the level in the person's language (undefined when there is none). A chip that has to cut its text cuts the name and keeps the level. */
export function splitLevel(t: (id: string, params?: Record<string, unknown>) => string, label: string, effort?: string | null): { name: string; level?: string } {
  if (!label) return { name: label };
  const pick = splitPick(effort ?? undefined);
  let parts = label.split(' · ');
  // EFFORT-FIX: a hosted agent's run label can end with its fast mode ("Codex · 6.1 Sol · high · fast")
  const fastWord = parts.length >= 3 && parts[parts.length - 1]!.trim().toLowerCase() === 'fast';
  if (fastWord) parts = parts.slice(0, -1);
  const last = parts[parts.length - 1]!.trim().toLowerCase();
  let name = parts.join(' · '), level: string | undefined;
  if (parts.length >= 3 && KNOWN.has(last)) { name = parts.slice(0, -1).join(' · '); level = levelName(t, last); }
  else if (pick.level && KNOWN.has(pick.level) && last !== pick.level) level = levelName(t, pick.level);
  const words = [level, fastWord || pick.fast ? t('mm.fastShort') : undefined].filter(Boolean).join(' · ');
  return words ? { name, level: words } : { name };
}

/** The words a chip adds for the person's pick ("High", "Fast", "High · Fast"). */
export function pickWords(t: (id: string, params?: Record<string, unknown>) => string, pick: string | undefined): string {
  const p = splitPick(pick);
  return [p.level && KNOWN.has(p.level) ? levelName(t, p.level) : p.level ? rawLevelName(p.level) : undefined, p.fast ? t('mm.fastShort') : undefined].filter(Boolean).join(' · ');
}

/** The words a chip adds after the model when the person picked a level that is not the model's own ("Sonnet 5.5 · High"). */
export const pickedLevel = (view: EffortView | undefined, model: Pick<MenuModel, 'defaultEffort'> | undefined, picked: string | undefined): string | undefined => view && picked && picked === view.value && picked !== model?.defaultEffort ? picked : undefined;
