// Every platform puts its window buttons into the browser's own top row: no system title bar above it.
// Linux (14.7, reported by members: the system's bar stacked above the tab strip and the toolbar) is frameless and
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

function materialOptions(material) {
  if (material==='acrylic') return {backgroundMaterial:'acrylic'};
  if (material==='vibrancy') return {vibrancy:'sidebar',visualEffectState:'followWindow'};
  return {};
}

/** `report`: this build can send reports (desktop/browser-services/site-reports-config.cjs), so Help > Report a Problem… is offered. */
function macMenuTemplate(run,{report=false}={}) {
  const command=(label,accelerator,action)=>({label,accelerator,click:(item,window,event)=>run(action,item,window,event)});
  return [
    {label:'Acira',submenu:[{role:'about'},command('Settings…','Command+,',{action:'settings'}),{type:'separator'},{role:'services'},{type:'separator'},{role:'hide'},{role:'hideOthers'},{role:'unhide'},{type:'separator'},command('Quit Acira','Command+Q',{action:'quit'})]}, // R4-36: Quit asks about unsaved work and several tabs first
    {label:'File',submenu:[command('New Tab','Command+T',{action:'new-tab'}),command('New Window','Command+N',{action:'new-window'}),command('New Private Window','Command+Shift+N',{action:'private-window'}),...(bundledTorSupported()?[command('New Tor Window','Command+Option+N',{action:'tor-window'})]:[]),command('Reopen Closed Tab','Command+Shift+T',{action:'restore'}),command('Close Tab','Command+W',{action:'close-tab'}),command('Close Window','Command+Shift+W',{action:'close-window'}),{type:'separator'},command('Save Page…','Command+S',{action:'save-page'}),command('Print…','Command+P',{action:'print'}),command('Take Screenshot…','Command+Shift+7',{action:'screenshot'})]},
    {role:'editMenu'},
    {label:'View',submenu:[command('Reload','Command+R',{action:'reload'}),command('Reload Without Cache','Command+Shift+R',{action:'hard-reload'}),{type:'separator'},command('Actual Size','Command+0',{action:'zoom',change:0}),command('Zoom In','Command+Plus',{action:'zoom',change:1}),command('Zoom Out','Command+-',{action:'zoom',change:-1}),{type:'separator'},command('Your Tabs','Command+Shift+A',{action:'tabs'}),command('Focus View','Command+Shift+F',{action:'focus-mode'}),command('Bookmarks Bar','Command+Shift+B',{action:'toggle-bookmarks'}),command('Enter Full Screen','Control+Command+F',{action:'fullscreen'})]},
    {label:'History',submenu:[command('Back','Command+[',{action:'back'}),command('Forward','Command+]',{action:'forward'}),{type:'separator'},command('Show History','Command+Y',{action:'history'})]},
    {label:'Bookmarks',submenu:[command('Bookmark This Page','Command+D',{action:'bookmark'}),command('Show Bookmarks','Command+Option+B',{action:'bookmarks'})]},
    {label:'Window',submenu:[{role:'minimize'},{role:'zoom'},{type:'separator'},{role:'front'}]},
    // The Acira menu's "Report a problem…": opens that menu on the report form (about this site or about Acira).
    ...(report?[{role:'help',submenu:[command('Report a Problem…',undefined,{action:'report'})]}]:[])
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
