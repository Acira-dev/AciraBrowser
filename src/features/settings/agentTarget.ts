// SPDX-License-Identifier: AGPL-3.0-only
/* 99 SETP-4: the row of an Acira page a Settings search result named, kept WITH the page it is on. The pick sets both at once; the row goes only when the
 * person moves to ANOTHER page, so coming back by hand does not scroll (25 Dec: emptying it on every change of page also emptied it on the change the pick
 * itself made: the slot told main the row and, a moment later, no row, and the agent view never heard where to go). */
import { useCallback, useEffect, useRef, useState } from 'react';

export interface AgentTarget { section: string; anchor: string }
export const NO_AGENT_TARGET: AgentTarget = Object.freeze({ section: '', anchor: '' });

/** The target after the page changed to `section`: kept while it is the target's own page, gone (and not back) once another page is shown. */
export function keepAgentTarget(target: AgentTarget, section: string): AgentTarget {
  return target.section === section ? target : NO_AGENT_TARGET;
}

/**
 * The row the Settings slot carries for the page `section` shows, and `pick` for a search result. The same result picked again (the person scrolled away
 * meanwhile) lets the row go for one frame and gives it back, so the slot reports it anew and the agent view lands on it again.
 */
export function useAgentTarget(section: string): { anchor: string; pick: (section: string, anchor: string) => void } {
  const [target, setTarget] = useState<AgentTarget>(NO_AGENT_TARGET);
  const now = useRef(target);
  now.current = target;
  const again = useRef<number | null>(null);
  useEffect(() => { setTarget((t) => keepAgentTarget(t, section)); }, [section]);
  useEffect(() => () => { if (again.current !== null) cancelAnimationFrame(again.current); }, []);
  const pick = useCallback((page: string, anchor: string) => {
    if (again.current !== null) { cancelAnimationFrame(again.current); again.current = null; }
    const next = { section: page, anchor };
    if (now.current.section === page && now.current.anchor === anchor) {
      setTarget(NO_AGENT_TARGET);
      again.current = requestAnimationFrame(() => { again.current = null; setTarget(next); });
      return;
    }
    setTarget(next);
  }, []);
  return { anchor: target.section === section ? target.anchor : '', pick };
}
