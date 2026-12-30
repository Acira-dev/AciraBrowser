/** The picker's words for the screenshot editor's page, which has no message catalogs: main sends the few it needs, in the person's language (desktop/shot-editor.cjs). The build puts this in the place of src/i18n. */
let words: Record<string, string> = {};
export const setWords = (next: Record<string, string>) => { words = next; };
export const t = (id: string, params: Record<string, unknown> = {}): string => (words[id] ?? id).replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
