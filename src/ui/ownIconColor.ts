import type { OwnIconColor } from '../runtime/ownIcon';
import { tabGroupColor } from './theme';

/** The color of a drawing a person put on a pinned tab or a Favorite: the tab group colors, but a pink of its own. The groups' pink is a second red beside their red, and the picker shows the two next to each other. */
export const ownIconColor = (color: OwnIconColor): string => color === 'pink' ? 'var(--own-icon-pink,#ff7fc0)' : tabGroupColor(color);
