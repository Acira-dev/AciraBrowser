// SPDX-License-Identifier: AGPL-3.0-only
// Design audit A3-03, the front page: when the AI in use (the one a new chat starts with) is a plan whose sign-in ran out, "Your AI" must not look connected. It says what the Model page says
// ("Sign-in expired. Sign in again.", the same message) with one key, "Sign in", and the press leads to the Model page, where that plan's own sign-in starts. Only the AI in use counts: an
// expired one that is merely listed shows in the picker's own "Signed out" line, as before.
import { t } from '../../i18n';
import type { MenuOther } from './menu';

export const MODEL_PAGE = 'Model'; // i18n-ignore: section key (aciraSettings.model)

export function expiredSignIn(others: readonly MenuOther[], open: (label: string) => void): { words: string; action: string; onSignIn(): void } | undefined {
  const inUse = others.find(o => o.current);
  if (!inUse || inUse.state !== 'signedout') return undefined;
  return { words: t('connect.plan.expired'), action: t('pn.ac.signIn'), onSignIn: () => open(MODEL_PAGE) };
}
