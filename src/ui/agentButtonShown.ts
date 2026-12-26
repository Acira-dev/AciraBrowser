import { useEffect, useState } from 'react';

/** Visual QA, 21 Nov: while a task ran, the address field showed a second animated set of the agent's lights a few hundred pixels from the toolbar button's: two identical moving marks in one row. One animated mark
 *  in the toolbar row at a time, the Agent button's. The address field keeps its presence button, its menu and its state words ("Review"), and draws the lights STILL (the mark; the accent for needs you) while the
 *  button is on the row; when the button is hidden (Settings > Acira > Behaviour, or the row's fit folded it away: `data-fit-hidden`) the address field's lights animate as they did. */

/** The toolbar's Agent button is on the row right now: present, not hidden by the setting (`data-hidden`), not folded away by the row's fit (no box). `root` is the document, or a stand-in in tests. */
export function agentButtonShown(root: Pick<ParentNode, 'querySelector'> | null | undefined = typeof document === 'undefined' ? null : document): boolean {
  const badge = root?.querySelector<HTMLElement>('.acira-agent-badge:not([data-hidden=true])');
  if (!badge) return false;
  const button = badge.closest<HTMLElement>('.icon-button') ?? badge;
  return button.getClientRects().length > 0 && !button.closest('[data-fit-hidden]');
}

/** Follows agentButtonShown: the fit and the setting change attributes on the row, the window changes size. */
export function useAgentButtonShown(): boolean {
  const [shown, setShown] = useState(() => agentButtonShown());
  useEffect(() => {
    let frame = 0;
    const read = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => setShown(agentButtonShown())); };
    read();
    const watch = new MutationObserver(read);
    watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-fit-hidden', 'data-hidden', 'data-agent-compact'] });
    window.addEventListener('resize', read);
    return () => { cancelAnimationFrame(frame); watch.disconnect(); window.removeEventListener('resize', read); };
  }, []);
  return shown;
}
