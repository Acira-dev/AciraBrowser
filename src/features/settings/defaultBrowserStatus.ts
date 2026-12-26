import type { DefaultBrowserStatus } from '../../services/accounts/setup-types';

/**
 * The row's status after asking again (the window got focus: the person may have chosen Acira in Windows' Default apps meanwhile).
 * The answer to a plain status question never says "requested", so while the browser is still not the default the earlier "requested" is kept:
 * the row goes on telling the person to choose Acira there. Once it is the default, the row says so and the request is over.
 */
export function refreshedStatus(previous: DefaultBrowserStatus | undefined, next: DefaultBrowserStatus | undefined): DefaultBrowserStatus | undefined {
  if (!next) return previous;
  if (next.isDefault || !previous?.requested) return next;
  return { ...next, requested: true };
}

export type DefaultBrowserDetailKind = 'isDefault' | 'error' | 'requested' | 'requestedMac' | 'note' | 'notDefault';
/**
 * Which words go under "Default browser", in the order of what is known: a default is a default (a leftover error from an earlier try never hides it);
 * then an error of this try; then "choose Acira in Settings" only while the status is known (when Windows gave no answer the row says that instead of
 * telling the person to finish a step it cannot see); then the status note.
 */
export function defaultBrowserDetailKind({ status, error, mac }: { status: DefaultBrowserStatus; error: string; mac: boolean }): DefaultBrowserDetailKind {
  if (status.isDefault) return 'isDefault';
  if (error) return 'error';
  if (status.requested && status.statusKnown !== false) return mac ? 'requestedMac' : 'requested';
  return status.note ? 'note' : 'notDefault';
}
