/**
 * Acira's own color picker (components/AuraColourPicker.tsx, the one of the look settings) for the screenshot editor (15.1). The editor's page is not part of the interface, so the same component and its own
 * style sheet are built into one script for it: desktop/shot-picker.js (scripts/desktop-bundle.mjs bundleShotPicker). The page reads that script the first time the person opens the picker, never before.
 */
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { AuraColourPicker } from '../components/AuraColourPicker';
import { setWords } from './words';

export interface ShotPickerOptions { words: Record<string, string>; initial?: string; title: string; addLabel: string; onPreview: (hex: string) => void; onAdd: (hex: string) => void; onCancel: () => void }
/** Draws the picker in `box`; what comes back takes it out again. */
function open(box: HTMLElement, { words, ...rest }: ShotPickerOptions): () => void {
  setWords(words); const root = createRoot(box);
  flushSync(() => root.render(<AuraColourPicker {...rest} />));
  return () => root.unmount();
}
(globalThis as unknown as { ShotPicker: { open: typeof open } }).ShotPicker = { open };
