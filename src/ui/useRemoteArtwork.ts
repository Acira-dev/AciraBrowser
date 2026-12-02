import { useCallback, useEffect, useState } from 'react';
import { runtime } from '../runtime/client';
import type { CatalogArtwork } from './newTabPreferences';
import { catalogFromRemote } from './useKeptPictures';

/** One request per visible selection. The caller retains its decoded picture while this request loads or fails. */
/** `ahead`: this tab was opened just now and every new tab has a new picture, so the next one's is made ready after this one (desktop/artwork-remote.cjs). */
export function useRemoteArtwork(collection: string, seed: string, enabled: boolean, excludeId?: string, ahead = false) {
  const active = enabled && collection !== 'built-in';
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([collection, seed, active, excludeId, attempt]);
  const [answer, setAnswer] = useState<{ key: string; picture: CatalogArtwork | null; failed: boolean }>({ key: '', picture: null, failed: false });
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    runtime.service({ type: 'artwork.remote', collection, seed, ...(excludeId ? { excludeId } : {}), ...(ahead ? { ahead: true } : {}) }).then(result => {
      if (!alive) return;
      const picture = result.remoteArtwork;
      setAnswer({ key, failed: !picture, picture: picture ? catalogFromRemote(picture) : null });
    }).catch(() => { if (alive) setAnswer({ key, picture: null, failed: true }); });
    return () => { alive = false; };
  }, [collection, seed, active, excludeId, key]);
  // A new key is busy in the render that follows the click, before its effect starts. A stale answer is never a candidate.
  return { active, picture: active && answer.key === key ? answer.picture : null, loading: active && answer.key !== key, failed: active && answer.key === key && answer.failed, retry };
}
