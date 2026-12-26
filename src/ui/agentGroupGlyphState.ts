/** Round 101 (UI-8): the most urgent state of an agent tab group's chat, from the states main sends for the pages its run holds and its own chat tab (components/AgentGroupGlyph.tsx draws it): "needs you" wins, then
 *  "you have the tab", then the investigator checking, then Acira working, then a run that just ended (a check for the 4 s main keeps it); nothing: the glyph is the still mark. Pure, so it is tested. */
export type GroupGlyphState = 'needs' | 'control' | 'checking' | 'working' | 'done';
export function glyphState(states: readonly string[]): GroupGlyphState | undefined {
  return states.includes('needs') ? 'needs' : states.includes('control') ? 'control' : states.includes('checking') ? 'checking' : states.includes('working') ? 'working' : states.includes('done') ? 'done' : undefined;
}
