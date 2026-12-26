// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-ACP: how a coding agent's models are NAMED for the person. The agent says what it offers (BrowserOS reads it the same way: the session's `model` option or
// `models.availableModels`); this only turns what it reported into proper words. It never adds a model the agent did not report.
//
// Claude Code's adapter reports aliases: `default` ("Default (recommended)", described "Opus 4.7 with 1M context · Most capable for complex work"), `sonnet` ("Sonnet 4.6")
// and `haiku`; on some accounts an alias arrives with no name of its own (the menu showed a bare "sonnet"). The agent's own one-line description says what an alias
// resolves to, so "Default (recommended)" reads "Default · Opus 4.7" and "sonnet" reads "Sonnet 4.6" (or "Sonnet" when the agent says nothing more).

export interface ReportedModel {
  id: string
  name: string
  /** The agent's own description of the model, when it gave one. */
  description?: string
}

/** What a description says the model is: its leading "Opus 4.7" / "Sonnet 4.6" / "Haiku 4.5" (the words before the first " with ", " · " or ","). */
function resolvedFrom(description: string | undefined): string | undefined {
  const m = /^\s*([A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)? \d+(?:\.\d+)*)(?=\s|$|·|,|\()/.exec(description ?? '')
  return m?.[1]
}

const titleCase = (id: string): string => id.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()).trim()

/** The person-facing name of one reported model. */
export function reportedModelName(m: ReportedModel): string {
  const name = (m.name ?? '').trim()
  const resolved = resolvedFrom(m.description)
  // "Default (recommended)" / "Default": say what the default is
  if (/^default\b/i.test(name) || /^default$/i.test(m.id)) return resolved ? `Default · ${resolved}` : 'Default'
  // an alias with no name of its own ("sonnet"): its description names the version, else the alias in capitals
  if (!name || name.toLowerCase() === m.id.toLowerCase()) {
    const t = titleCase(m.id)
    return resolved && resolved.toLowerCase().startsWith(t.toLowerCase()) ? resolved : t
  }
  return name
}

/**
 * The agent's list with proper names, the model it runs on now always among them (the agent reported it as its current one), nothing else added. Idempotent: a list that
 * was named already comes back unchanged.
 */
export function presentModels<T extends ReportedModel>(models: readonly T[], current?: string): T[] {
  const out = models.map((m) => ({ ...m, name: reportedModelName(m) }))
  if (current && !out.some((m) => m.id === current)) out.push({ id: current, name: reportedModelName({ id: current, name: current }) } as T)
  return out
}

/** The name of `id` in a list (the agent's current model when `id` is undefined), or undefined when the list does not know it. */
export function nameInList(models: readonly ReportedModel[] | undefined, id: string | undefined): string | undefined {
  if (!models || !id) return undefined
  const m = models.find((x) => x.id === id)
  return m ? reportedModelName(m) : undefined
}
