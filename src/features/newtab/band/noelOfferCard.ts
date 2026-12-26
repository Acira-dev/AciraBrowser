import { useEffect, useRef, useState } from 'react';
import { t, useT } from '../../../i18n';
import { OFFER_KEY, offerDue, readAnswer, writeAnswer } from '../../../season/noelOffer';
import type { BandCard, BandContext } from './types';
import { noelSnowChoices } from '../../../season/noelSettings';
import { isLinux } from '../../../ui/platform';
import { warmFrost } from '../../../season/NoelRoot';
import { useOffersWait } from '../../onboarding/firstSheet';

type Snow = 'sidebar' | 'window' | 'off';
/**
 * Noël's offer as the band's third source (band/types.ts): after the usage notice and the billboard, so it never pushes either away. A deep wine red, the Noël snowflake.
 * Two steps in the one card (founder, 11 Dec):
 *  - ask: the season's line, the title and the words, then "Turn it on" and "Not now" (no snowfall choice: one row shorter).
 *  - choose: "Turn it on" switches Noël on at once with snowfall In the sidebar, the default; the card stays and its row of buttons changes, in place, into the snowfall choice
 *    (In the sidebar | Over the whole window | No snowfall; Linux keeps its two, D196) and a quiet "Done". A pick applies live. "Done" or the X closes it.
 * Only "Turn it on" and a snowfall pick change anything; "Not now" and the X answer it for this season (season/noelOffer.ts). The card keeps one id through both steps, so the band
 * never plays its exit and entrance between them: only the row changes (`row`, NoticeBand.tsx).
 * After setup it waits, unanswered, until "Make it yours" is closed (onboarding/firstSheet.ts): one card at a time.
 */
export function useNoelOfferCard({ dispatch, noelOn }: BandContext): BandCard | null {
  useT();
  const wait = useOffersWait();
  const [answered, setAnswered] = useState(readAnswer);
  const [choosing, setChoosing] = useState(false);
  const [snow, setSnow] = useState<Snow>('sidebar');
  useEffect(() => { const sync = () => setAnswered(readAnswer()); window.addEventListener(OFFER_KEY, sync); window.addEventListener('storage', sync); return () => { window.removeEventListener(OFFER_KEY, sync); window.removeEventListener('storage', sync); }; }, []);
  // turned off again from elsewhere (Settings) while the choice is shown: the choice has nothing left to set. Only once Noël has been seen on: "Turn it on" reaches main and comes
  // back a moment later, and the renders in between still say off (found in the real app, 11 Dec: the card closed itself)
  const seenOn = useRef(false);
  if (choosing && noelOn === true) seenOn.current = true;
  useEffect(() => { if (choosing && seenOn.current && noelOn === false) setChoosing(false); }, [choosing, noelOn]);
  const now = new Date(), due = !choosing && !wait && offerDue(now, noelOn === true, answered);
  // while the offer is on screen, Noël's frost is painted ahead in an idle moment, so "Turn it on" does not paint it in the frames of the card's change (NoelRoot.tsx warmFrost)
  useEffect(() => { if (due) warmFrost(document.querySelector('.app')?.getAttribute('data-theme') === 'dark'); }, [due]);
  if (!choosing && !due) return null;
  const answer = () => { writeAnswer(new Date()); setAnswered(readAnswer()); };
  const base = { id: 'noel-offer', kind: 'noel' as const, style: 'noel' as const, eyebrow: t('noeloffer.eyebrow'), title: t('noeloffer.title'), body: t('noeloffer.body'), closeLabel: t('app.close') };
  if (choosing) {
    const close = () => setChoosing(false);
    return {
      ...base, row: 'choose', onClose: close,
      choice: { label: t('noelsettings.snow'), value: snow, onChange: value => { setSnow(value as Snow); dispatch({ type: 'settings.update', patch: { noelSnow: value as Snow } }); }, options: [{ id: 'sidebar', label: t('noelsettings.snowSidebar') }, { id: 'window', label: t('noelsettings.snowWindow') }, { id: 'off', label: t('noelsettings.snowOff') }].filter(o => noelSnowChoices(isLinux()).includes(o.id as Snow)) },
      actions: [{ id: 'done', label: t('profiles.done'), onClick: close }],
    };
  }
  return {
    ...base, row: 'ask', onClose: answer,
    actions: [
      { id: 'on', label: t('noeloffer.turnOn'), tone: 'primary', onClick: () => { setSnow('sidebar'); seenOn.current = false; setChoosing(true); answer(); dispatch({ type: 'settings.update', patch: { noelOn: true, noelSnow: 'sidebar' } }); } },
      { id: 'later', label: t('noeloffer.notNow'), onClick: answer },
    ],
  };
}
