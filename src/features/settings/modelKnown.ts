// SPDX-License-Identifier: AGPL-3.0-only
// Design audit A3-04: whether an AI is connected is told by main once it knows (true = nothing connected, false = connected). While it is not known, Settings > Your AI draws neither
// "Connect your AI" nor "Model"; but a way in must always stand there: when main cannot read the agent's database and no agent runs, it never learns, so after this wait the page
// draws the Model row as it did before (the Model page itself says what is missing).
import { useEffect, useState } from 'react';

export const MODEL_UNKNOWN_WAIT_MS = 2000;

/** The state the page draws with: main's answer when it has one, otherwise "unknown" for the wait, then "connected" (the Model row). */
export const modelStateAfterWait = (noModel: boolean | undefined, waited: boolean): boolean | undefined => noModel ?? (waited ? false : undefined);

export function useModelKnown(noModel: boolean | undefined, waitMs = MODEL_UNKNOWN_WAIT_MS): boolean | undefined {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (noModel !== undefined) return;
    const timer = window.setTimeout(() => setWaited(true), waitMs);
    return () => window.clearTimeout(timer);
  }, [noModel, waitMs]);
  return modelStateAfterWait(noModel, waited);
}
