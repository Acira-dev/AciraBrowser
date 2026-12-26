// Every platform puts its window buttons into the browser's own top row: no system title bar above it.
// Linux (14.7, members' report "it looks like a hamburger": the system's bar stacked above the tab strip and the toolbar) is frameless and
// Acira draws minimise, maximise and close itself, in the room the interface keeps for Windows' buttons (src/ui/windowCaption.ts
// `captionHost`, src/components/WindowCaption.tsx). Not Electron's caption overlay there: in Electron 45 on Linux setMinimizable and
// setMaximizable do nothing (native_window_views.cc), so a hidden overlay's buttons stay live over the page, the overlay's colour is
// forced opaque behind its glyphs (electron_frame_view_linux.cc UpdateButtonColors), and the desktop may put the buttons on the left
// (the leading container) where the interface keeps no room. Frameless keeps what the overlay would have had: the shadow and the
// resize edges (ElectronFrameViewLinux serves both), and the row's -webkit-app-region drags and double-click maximises. Square corners:
// Electron rounds only a BrowserWindow's own page view to the frame's radius (ElectronFrameViewLinux::Layout), never a BaseWindow's child
// views, so Acira's views would stand square inside a rounded frame.
function windowChrome(platform = process.platform) {
  return platform === 'win32'
    ? {titleBarStyle:'hidden', titleBarOverlay:{color:'#eef0f2',symbolColor:'#26282b',height:40}, autoHideMenuBar:true}
    : platform === 'darwin' ? {titleBarStyle:'hidden',trafficLightPosition:{x:12,y:12},autoHideMenuBar:false}
    : {frame:false, roundedCorners:false, autoHideMenuBar:true};
}

/** Who draws the window buttons: Windows' caption overlay, the Mac's traffic lights, or (Linux) Acira's interface. */
const captionHost = (platform = process.platform) => platform === 'win32' ? 'overlay' : platform === 'darwin' ? 'lights' : 'interface';

/** Can the desktop minimise a window? Not sway, Hyprland, niri or river (tiling Wayland desktops, known by the marks they set). Measured on sway with
 * Electron 45.2.1 (14.7, 29 Nov), in a bare window too: sway ignores the request, but the engine takes the window for minimised all the same, so it
 * stays on screen and takes no more clicks, Close included, until another window has had the focus. GNOME's compositor minimises and restores. */
function desktopHasMinimise(platform = process.platform, env = process.env) {
  if (platform !== 'linux') return true;
  if (env.SWAYSOCK || env.HYPRLAND_INSTANCE_SIGNATURE || env.NIRI_SOCKET) return false;
  return !String(env.XDG_CURRENT_DESKTOP || '').split(':').some(desktop => /^(sway|hyprland|niri|river)$/i.test(desktop));
}

/** The `window-state` event main sends the interface: fullscreen everywhere, and where the interface draws the buttons (Linux) whether the
 * window is maximised, so the middle button shows Restore, and, only where the desktop has no minimise, that there is none to offer.
 * `pointerFromEvents` (Wayland, pointer-point.cjs eventsMode): the views' own pointer events are all main knows of the pointer there, and over a
 * drag row of a frameless window the engine sends none and says the pointer left. The interface then lets no floating bar drag (window-caption.css),
 * or the bar went away as soon as the pointer travelled along it (found on real Linux, 14.7; with 14.6's system frame the rows did nothing). */
function windowStateEvent(window, platform = process.platform, env = process.env, pointerFromEvents = false) {
  const event = {type:'window-state', fullscreen:window.isFullScreen()};
  if (captionHost(platform) === 'interface') {
    event.maximized = window.isMaximized();
    if (!desktopHasMinimise(platform, env)) event.minimizable = false;
    if (pointerFromEvents) event.pointerFromEvents = true;
  }
  return event;
}

