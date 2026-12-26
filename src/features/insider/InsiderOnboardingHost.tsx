import { useEffect } from 'react';
import { insiderCall, useFeedbackView } from '../../runtime/feedback';
import { runtime } from '../../runtime/client';
import type { BrowserSnapshot } from '../../runtime/types';
import { NEW_TAB_URL } from '../../runtime/newTabPage';
import { NOTES_WAIT_ATTEMPTS, openKindNow } from './welcomeRun';

/**
 * 14.9 (founder, 8 Dec): when the Insider onboarding (InsiderOnboarding.tsx) may show in this window. The welcome host's rules (WelcomeHost.tsx, welcomeRun.ts): one window only (main's claim,
 * `insider.onboard-claim`), never over "What's new" (it waits while that pop-up is showing or still to come, as the reveal does), never over another pop-up, never in a private or Tor window (main owes nothing
 * there), never while first-run setup or a sign-in is up (`hold`), and after the one-time Beta 14 welcome and the seal-and-card reveal when those are owed (they go first). It comes at a calm moment: a visible window
 * whose tab is the new tab page, a moment after it settled, never over a website someone is reading. It counts as seen only when the person ends it (InsiderOnboarding.tsx).
 */
export function InsiderOnboardingHost({ state, hold = false, open = false, onOpen }: { state: BrowserSnapshot; hold?: boolean; open?: boolean; onOpen: () => void }) {
  const params = new URLSearchParams(location.search), isWindow = !params.get('view') && params.get('window') !== 'compact';
  const view = useFeedbackView(isWindow ? 'onboard-host' : null);
  const owed = isWindow && !hold && !open && view.insider.onboard.owed && !view.insider.welcome.owed && !view.insider.reveal;
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  const calm = Boolean(tab && tab.url === NEW_TAB_URL && !(tab as { privacy?: string }).privacy);   // Acira's own new tab page (an extension's page in its place counts too: it is the new tab)
  useEffect(() => {
    if (!owed || !calm) return;
    let stopped = false, busy = false, notesWaited = 0;
    const attempt = async () => {
      if (stopped || busy || document.visibilityState !== 'visible' || openKindNow() !== null) return;
      busy = true;
      try {
        // "What's new" first: on the first start after an update its pop-up opens by itself; wait for it (a few attempts at most: a layout whose toolbar is hidden may never open it)
        if (notesWaited < NOTES_WAIT_ATTEMPTS && await runtime.service({ type: 'update.status' }).then((answer) => Boolean(answer.update?.whatsNew?.notes)).catch(() => false)) { notesWaited++; return; }
        const answer = await insiderCall({ type: 'insider.onboard-claim' });
        if (!stopped && answer.claimed) { stopped = true; onOpen(); }
      } catch { /* asked again */ } finally { busy = false; }
    };
    const first = window.setTimeout(() => void attempt(), 1600), again = window.setInterval(() => void attempt(), 4000);
    document.addEventListener('visibilitychange', attempt);
    return () => { stopped = true; window.clearTimeout(first); window.clearInterval(again); document.removeEventListener('visibilitychange', attempt); };
  }, [owed, calm]);// eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
