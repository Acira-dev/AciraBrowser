// A catalog imported with `?agent` is the agent's part of it (src/i18n/agent/keys.json, scripts/agent-messages.mjs). The dev server and the tests give the whole catalog.
declare module '*.json?agent' {
  const messages: Record<string, string>;
  export default messages;
}
