/** Which catalog message a piece of text was made from. A toast is often sent as text (`text: t('id', params)`); with its message
 *  id it is shown again in the next language (a language change reloads the interface, and main keeps the last toast to show it
 *  again). Messages without parameters are found in the catalog of the language in use; those with parameters are remembered as
 *  they are made, and only for a moment: a toast is sent in the same step as its text is made (a frame later at most), and those
 *  texts carry what a person browses (a page title, the selected text in a menu), which Acira does not keep, least of all from a
 *  private or Tor window. */
export type Said = { id: string; params?: Record<string, string | number> };
export type SaidClock = { now: () => number; later: (run: () => void, ms: number) => void };
const clockTime: SaidClock = { now: () => Date.now(), later: (run, ms) => { (setTimeout(run, ms) as { unref?: () => void }).unref?.(); } };

/** The messages Acira's agent added: its own name groups, and the few under groups the browser also uses whose words are the same as one of the browser's own. A text such
 *  a message shares with a browser message stays the browser message's, as it was before the agent's words existed (otherwise "Undo" and 139 more lost their id, and a toast
 *  kept its old language after a language change). */
const AGENT_GROUPS = /^(?:aciraSettings|acp|agent|agentSwitch|agentbox|al|ap|ax|bt|connect|ent|glow|mm|pc|perm|phone|pn|qn|rc|rec|rl|rm|rn|rp|rs|run|say|shields|tabmenu|ulim|us|vaultui)\./;
const AGENT_SHARED = new Set(['nt.boxGo', 'nt.boxTryAgain', 'nt.continue', 'nt.continueDone', 'nt.continueRunning', 'nt.modeAgent', 'nt.modeAsk', 'nt.modeSearch', 'setup.ai.connected', 'setup.ai.key.placeholder', 'setup.ai.keyTitle', 'setup.mode.legend', 'setup.skipForNow']);
export const isAgentMessage = (id: string): boolean => AGENT_GROUPS.test(id) || AGENT_SHARED.has(id);
/** 14.10: words that are never a toast's text: the Mac menu's titles and items and the names of file types in a file chooser. Their English is the same as
 *  some toasts' ("Undo", "Copy", "Back"), and a text two messages share gets no id, so they stay out of the lookup. 15.1: the screenshot editor's words too
 *  (its "Undo" is a key in its bar; the notice after a screenshot says its ids itself, desktop/shot-after.cjs). */
const NEVER_SAID = /^(?:macmenu|files|shots)\./;

/** Each text's one message id among `entries`, or null where two share it. */
function byText(entries: Iterable<readonly [string, string]>): Map<string, string | null> {
  const ids = new Map<string, string | null>();
  for (const [id, shown] of entries) ids.set(shown, ids.has(shown) && ids.get(shown) !== id ? null : id);
  return ids;
}

/** At most `limit` texts, each for `keepMs` (swept by a timer, so nothing stays once nothing new is made). */
export function createSaid(limit = 64, keepMs = 2000, clock: SaidClock = clockTime) {
  const made = new Map<string, Said & { at: number }>();
  let plain: { language: string; ids: Map<string, string | null> } | null = null, sweeping = false;
  const sweep = () => {
    sweeping = false;
    for (const [text, entry] of made) { if (clock.now() - entry.at < keepMs) break; made.delete(text); }
    if (made.size) { sweeping = true; clock.later(sweep, keepMs); }
  };
  return {
    /** What t() made from a message with parameters. */
    note(text: string, id: string, params: Record<string, string | number>) {
      made.delete(text); made.set(text, { id, params: { ...params }, at: clock.now() });
      if (made.size > limit) made.delete(made.keys().next().value!);
      if (!sweeping) { sweeping = true; clock.later(sweep, keepMs); }
    },
    /** `messages` lists the language's messages without parameters as [id, text], read once per language. A text two messages share
     *  gets no id: it could come back meaning the other one in the next language. */
    find(text: string, language: string, messages: () => Iterable<readonly [string, string]>): Said | undefined {
      const known = made.get(text);
      if (known && clock.now() - known.at < keepMs) return { id: known.id, params: known.params };
      if (plain?.language !== language) {
        const all = [...messages()].filter(([id]) => !NEVER_SAID.test(id));
        const ids = byText(all.filter(([id]) => !isAgentMessage(id)));
        for (const [shown, id] of byText(all.filter(([id]) => isAgentMessage(id)))) if (!ids.has(shown)) ids.set(shown, id);
        plain = { language, ids };
      }
      const id = plain.ids.get(text);
      return id ? { id } : undefined;
    },
    /** How many texts it holds now (tests). */
    held: () => made.size,
  };
}

/** Only parameters main takes (desktop/validation.cjs): a toast that would be refused for its id is sent as plain text, as before. */
const sendable = (said: Said) => !said.params || Object.keys(said.params).length <= 16 && Object.entries(said.params).every(([key, value]) =>
  /^\w{1,40}$/.test(key) && (typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && value.length <= 4096));

type ToastLike = { text: string; i18n?: Said; action?: { label: string; labelId?: string } };
/** A toast written as text, with the message ids of its text and its action's label when they came from the catalog. */
export function withMessageIds<T extends ToastLike>(toast: T, find: (text: string) => Said | undefined): T {
  const said = toast.i18n ? undefined : find(toast.text), label = toast.action && !toast.action.labelId ? find(toast.action.label) : undefined;
  return {
    ...toast,
    ...(said && sendable(said) ? { i18n: said } : {}),
    ...(toast.action && label && !label.params ? { action: { ...toast.action, labelId: label.id } } : {}),
  };
}
