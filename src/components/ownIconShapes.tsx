import type { ReactNode } from 'react';
import { parseOwnIcon } from '../runtime/ownIcon';
import { EditorShape, type EditorIconName } from './EditorGlyph';

/**
 * 15.1: the drawings a person can put on a pinned tab or a Favorite (features/tabIcon/TabIconPicker.tsx), eight rows of eight in the order they are shown. Most are the app's own 16 px family (EditorGlyph.tsx);
 * the rest are drawn here in the same hand: one 1.05 line, round ends, 16 px grid. The id is what is saved (runtime/ownIcon.ts): never rename one. The words are the English ones the search finds in every language; the name a screen reader says and the words of the person's language are in the catalogues (tabicon.i.<id>, features/tabIcon/iconWords.ts).
 */
const line = (body: ReactNode) => <g style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 1.05, strokeLinecap: 'round', strokeLinejoin: 'round' }}>{body}</g>;
type Drawing = readonly [id: string, words: string, shape: EditorIconName | ReactNode];

const DRAWINGS: readonly Drawing[] = [
  ['star', 'star favorite rating', 'Star'],
  ['heart', 'heart love like health', line(<path d="M8 13.5 2.95 8.55a3.1 3.1 0 0 1 0-4.4 3.12 3.12 0 0 1 4.4 0L8 4.8l.65-.65a3.12 3.12 0 0 1 4.4 0 3.1 3.1 0 0 1 0 4.4Z" />)],
  ['bookmark', 'bookmark saved read later', 'Bookmark'],
  ['flag', 'flag goal important', line(<path d="M3.5 14.25V2.75h8.4c.5 0 .8.56.52.98L10.75 6.25l1.67 2.52c.28.42-.02.98-.52.98H3.5" />)],
  ['bolt', 'lightning bolt fast energy power', 'Zap'],
  ['sparkles', 'sparkles magic new ai', 'Sparkles'],
  ['bell', 'bell alert reminder notification', 'Bell'],
  ['check', 'check mark done task todo', 'SquareCheck'],

  ['home', 'house home', 'House'],
  ['globe', 'globe world web internet', 'Globe2'],
  ['pin', 'map pin place location address', line(<><path d="M8 14.25c3-2.85 4.6-5.1 4.6-7.4a4.6 4.6 0 0 0-9.2 0c0 2.3 1.6 4.55 4.6 7.4Z" /><circle cx="8" cy="6.8" r="1.7" /></>)],
  ['plane', 'airplane plane travel flight trip', line(<path d="M6.75 9.25 1.9 7.3l1.05-1.05 5 .75 2.8-2.8c.8-.8 2-1.05 2.4-.65s.15 1.6-.65 2.4L9.7 8.75l.75 5L9.4 14.8 7.45 9.95 5.2 12.2l.15 1.45-.85.85-.9-1.85-1.85-.9.85-.85L4.05 11Z" transform="translate(.35 -.6)" />)],
  ['car', 'car drive road', line(<><path d="M2.9 7.75 4 4.55c.22-.63.8-1.05 1.47-1.05h5.06c.67 0 1.25.42 1.47 1.05l1.1 3.2" /><path d="M2 9.25a1.5 1.5 0 0 1 1.5-1.5h9a1.5 1.5 0 0 1 1.5 1.5V12H2ZM3.75 12v1.25M12.25 12v1.25M4.6 9.9h.01M11.4 9.9h.01" /></>)],
  ['coffee', 'coffee cup tea break cafe', line(<path d="M2.75 6.5h8.5v4.25a2.75 2.75 0 0 1-2.75 2.75h-3a2.75 2.75 0 0 1-2.75-2.75ZM11.25 7.5h.75a1.75 1.75 0 0 1 0 3.5h-.75M5.5 2.5v1.75M8.5 2.5v1.75" />)],
  ['bag', 'shopping bag shop store', line(<path d="M3.45 5.25h9.1l.75 7.3a1.2 1.2 0 0 1-1.2 1.3H3.9a1.2 1.2 0 0 1-1.2-1.3ZM5.6 7.25V4.6a2.4 2.4 0 0 1 4.8 0v2.65" />)],
  ['card', 'credit card bank money pay', line(<><rect x="1.75" y="3.25" width="12.5" height="9.5" rx="2" /><path d="M1.75 6.4h12.5M4.4 10h2.1" /></>)],

  ['mail', 'mail email letter envelope', 'Mail'],
  ['chat', 'chat message bubble talk', 'MessageSquare'],
  ['phone', 'phone call', line(<path d="M5.5 2.5 3.95 2.4c-.9-.05-1.65.7-1.6 1.6a10.15 10.15 0 0 0 9.65 9.65c.9.05 1.65-.7 1.6-1.6l-.1-1.55a1 1 0 0 0-.73-.9l-1.9-.52a1 1 0 0 0-.99.27l-.68.72a8.6 8.6 0 0 1-3.27-3.27l.72-.68a1 1 0 0 0 .27-.99L6.4 3.23a1 1 0 0 0-.9-.73Z" />)],
  ['people', 'people team group friends', 'Users'],
  ['person', 'person profile account me', 'UserRound'],
  ['video', 'video camera meeting call', 'Video'],
  ['mic', 'microphone podcast voice record', 'Mic'],
  ['send', 'send paper plane', 'Send'],

  ['calendar', 'calendar date day plan', 'CalendarDays'],
  ['clock', 'clock time hour', 'Clock3'],
  ['file', 'file document page notes', 'FileText'],
  ['folder', 'folder files', 'Folder'],
  ['inbox', 'inbox tray', 'Inbox'],
  ['pen', 'pen write edit note', 'PenLine'],
  ['table', 'table sheet spreadsheet', 'Table2'],
  ['chart', 'chart graph stats analytics money', line(<path d="M2.25 2.5v9.25c0 .97.78 1.75 1.75 1.75h9.75M5 9.75 7.4 7.1l2.1 2.05 3.75-4.4" />)],

  ['code', 'code developer programming', 'Code2'],
  ['terminal', 'terminal console command', 'Terminal'],
  ['database', 'database data storage', 'Database'],
  ['flow', 'workflow diagram steps', 'Workflow'],
  ['monitor', 'monitor screen computer desktop', 'Monitor'],
  ['package', 'package box delivery', 'Package'],
  ['lock', 'lock private secure', 'LockKeyhole'],
  ['key', 'key password', 'KeyRound'],

  ['music', 'music note song', line(<><circle cx="4.5" cy="12" r="1.85" /><circle cx="11.4" cy="10.6" r="1.85" /><path d="M6.35 12V4.35l6.9-1.6v7.85M6.35 7.1l6.9-1.6" /></>)],
  ['headphones', 'headphones listen audio', line(<path d="M2.4 10.75V8a5.6 5.6 0 0 1 11.2 0v2.75M2.4 9.6h1.45c.5 0 .9.4.9.9v2.35c0 .5-.4.9-.9.9H3.3a.9.9 0 0 1-.9-.9ZM13.6 9.6h-1.45c-.5 0-.9.4-.9.9v2.35c0 .5.4.9.9.9h.55a.9.9 0 0 0 .9-.9Z" />)],
  ['play', 'play watch movie', 'Play'],
  ['camera', 'camera photo', line(<><path d="M2 6.25c0-.83.67-1.5 1.5-1.5h1.35l.9-1.45a1 1 0 0 1 .85-.47h2.8a1 1 0 0 1 .85.47l.9 1.45h1.35c.83 0 1.5.67 1.5 1.5v5.25c0 .83-.67 1.5-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5Z" /><circle cx="8" cy="8.65" r="2.3" /></>)],
  ['image', 'image picture gallery photo', line(<><rect x="2" y="2.5" width="12" height="11" rx="2" /><circle cx="5.5" cy="6" r="1.1" /><path d="m2.4 12 3.3-3a1 1 0 0 1 1.35 0L8.5 10.3l2-2a1 1 0 0 1 1.42 0L14 10.4" /></>)],
  ['palette', 'palette color design art', 'Palette'],
  ['game', 'game controller play gamepad', line(<path d="M5 4.25h6a3.2 3.2 0 0 1 3.16 2.7l.52 3.3a1.87 1.87 0 0 1-3.28 1.5L10.1 10.2H5.9l-1.3 1.55a1.87 1.87 0 0 1-3.28-1.5l.52-3.3A3.2 3.2 0 0 1 5 4.25ZM5.35 6.2v2M4.35 7.2h2M10.4 6.6h.01M11.65 7.85h.01" />)],
  ['book', 'book read library', 'BookOpen'],

  ['school', 'school graduation cap study learn university', line(<path d="M8 3.1 1.5 6.3 8 9.5l6.5-3.2ZM4.1 7.6v3.15c0 .95 1.75 1.95 3.9 1.95s3.9-1 3.9-1.95V7.6M14.5 6.3v3.85" />)],
  ['idea', 'light bulb idea lamp', line(<path d="M6.05 11.25c0-1.1-.5-1.6-1.1-2.3a4.05 4.05 0 1 1 6.1 0c-.6.7-1.1 1.2-1.1 2.3ZM6.5 13.75h3" />)],
  ['flask', 'flask lab science test', 'FlaskConical'],
  ['gift', 'gift present birthday', line(<path d="M2.25 5.5h11.5v2.75H2.25ZM3.25 8.25v4.25c0 .55.45 1 1 1h7.5c.55 0 1-.45 1-1V8.25M8 5.5v8M8 5.5C7.45 3.45 6.5 2.35 5.4 2.35a1.58 1.58 0 0 0 0 3.15M8 5.5c.55-2.05 1.5-3.15 2.6-3.15a1.58 1.58 0 0 1 0 3.15" />)],
  ['sun', 'sun day weather light', 'Sun'],
  ['moon', 'moon night dark sleep', 'Moon'],
  ['cloud', 'cloud weather storage', line(<path d="M4.75 12.75a3.05 3.05 0 0 1-.4-6.07 3.95 3.95 0 0 1 7.6 1.03 2.55 2.55 0 0 1-.4 5.04Z" />)],
  ['leaf', 'leaf nature plant green', line(<path d="M3.6 12.4C1.7 7.3 5.5 2.9 13.25 2.75c.6 6.9-3.3 11.6-8.35 10.2M2.5 14c1.3-3.3 3.5-5.7 6.6-7.2" />)],

  ['smile', 'smile face happy', 'Smiley'],
  ['link', 'link chain address', 'Link2'],
  ['search', 'search magnifier find', 'Search'],
  ['settings', 'settings gear tools', 'Settings2'],
  ['shield', 'shield security safe', 'Shield'],
  ['layers', 'layers stack design', 'Layers3'],
  ['mobile', 'smartphone mobile phone app', 'Smartphone'],
  ['pulse', 'pulse activity health heart rate', 'Activity'],
];

export const OWN_DRAWINGS: readonly { id: string; words: string }[] = DRAWINGS.map(([id, words]) => ({ id, words }));
const byId = new Map(DRAWINGS.map(([id, , shape]) => [id, shape]));
/** Whether this version has the drawing: a newer version may have saved one it does not. */
export const hasDrawing = (id: string): boolean => byId.has(id);
export function OwnDrawing({ id }: { id: string }) {
  const shape = byId.get(id);
  return typeof shape === 'string' ? <EditorShape name={shape as EditorIconName} /> : <>{shape}</>;
}

/** Whether this value can be drawn here (a drawing saved by a newer version cannot: the site's icon stands there instead). */
export function drawsOwnIcon(value: string | undefined): value is string {
  const icon = value ? parseOwnIcon(value) : null;
  return !!icon && (icon.kind === 'text' || hasDrawing(icon.value));
}
