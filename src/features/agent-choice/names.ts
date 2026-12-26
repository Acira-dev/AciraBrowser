// SPDX-License-Identifier: AGPL-3.0-only
/* R101 UI-14: the words and the choice rules of "which AI answers and how much it asks first", in ONE place for the two surfaces that show them: the side panel's composer
 * (apps/agent-panel/src/features/model/modelChoice.ts and chat/ChipRow.tsx import from here) and the New Tab box in Ask Acira (features/newtab/ComposerBar.tsx). Pure: no
 * state, no IPC. The panel keeps its own store and its own IPC (the trusted view); the browser's page cannot reach those, so what is shared is every rule and every string,
 * not the component. Ported from the panel's modelChoice.ts (MDL-1, audit 99); keep nothing of it anywhere else. */

/** The three ways Acira can be asked to act (contracts `Posture`), in menu order. */
export type PostureId = 'read_only' | 'ask_first' | 'skip_confirmations';
export const POSTURES: readonly PostureId[] = ['read_only', 'ask_first', 'skip_confirmations'];
export const isPosture = (value: unknown): value is PostureId => typeof value === 'string' && (POSTURES as readonly string[]).includes(value);
/** The posture a new chat starts with when nothing was chosen anywhere (the panel's savedPosture fallback). */
export const DEFAULT_POSTURE: PostureId = 'ask_first';
/** Catalog message ids of a posture's name (the chip, the menu row's title) and its one line (the row's subtitle, the chip's tooltip): the same ids first-run setup's "How careful should Acira be?" uses. */
export const POSTURE_NAME_ID = { read_only: 'setup.care.readOnly', ask_first: 'setup.care.askFirst', skip_confirmations: 'setup.care.actFreely' } as const;
export const POSTURE_LINE_ID = { read_only: 'setup.care.readOnlyLine', ask_first: 'setup.care.askFirstLine', skip_confirmations: 'setup.care.actFreelyLine' } as const;

/** What a connection is, as far as its name goes (a panel `ProviderInfo` or a snapshot row from main reads the same fields). */
export interface ConnectionFacts { kind: string; label?: string; local?: boolean; /** "Claude", "ChatGPT": the plan's own name when the AI is signed in with a subscription */ subscriptionName?: string; /** a catalogue provider's name ("Azure OpenAI") */ presetName?: string }

export interface ModelChoice { id: string; name: string; /** other ids that read the same to a person (a model and its prepared copy): the row stands for all of them */ aliases?: string[]; /** MODEL-MENU: the levels of "Thinking" this model takes (main: agent-core capabilities.ts, or the agent's own list) and the one it runs on by default */ efforts?: string[]; defaultEffort?: string; /** EFFORT-FIX: the model has a faster tier (the provider's or the agent's own words as the note) */ fast?: { note?: string } }
/** The levels a model row carries, read again at the edge: plain words only, two at least. */
export function readEfforts(m: { efforts?: unknown; defaultEffort?: unknown; fast?: unknown }): Pick<ModelChoice, 'efforts' | 'defaultEffort' | 'fast'> {
  const levels = Array.isArray(m.efforts) ? m.efforts.filter((e): e is string => typeof e === 'string' && /^[a-z][a-z-]{1,19}$/.test(e)).slice(0, 8) : [];
  const f = m.fast && typeof m.fast === 'object' ? (m.fast as { note?: unknown }) : undefined;
  const note = f && typeof f.note === 'string' ? f.note.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 90) : '';
  return { ...(levels.length >= 2 ? { efforts: levels, ...(typeof m.defaultEffort === 'string' && levels.includes(m.defaultEffort) ? { defaultEffort: m.defaultEffort } : {}) } : {}), ...(f ? { fast: note ? { note } : {} } : {}) };
}
export interface ModelChoices { providerId: string; current: string; models: ModelChoice[]; source: 'live' | 'saved' | 'fixed' }

