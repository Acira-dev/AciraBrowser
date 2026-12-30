import { runtime } from '../runtime/client';
import { closeSoon, tabPlace } from './closeSoon';

/** All open tabs as pictures: tells main where the picture that was just chosen stands, right before its tab is selected, so that it can grow into the page from there (desktop/tab-travel.cjs, 15.1). Nothing waits for it. */
export function tellPick(id: string): void {
  const picture = document.querySelector<HTMLElement>(`.tab-picture-open[data-tab-id="${CSS.escape(id)}"] .tab-picture-page`), box = picture?.getBoundingClientRect();
  if (!box || box.width < 24 || box.height < 16) return;
  void Promise.resolve(runtime.browserCommand({ type: 'tab-pick', tabId: id, anchor: { x: box.left, y: box.top, width: box.width, height: box.height } })).catch(() => {});
}

if (typeof document !== 'undefined') document.addEventListener('pointerdown', event => { const id = closeSoon(event); if (id) void Promise.resolve(runtime.browserCommand({ type: 'tab-close-soon', tabId: id, anchor: location.search.includes('view=overlay') ? undefined : tabPlace(id) })).catch(() => {}); }, true);
