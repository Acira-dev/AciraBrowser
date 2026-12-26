'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Premium pass (10 Dec): Acira has no AI of its own, so the words of the browser's own surfaces in the main process (the glow's pill and toast) name the AI the person connected ("Claude", "ChatGPT").
// The browser window knows it (src/features/agent-choice/useAgentChoice.ts defaultAiName) and tells main through the setup channel (panel.cjs `ai-name`); '' until it has, and the words keep Acira's own.
let name = '';
/** The short name of the AI a new chat starts with ('' = none connected or not yet told). */
const get = () => name;
const listeners = new Set();
const set = (value) => {
  const next = typeof value === 'string' ? value.replace(/[\r\n\u0000-\u001f]+/g, ' ').trim().slice(0, 60) : '';
  if (next === name) return name;
  name = next;
  for (const listener of listeners) { try { listener(name); } catch { /* a listener never stops the others */ } }
  return name;
};
/** The core writes its sentences with the AI named too (agent-core say.ts setSayAi): agent-main subscribes it here. */
const onChange = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
/** The catalog message `id` with the AI as its actor when the AI is known and the message has such a twin (id + "Ai", {ai}); the plain message otherwise. `tm` is desktop/tm.cjs's. */
const words = (tm, id, params) => {
  if (name) { try { const twin = id + 'Ai'; const text = tm(twin, { ...params, ai: name }); if (text && text !== twin) return text; } catch { /* the plain one */ } }
  return tm(id, params);
};
module.exports = { get, set, onChange, words };