function updateCaption(window, caption, platform = process.platform) {
  const { background, hidden, ...overlay } = caption;
  if (platform === 'win32') window.setTitleBarOverlay(overlay);
  if (platform === 'darwin') {
    // Removing AppKit's buttons also removes their hit regions. Transparent
    // renderer chrome alone leaves a working close button over the website.
    // Visibility first: showing the buttons puts them back at AppKit's default
    // spot (9,9), so a position set before it was lost on leaving Seamless.
    window.setWindowButtonVisibility(!hidden);
    // Native controls do not scale with Chromium. Centre their 14pt frames in
    // the actual physical row, including the smallest interface scale.
    window.setWindowButtonPosition({x:12,y:Math.max(4,Math.round((caption.height-14)/2))});
  }
  window.setBackgroundColor(background || caption.color);
}

// Keep the existing Windows acrylic contract; macOS supplies its own sidebar
// material and lets AppKit follow the key window instead of forcing it active.
function windowMaterial({platform=process.platform,release,disabled=process.env.ACIRA_MATERIAL==='none',reducedTransparency=false}={}) {
  if (disabled) return 'none';
  if (platform==='win32') return require('./windows-version.cjs').windowMaterial({platform,release}).material;
  return platform==='darwin'&&!reducedTransparency ? 'vibrancy' : 'none';
}

/** `glass` (14.12, Settings › Appearance › Windows glass): the Windows 11 backdrop asked for at creation, acrylic unless Mica or Mica Alt
 *  ('mica', 'tabbed') was chosen on this computer (desktop/window-backdrop.cjs). */
function materialOptions(material,glass) {
  if (material==='acrylic') return {backgroundMaterial:require('./window-backdrop.cjs').windowGlass(glass)};
  if (material==='vibrancy') return {vibrancy:'sidebar',visualEffectState:'followWindow'};
  return {};
}

/** `report`: this build can send reports (desktop/browser-services/site-reports-config.cjs), so Help > Report a Problem… is offered. `t`: the catalog (tm.cjs):
 *  14.10: every title and item is in the interface language, the roles too (Electron labels them in English: "Hide Acira", "Bring All to Front", the whole Edit
 *  menu); a role keeps its work with its own label. main.cjs builds it again when the language changes. */
