/** The island and Privacy mode (15.1), in one place. While the window's `settings.privacyMode` is true, main says so for a shared screen too (desktop/privacy-mode.cjs `view`), nothing on the island that is somebody's
 *  own can be read: a sign-in code and who sent it, a song and its artwork, a tab's name and icon, a file's name, the name given to a timer. In the pill and in the card, in the window and at the top of the Mac's
 *  screen. Its faces wear `data-veiled` (IslandFaces.tsx), island.css hides the letters, and pointing at the words themselves in the open card shows them, as it does in a page. Nobody has to call anything. */
export const islandVeiled = (settings: object): boolean => (settings as { privacyMode?: boolean }).privacyMode === true;
