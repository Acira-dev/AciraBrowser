/**
 * A menu's row opens a form that stands in a box of its own, far from the menu's (the new-workspace and edit-workspace form, a new tab group's editor, Customize toolbar, the icon picker). The form's height is known only once the page has measured it, so until then the sheet keeps the menu
 * exactly as it is and lays the form out unseen (components/SheetPopupSurface.tsx); then the sheet is handed the form together with its measured box, and the popup-to-popup morph runs straight to it.
 * 14.6: the sheet used to take the form in at once and morph toward a guessed box (the height of the form opened last, turning back on the way: Rename… grew toward 616 px and came back to 378).
 */
const ownBoxScene = (sceneKey: string) => /:(?:workspace-edit|group-context|customize-toolbar|tab-icon)$/.test(sceneKey);
/** A toast, the zoom figure and a group's preview are no panel to hand over from. */
const passive = (sceneKey: string) => /:(?:toast|zoom|group-preview)$/.test(sceneKey);
/** How long the menu is kept for the form's measured box (a healthy measure takes a few tens of milliseconds). Past it the form takes over with the box it has. */
export const handoverWaitMs = 200;
/**
 * A row that asks for such a form says so as it is picked. From then on the sheet keeps its menu as it was picked, even where the pick itself changes what the menu would draw before the form arrives (New tab group makes the
 * group first, and the tab menu of a grouped tab has one row more), and no second row of it can be picked (asking twice closes the form again).
 */
export const handoverPickedEvent = 'acira-popup-handover';
export const announceHandover = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(handoverPickedEvent)); };
/** How long a picked menu waits for the form to be asked for. Past it, nothing is coming and the menu is itself again. */
export const pickedWaitMs = 600;
/** Whether the sheet, showing `shown`, keeps showing it although `next` has arrived with a box that is still a guess. */
export function keepsMenu(shown: string, next: string, nextBoxIsGuess: boolean): boolean {
  return shown !== next && ownBoxScene(next) && !passive(shown) && nextBoxIsGuess;
}