function macMenuTemplate(run,{report=false,t=(id,params)=>require('./tm.cjs').tm(id,params)}={}) {
  const command=(label,accelerator,action)=>({label,accelerator,click:(item,window,event)=>run(action,item,window,event)});
  // About and Hide name the app as Electron's own labels did (app.getName(): the build's product name); Quit keeps Acira, as it always said
  const role=(name,id,params)=>({role:name,label:t(id,params)}),app={app:'Acira'},named={app:(()=>{try{return require('electron').app.getName()||'Acira';}catch{return 'Acira';}})()};
  return [
    {label:'Acira',submenu:[role('about','macmenu.about',named),command(t('macmenu.settings'),'Command+,',{action:'settings'}),{type:'separator'},role('services','macmenu.services'),{type:'separator'},role('hide','macmenu.hide',named),role('hideOthers','macmenu.hideOthers'),role('unhide','macmenu.showAll'),{type:'separator'},command(t('macmenu.quit',app),'Command+Q',{action:'quit'})]}, // R4-36: Quit asks about unsaved work and several tabs first
    {label:t('macmenu.file'),submenu:[command(t('macmenu.newTab'),'Command+T',{action:'new-tab'}),command(t('macmenu.newWindow'),'Command+N',{action:'new-window'}),command(t('macmenu.newPrivateWindow'),'Command+Shift+N',{action:'private-window'}),...(bundledTorSupported()?[command(t('macmenu.newTorWindow'),'Command+Option+N',{action:'tor-window'})]:[]),command(t('macmenu.reopenClosedTab'),'Command+Shift+T',{action:'restore'}),command(t('macmenu.closeTab'),'Command+W',{action:'close-tab'}),command(t('macmenu.closeWindow'),'Command+Shift+W',{action:'close-window'}),{type:'separator'},command(t('macmenu.savePage'),'Command+S',{action:'save-page'}),command(t('macmenu.print'),'Command+P',{action:'print'}),command(t('macmenu.takeScreenshot'),'Command+Shift+7',{action:'screenshot'})]},
    // the items of Electron's editMenu role on a Mac (Substitutions and Speech included), each with its label
    {role:'editMenu',label:t('main.edit'),submenu:[role('undo','macmenu.undo'),role('redo','macmenu.redo'),{type:'separator'},role('cut','macmenu.cut'),role('copy','macmenu.copy'),role('paste','macmenu.paste'),role('pasteAndMatchStyle','macmenu.pasteAndMatchStyle'),role('delete','macmenu.delete'),role('selectAll','macmenu.selectAll'),{type:'separator'},{label:t('macmenu.substitutions'),submenu:[role('showSubstitutions','macmenu.showSubstitutions'),{type:'separator'},role('toggleSmartQuotes','macmenu.smartQuotes'),role('toggleSmartDashes','macmenu.smartDashes'),role('toggleTextReplacement','macmenu.textReplacement')]},{label:t('macmenu.speech'),submenu:[role('startSpeaking','macmenu.startSpeaking'),role('stopSpeaking','macmenu.stopSpeaking')]}]},
    {label:t('macmenu.view'),submenu:[command(t('macmenu.reload'),'Command+R',{action:'reload'}),command(t('macmenu.reloadWithoutCache'),'Command+Shift+R',{action:'hard-reload'}),{type:'separator'},command(t('macmenu.actualSize'),'Command+0',{action:'zoom',change:0}),command(t('macmenu.zoomIn'),'Command+Plus',{action:'zoom',change:1}),command(t('macmenu.zoomOut'),'Command+-',{action:'zoom',change:-1}),{type:'separator'},command(t('macmenu.yourTabs'),'Command+Shift+A',{action:'tabs'}),command(t('macmenu.focusView'),'Command+Shift+F',{action:'focus-mode'}),command(t('macmenu.bookmarksBar'),'Command+Shift+B',{action:'toggle-bookmarks'}),command(t('macmenu.enterFullScreen'),'Control+Command+F',{action:'fullscreen'})]},
    {label:t('macmenu.history'),submenu:[command(t('macmenu.back'),'Command+[',{action:'back'}),command(t('macmenu.forward'),'Command+]',{action:'forward'}),{type:'separator'},command(t('macmenu.showHistory'),'Command+Y',{action:'history'})]},
    {label:t('macmenu.bookmarks'),submenu:[command(t('macmenu.bookmarkThisPage'),'Command+D',{action:'bookmark'}),command(t('macmenu.showBookmarks'),'Command+Option+B',{action:'bookmarks'})]},
    {label:t('macmenu.window'),submenu:[role('minimize','macmenu.minimize'),role('zoom','macmenu.zoom'),{type:'separator'},role('front','macmenu.bringAllToFront')]},
    // The Acira menu's "Report a problem…": opens that menu on the report form (about this site or about Acira).
    ...(report?[{role:'help',label:t('macmenu.help'),submenu:[command(t('macmenu.reportProblem'),undefined,{action:'report'})]}]:[])
  ];
}
// The application menu outlives individual windows, including private windows.
// Resolve its owner at invocation time rather than retaining the last creator.
function createMacMenuRouter({getControllers,getFallback,quit}) {
  return (command,item,window,event) => {
    if(command.action==='quit')return quit();
    const live=[...getControllers()].filter(c=>!c.closing&&c.window&&!c.window.isDestroyed());
    const owner=live.find(c=>c.ownsMenuWindow(window))||live.find(c=>c.window.isFocused())||getFallback();
    return owner?.runMenu(command,item,window,event);
  };
}
// Mac builds ship a verified, natively signed Tor executable and its library.
const bundledTorSupported=(platform=process.platform,arch=process.arch)=>platform==='win32'||platform==='darwin'&&['arm64','x64'].includes(arch)||platform==='linux'&&arch==='x64';
module.exports={windowChrome,captionHost,desktopHasMinimise,windowStateEvent,updateCaption,macMenuTemplate,createMacMenuRouter,windowMaterial,materialOptions,bundledTorSupported};
