import { useEffect, useState } from 'react';
import { t, useT } from '../../../i18n';
import { feedbackAct, useFeedbackView, type FeedbackNote, type FeedbackReport } from '../../../runtime/feedback';
import { noteLines, rankLine } from '../../feedback/words';
import type { BandCard, BandContext } from './types';

/** The notes the banner tells, oldest first: an accepted report (its points, the founders' words) and a shipped one. A friend who joined has its own bubble (the profile picture's tip), so it is not here. */
export const bannerNotes = (notes: FeedbackNote[]): FeedbackNote[] => notes.filter((note) => note.kind === 'accepted' || note.kind === 'shipped');

/** The card's words for one note, in the person's language except the founders' own message, which is shown as written (plain text, never markup or a link). Pure: tests/accepted-banner.test.ts. */
export function bannerWords(note: FeedbackNote, reports: FeedbackReport[]): { title: string; badge: string; body: string; detail: string } {
  if (note.kind === 'shipped') {
    const idea = reports.find((item) => item.id === note.reportId)?.kind === 'idea';
    return { title: t(idea ? 'feedback.banner.shippedIdea' : 'feedback.banner.shippedBug'), badge: '', body: noteLines(note, reports)[0] ?? '', detail: '' };
  }
  return {
    title: t('feedback.banner.accepted'),
    badge: note.points ? t('feedback.note.points', { count: note.points }) : '',
    body: noteLines(note, reports)[0] ?? '',               // the founders' message, else "We're acting on your report. Thank you."
    detail: note.rank ? rankLine(note.rank) : '',          // "You are now a Trusted Contributor" (main leaves it only when it is true for this profile)
  };
}

/**
 * 14.9 (founder, 8 Dec): "show 'report accepted, +X points' on the new tab, not inside the profile menu". The band's second source (after the usage notice): one card per unseen note, oldest first, with the points and the
 * founders' message (or the default words), and the rank line when the acceptance reached one. Closing it marks the note seen (`feedback.note-seen`), so it never comes back; the next note follows. The release notes'
 * name question lives on the card of the note that asks it ("Want to be thanked in the release notes?", the name, Thank me / No, thanks). The page asks main for the record when it opens (`feedback.newtab`, at most every
 * 30 minutes), so an acceptance shows on the next new tab without the profile menu. Never in a private or Tor tab, never with contribution switched off (main's view has no notes then).
 */
export function useAcceptedNoteCard({ privateTab = false }: BandContext): BandCard | null {
  useT();
  const view = useFeedbackView(privateTab ? null : 'band');
  const [draft, setDraft] = useState({ id: '', name: '' });
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState(''), [thanked, setThanked] = useState(false);
  useEffect(() => { if (!privateTab) void feedbackAct({ type: 'feedback.newtab' }).catch(() => undefined); }, [privateTab]);
  if (privateTab || view.privateOrTor || view.off || view.key === 'none') return null;
  if (thanked) return { id: 'accepted-thanked', kind: 'accepted', style: 'default', title: '', body: '', actions: [], closeLabel: t('app.close'), onClose: () => setThanked(false), confirmation: { text: t('feedback.banner.thanked') } };
  const note = bannerNotes(view.notes)[0];
  if (!note) return null;
  const words = bannerWords(note, view.reports), name = draft.id === note.id ? draft.name : '';
  const answer = async (value: string | null) => {
    if (busy) return;
    setBusy(true); setProblem('');
    const result = await feedbackAct({ type: 'feedback.thanks', noteId: note.id, name: value }).catch(() => ({ ok: false }));
    setBusy(false);
    if (!result.ok) { setProblem(t('feedback.note.offline')); return; }
    setDraft({ id: '', name: '' });
    if (value) setThanked(true);
  };
  const ask = note.kind === 'accepted' && note.askName;
  return {
    id: `note:${note.id}`, kind: 'accepted', style: 'default', ...words, closeLabel: t('app.close'),
    onClose: () => { setProblem(''); void feedbackAct({ type: 'feedback.note-seen', id: note.id }).catch(() => undefined); },
    field: ask ? { label: t('feedback.note.thanks'), placeholder: t('feedback.note.thanks.name'), value: name, maxLength: 40, disabled: busy, onChange: (value) => setDraft({ id: note.id, name: value }), onSubmit: () => { if (name.trim()) void answer(name.trim()); } } : undefined,
    actions: ask ? [
      { id: 'thank', label: t('feedback.note.thanks.yes'), tone: 'primary', disabled: busy || !name.trim(), onClick: () => void answer(name.trim()) },
      { id: 'no', label: t('feedback.note.thanks.no'), disabled: busy, onClick: () => void answer(null) },
    ] : [],
    ...(problem ? { problem } : {}),
  };
}