const PROVIDER_NAMES: Record<string, string> = { anthropic: 'Claude', openai: 'OpenAI', google: 'Gemini', openrouter: 'OpenRouter', ollama: 'Ollama', lmstudio: 'LM Studio', 'openai-compatible': 'Custom (OpenAI-compatible)', acira: 'Acira AI (included)' };
export const PROVIDER_NAME_TABLE: Readonly<Record<string, string>> = PROVIDER_NAMES;
/** The AI's name: the person's own label, else its kind's name. */
export const providerName = (kind: string | undefined, label?: string): string => label || PROVIDER_NAMES[kind ?? ''] || kind || '';
export const isIncludedAi = (kind: string | undefined): boolean => kind === 'acira';

/** A model id as a person reads it when the core has not named it (yet): "claude-sonnet-5-5" -> "Claude Sonnet 5.5", "gpt-5.4-mini" -> "GPT-5.4 mini". */
export function prettyModel(id: string | undefined): string {
  const raw = (id || '').trim().replace(/:latest$/, '');
  if (!raw) return '';
  const m = /^(claude)-(opus|sonnet|haiku)-(\d+)(?:-(\d+))?(?:-\d{8})?$/i.exec(raw);
  if (m) return `Claude ${m[2]![0]!.toUpperCase()}${m[2]!.slice(1).toLowerCase()} ${m[3]}${m[4] ? `.${m[4]}` : ''}`;
  const gpt = /^gpt-([\d.]+)(?:-(.+))?$/i.exec(raw);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${/^(sol|astra|terra|luna)$/i.test(gpt[2]) ? gpt[2][0]!.toUpperCase() + gpt[2].slice(1).toLowerCase() : gpt[2]}` : ''}`; // the 6.x names (Sol, Astra, Terra, Luna) are proper names
  const gem = /^gemini-([\d.]+)-(.+)$/i.exec(raw);
  if (gem) return `Gemini ${gem[1]} ${gem[2]!.split('-').map(w => w[0]!.toUpperCase() + w.slice(1)).join(' ')}`;
  // a copy Acira prepared of a local model ("acira-qwen3-8b-16k") is the same model to a person: its name is the original's
  const prepared = /^acira-(.+)-\d+k$/i.exec(raw);
  if (prepared) return prettyModel(prepared[1]);
  // a local model tag: "qwen3:8b" / "qwen3-8b" -> "Qwen3 8B"
  const tag = /^([a-z]+)(\d+(?:\.\d+)?)?[:-](\d+(?:\.\d+)?)b$/i.exec(raw);
  if (tag) return `${tag[1]![0]!.toUpperCase()}${tag[1]!.slice(1).toLowerCase()}${tag[2] ?? ''} ${tag[3]}B`;
  return raw;
}

/** Does this name still look like a raw id ("qa-model", "gpt-oss-20b")? Then the AI's own name says more than the id does. */
export const looksRaw = (name: string): boolean => /^[a-z0-9][a-z0-9._:-]*$/.test(name) && /[-:_.]/.test(name);

/** The chip's words: the model's short name ("Sonnet 5.5", "GPT-5.4 mini"), never the vendor prefix or "· this computer" (the title and the label keep the whole name). */
export function shortModelName(label: string): string {
  return label.replace(/ · this computer$/, '').replace(/^Claude (Opus|Sonnet|Haiku)\b/, '$1');
}

export const sameModel = (a?: string, b?: string): boolean => (a ?? '').replace(/:latest$/, '') === (b ?? '').replace(/:latest$/, '');

/** The chip's name for a connection: the AI the person named, then its model ("Ollama on my PC · Qwen3 8B"). A hosted model whose own name says whose it is ("Claude Sonnet 5.5",
 *  "GPT-5.4 mini") stands alone; a raw id ("qa-model") is replaced by the AI's name. */
export function chipLabel(p: ConnectionFacts, model: string): string {
  if (isIncludedAi(p.kind)) return model;
  const ai = p.subscriptionName ?? (p.label || (p.local ? providerName(p.kind) : undefined));
  if (!ai) return looksRaw(model) ? (p.presetName ?? providerName(p.kind)) : model;
  if (model.toLowerCase().includes(ai.toLowerCase())) return model;
  return looksRaw(model) || !model ? ai : `${ai} · ${model}`;
}

/** Where a connection is described in the switcher: "Claude (your plan)", "Claude (API key)", "Ollama (this computer)". */
export function connectionTitle(p: ConnectionFacts): string {
  if (isIncludedAi(p.kind)) return 'Acira AI (included)';
  const name = p.subscriptionName ?? providerName(p.kind, p.label);
  if (p.subscriptionName) return `${name} (your plan)`;
  if (p.local) return `${name} (this computer)`;
  return `${p.presetName ?? name} (API key)`;
}

/** One row per model: two ids that read the same ("qwen3:8b" and its prepared copy "acira-qwen3-8b-16k": both "Qwen3 8B") are one row. The model in use stays; else the prepared copy
 *  (it has the larger window); the other id is kept as an alias so a pick made with it still shows as the checked row. */
export function oneRowPerModel(models: ModelChoice[], current: string): ModelChoice[] {
  const out: ModelChoice[] = [];
  for (const m of models) {
    const twin = out.find(o => o.name === m.name);
    if (!twin) { out.push(m); continue; }
    const score = (x: ModelChoice): number => (x.id === current ? 3 : sameModel(x.id, current) ? 2 : /^acira-/.test(x.id) ? 1 : 0);
    const keep = score(m) > score(twin) ? m : twin;
    const drop = keep === m ? twin : m;
    out[out.indexOf(twin)] = { ...keep, aliases: [...(keep.aliases ?? []), drop.id, ...(drop.aliases ?? [])] };
  }
  return out;
}

/** What is shown when a provider's list cannot be read: the model in use, named. */
export const fallbackChoices = (providerId: string, model: string): ModelChoices => ({ providerId, current: model, models: [{ id: model, name: prettyModel(model) }], source: 'saved' });

/** A provider's `providers.models` answer (a list of ids, or `{models, source}`) as the rows of its switcher; anything else is the fallback. */
/** FIX-MENU: main's answer to `composer-models` ({ models: rows | ids, source }) as the list the menu draws; undefined when it holds no model (the saved one stays). The answer is an OBJECT: handing normaliseChoices the bare rows made it read them as a list of ids and keep the saved model only (the New Tab box listed one model). */
export function listFromMain(providerId: string, model: string, answer: unknown): ModelChoices | undefined {
  const rows = answer && typeof answer === 'object' ? (answer as { models?: unknown }).models : undefined;
  if (!Array.isArray(rows) || rows.length === 0) return undefined;
  return rows.every(row => typeof row === 'string') ? normaliseChoices(providerId, model, rows) : normaliseChoices(providerId, model, answer);
}

export function normaliseChoices(providerId: string, model: string, raw: unknown): ModelChoices {
  if (Array.isArray(raw)) {
    const ids = [model, ...raw.filter((x): x is string => typeof x === 'string')].filter((m, i, all) => m && all.indexOf(m) === i);
    return { providerId, current: model, models: oneRowPerModel(ids.map(id => ({ id, name: prettyModel(id) })), model), source: 'live' };
  }
  const r = raw as Partial<ModelChoices> | undefined;
  if (!r || !Array.isArray(r.models)) return fallbackChoices(providerId, model);
  const models = r.models.filter((m): m is ModelChoice => !!m && typeof m.id === 'string' && !!m.id).map(m => ({ id: m.id, name: typeof m.name === 'string' && m.name && !looksRaw(m.name) ? m.name : prettyModel(m.id), ...readEfforts(m) }));
  if (!models.some(m => m.id === model) && model) models.unshift({ id: model, name: prettyModel(model) });
  return { providerId, current: model, models: oneRowPerModel(models, model), source: r.source ?? 'live' };
}
