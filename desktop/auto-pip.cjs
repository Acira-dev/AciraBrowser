'use strict';
// Beta 14 Y: automatic picture in picture ("Pop the video out when I leave its tab"; Settings > Tabs; off by default). Built on section N's
// plumbing (the same page request the card's button and Alt+P make). The now-playing card itself never pops a video out on its own.
//
// When a video that was ON SCREEN goes OFF SCREEN inside Acira (the person switches to another tab or workspace, opens a new tab, or leaves or closes a split view; never because they only switch to another app or
// minimise) and every one of these is true, its video is popped out:
//   the setting is on; the tab's video has been playing with sound (not muted, volume above zero) for a few seconds while it was on screen; it is a real video (big enough in the page, wherever the page is
//   scrolled to, longer than a few seconds, not a loop, not a camera or call stream, allowed by the site: disablePictureInPicture is respected; a video the person already popped out by hand is left exactly as it
//   is); no camera, microphone or screen share; not fullscreen; not a Tor tab (the small window is Chromium's own and shows nothing the page does not; it is kept off in Tor windows because the Tor rules are not
//   ours to bend). Both panes of a split are on screen; when both leave at once, one pops out: the pane the person was in, else the one whose sound began last.
// It does not when the video was paused, when the tab was never looked at (section Q: it cannot be playing), or when the person closed the
// small window by hand (not again until they play the video again in its tab; a new page in the tab, or switching the setting off and on, also starts afresh).
// A pop-out made BY HAND (the site's own button, the right-click menu, Acira's card, Alt+P; 26 Nov) is watched too (`entered`): its Back to tab and its X do what they do for an automatic one. It is never
// brought back into the page by Acira.
// The window's own two buttons (Chromium's; Arc's behave the same): X closes it and PAUSES the video (Chromium pauses it itself), Back to tab closes it and leaves the video PLAYING. Acira cannot see
// which button was pressed, only that the window went away (the page's `leavepictureinpicture`, sent by browser-services/pip-signal-preload.cjs with the video's state at that moment; a slow poll is the
// fallback) and what the video is doing a moment later: paused (or ended) = X, so the tab stays as it is and the pop-out is not offered again until the person plays the video again; still playing =
// Back to tab, so the tab that owns the video is brought to the front (and the window with it) at once (`back`), whichever app is in front (26 Nov, D204: the small window does not always activate Acira, and waiting for
// that made the same press work only now and then). ONLY A REAL PRESS MAY BRING ACIRA FORWARD (`bringForward`): Chromium gives no signal for which button was pressed, so everything else that closes the window is ruled
// out first. Never a Back to tab, selecting nothing and raising nothing: the page closing it itself (its script, a new source, fullscreen, forbidding it; media-session-preload.cjs notes the page's own exits), a
// frame whose exits cannot be seen, nobody having touched the computer just now (`userActive`), an ended or paused video, a tab close, Acira's own exits (the card, Alt+P, `ownPip` marks them); a swapped video element; another video taking the small window
// (Chromium has one for the whole app: another tab's button or another Acira window closes this one, `otherPip`); and the video's tab loading a new page (`navigated`).
// One pop-out at a time: popping a newer video out sends the older one back to its tab (Chromium closes the first window). Coming back to the
// tab returns the video into the page by itself. Switching tabs fast, many times, never leaves an orphan window or doubles a sound: every pop
// out and every return is one step in a per-tab chain, and a pop out that finishes after the person has already come back returns at once.
// Nothing here animates or draws: the small window is Chromium's; the page's request is made with a user gesture, the way a click would, and a
// site that refuses (a protected player) simply stays as it is, with no error.

/** How long the person must have been on the tab with the video playing before leaving it counts. */
const WATCH_MS = 3000;
/** A video shorter than this is a clip, a loop or a preview, not "a real video". */
const MIN_SECONDS = 10;
/** How often a popped-out window is checked for being gone: a fallback only (the page's leave event is the signal; a platform without it, a lost message). */
const WATCH_POLL_MS = 1500;
/** The window went away with the video still playing: one more look after this long catches a pause that lands just after the event (X pauses through a message of its own). */
const LEAVE_LOOK_MS = 120;
/** D205: one more try, after this long, when the first request found nothing or was refused (a page that was still settling as it was left). */
const RETRY_MS = 250;
/** How long Acira's own exit / displacement stays marked after its request finished (the page's event can come after the answer). */
const OWN_MS = 700;
/** The longest a frame is waited for: a frame that never answers (a busy ad frame) must not hold the pop-out, nor every later step of its tab. The request itself is given longer. */
const ASK_MS = 1500, ENTER_MS = 4000;
/** The longest the other pages are asked whether one of them has the small window now (a frozen page never answers). */
const ELSEWHERE_MS = 300;
/** `promise`, or undefined after `ms` (or when it fails). */
const within = (promise, ms) => new Promise(resolve => { const t = setTimeout(resolve, ms, undefined); t.unref?.(); Promise.resolve(promise).then(value => { clearTimeout(t); resolve(value); }, () => { clearTimeout(t); resolve(undefined); }); });
/** Sites that are calls or screen shares: never popped out, whatever the page's video says. */
const CALL_HOSTS = /(^|\.)(meet\.google\.com|zoom\.us|zoom\.com|teams\.microsoft\.com|teams\.live\.com|whereby\.com|webex\.com|meet\.jit\.si|8x8\.vc|discord\.com|skype\.com|gotomeeting\.com|bluejeans\.com|around\.co|slack\.com|chime\.aws|facetime\.apple\.com)$/i;
const isCallSite = url => { try { return CALL_HOSTS.test(new URL(url).hostname); } catch { return false; } };

const KEY = "Symbol.for('acira.autoPip')";
/** In one frame: the video that qualifies (the biggest), remembered on the page for ENTER, else null. Answers { area, live } or null. Its size is its own box, held to the page's width: where the page is scrolled to
 *  (26 Nov: a video playing while the person read the comments below it never popped out) does not count; one pushed out sideways does not qualify. */
const QUALIFY_SCRIPT = `(()=>{try{if(!document.pictureInPictureEnabled||document.fullscreenElement||document.pictureInPictureElement)return null;let best=null,top=0;for(const v of document.querySelectorAll('video')){if(v.paused||v.ended||v.muted||!(v.volume>0)||v.readyState<2||v.loop||!(v.videoWidth>0))continue;if(v.disablePictureInPicture||v.hasAttribute('disablepictureinpicture')||(typeof MediaStream==='function'&&v.srcObject instanceof MediaStream))continue;const d=v.duration;if(!(d===Infinity||d>=${MIN_SECONDS}))continue;const r=v.getBoundingClientRect(),w=Math.min(r.right,innerWidth)-Math.max(r.left,0),h=r.bottom-r.top;if(w<320||h<180)continue;const a=w*Math.min(h,innerHeight);if(a<innerWidth*innerHeight*.2)continue;if(a>top){best=v;top=a;}}if(!best){delete window[${KEY}];return null;}window[${KEY}]=best;return {area:top,live:best.duration===Infinity};}catch(e){return null;}})()`;
/** A read-out for tests and diagnosis only (never used to decide anything): for every video of one frame, the first of the "real video" rules that says no (null = it qualifies), with the values the rules read. */
const EXPLAIN_SCRIPT = `(()=>{try{const out=[];for(const v of document.querySelectorAll('video')){const r=v.getBoundingClientRect(),w=Math.min(r.right,innerWidth)-Math.max(r.left,0),h=r.bottom-r.top,d=v.duration;let why=null;if(!document.pictureInPictureEnabled)why='pip-not-enabled';else if(document.fullscreenElement)why='fullscreen';else if(document.pictureInPictureElement)why='already-in-pip';else if(v.paused)why='paused';else if(v.ended)why='ended';else if(v.muted)why='muted';else if(!(v.volume>0))why='volume-0';else if(v.readyState<2)why='not-ready';else if(v.loop)why='loop';else if(!(v.videoWidth>0))why='no-picture';else if(v.disablePictureInPicture||v.hasAttribute('disablepictureinpicture'))why='site-forbids';else if(typeof MediaStream==='function'&&v.srcObject instanceof MediaStream)why='media-stream';else if(!(d===Infinity||d>=${MIN_SECONDS}))why='short';else if(w<320||h<180)why='small';else if(w*Math.min(h,innerHeight)<innerWidth*innerHeight*.2)why='small-in-page';out.push({why,paused:v.paused,muted:v.muted,volume:v.volume,ready:v.readyState,loop:v.loop,duration:String(d),seekable:v.seekable&&v.seekable.length?v.seekable.end(v.seekable.length-1):null,w:Math.round(w),h:Math.round(h),vw:v.videoWidth,page:innerWidth+'x'+innerHeight,srcObject:!!v.srcObject,dpip:!!(v.disablePictureInPicture||v.hasAttribute('disablepictureinpicture')),inFrame:window!==window.top})}return out;}catch(e){return [{why:'script-error',error:String(e)}];}})()`;
/** In the frame that qualified: pop the remembered video out (a user gesture is passed by the caller). 'active' | 'none' | 'error'. */
const ENTER_SCRIPT = `(async()=>{const v=window[${KEY}];if(!v||!v.isConnected||v.paused||v.ended||v.muted||v.volume===0||v.loop||v.disablePictureInPicture)return 'none';if(document.pictureInPictureElement===v)return 'active';try{const n=window[Symbol.for('acira.mediaSession')];if(n&&typeof n.pipDefaults==='function')n.pipDefaults(v);}catch(e){}try{await v.requestPictureInPicture();return 'active';}catch(e){return 'error';}})()`;
/** A pop-out that was made by hand is in this frame: remember its video, so its X and its Back to tab are read like any other's. true | false. */
const ADOPT_SCRIPT = `(()=>{try{const v=document.pictureInPictureElement;if(!v||v.tagName!=='VIDEO')return false;window[${KEY}]=v;return true;}catch(e){return false;}})()`;
/** Bring the video back into the page. */
const EXIT_SCRIPT = `(async()=>{try{if(document.pictureInPictureElement){await document.exitPictureInPicture();return 'inactive';}}catch(e){return 'error';}return 'none';})()`;
/** Is a video of this frame in the small window? */
const STATE_SCRIPT = `(()=>!!document.pictureInPictureElement)()`;
/** HOW A SITE'S CLOSE IS TOLD FROM A PRESS: the window's Back to tab button runs no page code, so browser-services/media-session-preload.cjs notes, in the page's own world, when the PAGE calls document.exitPictureInPicture()
 *  (`exitAt`) and when the video in the window loads a new source (`emptiedAt`: load(), a new src, which also closes it); `watchesExit` says the note is being kept. Without it (a frame that script does not run in:
 *  about:blank, srcdoc) nothing there is ever taken for a press. */
/** How long a page's own exit, or its video loading a new source, explains a small window that went away. */
const PAGE_EXIT_MS = 3000;
/** How lately someone must have touched the computer for a closed window to have been a press (whole seconds, the system's own idle counter; the poll can be 1.5 s behind a press). */
const PRESS_IDLE_S = 3;
/** What the video that was popped out is doing now: { paused, ended, pip } or null when no video is left. `site`: what in the PAGE closes a small window ('page-script', 'new-source', 'fullscreen', 'forbidden', 'error',
 *  'no-picture'), or 'unwatched' where the page's own exits cannot be seen; absent = nothing in the page did it. A player that swaps its video element while the window is open (an ad, a quality change: Twitch) leaves the remembered one
 *  out of the page, and the old window stays open on it: the page's biggest connected video then answers, with `swapped: true` and `old` = what the element that is IN the window says (Chromium's X pauses that one; a detached
 *  element can still be read). */
const VIDEO_STATE_SCRIPT = `(()=>{const v0=window[${KEY}];let v=v0&&v0.isConnected?v0:null,swapped=false;if(!v){swapped=true;let top=0;for(const e of document.querySelectorAll('video')){if(!e.isConnected)continue;const r=e.getBoundingClientRect(),a=r.width*r.height;if(a>top){v=e;top=a;}}}if(!v)return null;const out={paused:!!v.paused,ended:!!v.ended,pip:document.pictureInPictureElement===v};const why=(()=>{const n=window[Symbol.for('acira.mediaSession')];if(!n||!n.watchesExit)return 'unwatched';const lately=at=>!!at&&Date.now()-at<${PAGE_EXIT_MS};if(lately(n.exitAt))return 'page-script';if(lately(n.emptiedAt))return 'new-source';if(document.fullscreenElement)return 'fullscreen';const w=v0||v;if(w.disablePictureInPicture)return 'forbidden';if(w.error)return 'error';if(w.videoWidth===0)return 'no-picture';return null;})();if(why)out.site=why;if(swapped){out.swapped=true;out.old=v0?{paused:!!v0.paused,ended:!!v0.ended}:null;}return out;})()`;

/** deps: setting(), activeTabId(), tabs() (the window's tabs), frames(tabId) (the page's frames, each with executeJavaScript), tor(tabId), fullscreen(tabId),
 *  together(a, b) (both tabs on screen in one split), now(), setTimer/clearTimer, note(event), beforePop(tabId) (the request is about to be made: the pop-out's saved place is made ready), back(tabId) (Back to tab: bring the tab that owns the video, and the window, to the front), active() (is Acira the active app right now: the click that pressed Back to tab made it so; false where it cannot be told). */
function createAutoPip({ setting, activeTabId, tabs, frames, tor = () => false, fullscreen = () => false, together = () => false, otherPip = async () => false, userActive = () => true, askMs = ASK_MS, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, note = () => {}, popped: onPopped = () => {}, back = () => {}, active = () => false, beforePop = () => {}, explain = false }) {
  let last = null, shown = null, watchTimer = null;      // shown: Map tabId -> since when it has been on screen
  const popped = new Map();           // tabId -> { frame, manual }: in the small window; popped out by this module, or by hand (watched, never brought back by Acira)
  const entering = new Set();         // tabId: this module's own request is on its way (the page's "entered" for it is not a pop-out by hand)
  const pages = new Map();            // tabId -> how many new documents the tab has loaded: a window that goes with its page is neither an X nor a Back to tab
  const suppressed = new Set();       // tabId: the person closed its window by hand; not again until they play it again
  const pausedSince = new Set();      // tabId: suppressed and seen paused since (the next play clears the suppression)
  const chain = new Map();            // tabId -> the last step's promise: one step at a time per tab
  const prepared = new Map();         // tabId -> { frame }: the frame whose video qualified while the person was on the tab (D205: the request on leaving is then one step, made before the page is hidden)
  let prepTimer = null;
  const expected = new Set();         // tabId: Acira is about to close its window itself (a return), so it is not "closed by hand"

  const step = (tabId, fn) => { const run = (chain.get(tabId) || Promise.resolve()).then(fn, fn); const tail = run.catch(() => {}); chain.set(tabId, tail); tail.then(() => { if (chain.get(tabId) === tail) chain.delete(tabId); }); return run; };
  const ask = (frame, script, ms = askMs) => within(new Promise(resolve => resolve(frame.executeJavaScript(script, true))), ms);
  const pageOf = id => pages.get(id) || 0;
  /** The path from a window going away to the tab coming forward, step by step with times, for tests and diagnosis (only with `explain`): every way out of it writes why. */
  const trace = (tabId, at, more) => { if (explain) note({ k: 'trace', tab: tabId, step: at, ...(more || {}) }); };
  /** The tabs on screen: the front one, and the other pane of a split view with it. */
  const onScreenIds = () => { const front = activeTabId(); return front ? [front, ...tabs().map(t => t.id).filter(id => id !== front && together(front, id))] : []; };
  const onScreen = id => onScreenIds().includes(id);
  /** Another tab's video took the small window (Chromium closes the first one): whatever was watched there is a plain return. */
  const displace = except => { for (const other of [...popped.keys()]) if (other !== except) { popped.delete(other); pausedSince.delete(other); expected.add(other); later(() => expected.delete(other)); } };
  const tabOf = id => tabs().find(t => t.id === id);
  const later = (fn, ms = OWN_MS) => { const t = setTimer(fn, ms); t?.unref?.(); };

  /** The frame whose video qualifies now (the biggest), or null. */
  async function qualify(tabId) {
    const fs = frames(tabId); let found = null;
    // every frame at once: the request lands sooner, and one that never answers holds nobody
    const answers = await Promise.all(fs.map(frame => ask(frame, QUALIFY_SCRIPT)));
    answers.forEach((answer, i) => { if (answer && answer.area > (found?.area || 0)) found = { frame: fs[i], area: answer.area }; });
    if (!found && explain) { const rows = []; for (const frame of fs) { const answer = await ask(frame, EXPLAIN_SCRIPT); if (Array.isArray(answer)) rows.push(...answer); } note({ k: 'no-video', tab: tabId, videos: rows.slice(0, 6) }); }
    return found;
  }
  /** One request: 'popped' | 'came-back' | 'none' | 'refused'. */
  async function request(tabId, found) {
    // The person may have come back while the frames were answering: nothing is popped out then.
    if (onScreen(tabId)) return 'came-back';
    // Chromium closes any other tab's window when this one opens: that exit is ours, not a Back to tab
    const displaced = [...popped.keys()].filter(other => other !== tabId); for (const other of displaced) expected.add(other);
    try { beforePop(tabId); } catch { /* the window is then placed on the page's own signal */ }
    entering.add(tabId);
    let result; try { result = await ask(found.frame, ENTER_SCRIPT, ENTER_MS); } finally { later(() => entering.delete(tabId)); }
    if (result !== 'active') { for (const other of displaced) expected.delete(other); return result === 'error' ? 'refused' : 'none'; }
    for (const other of displaced) { popped.delete(other); later(() => expected.delete(other)); }
    try { onPopped(tabId); } catch { /* the small window stays where Chromium put it */ }
    if (onScreen(tabId)) { expected.add(tabId); await ask(found.frame, EXIT_SCRIPT); expected.delete(tabId); return 'came-back'; }
    popped.set(tabId, { frame: found.frame }); watch(); trace(tabId, 'popped:watched');
    return 'popped';
  }
  /** D205: the request is made at once from the frame that qualified while the person was on the tab (no round trip to look for the video first, so it lands before the page is hidden); when that finds
   *  nothing or is refused, one more look and one more request after RETRY_MS, if the person is still away. */
  async function enter(tabId, hint) {
    let found = hint || await qualify(tabId);
    if (!found) return 'none';
    let result = await request(tabId, found);
    if ((result === 'none' || result === 'refused') && !onScreen(tabId)) {
      await new Promise(resolve => { const t = setTimer(resolve, RETRY_MS); t?.unref?.(); });
      if (!onScreen(tabId)) { const again = await qualify(tabId); if (again) { const second = await request(tabId, again); if (second === 'popped' || second === 'came-back') { note({ k: 'retry', tab: tabId, first: result, second }); result = second; } } }
    }
    return result;
  }
  /** While the person is on a tab whose video plays with sound, once it has played long enough to count, find the video now and remember where it is (see enter). */
  function arm(tabId) {
    clearTimer(prepTimer); prepTimer = null;
    if (!setting()) return;
    prepTimer = setTimer(() => { prepTimer = null; if (activeTabId() === tabId) void step(tabId, async () => { if (activeTabId() !== tabId || !setting()) return; const tab = tabOf(tabId); if (!tab || tab.contentKind !== 'web' || tab.media !== 'playing' || tab.muted) { prepared.delete(tabId); return; } const found = await qualify(tabId); if (found && activeTabId() === tabId) prepared.set(tabId, { frame: found.frame }); else prepared.delete(tabId); }); }, WATCH_MS + 50);
    prepTimer?.unref?.();
  }
  async function leave(tabId, since) {
    const no = why => { if (explain) note({ k: 'leave', tab: tabId, result: 'skipped', why }); return 'skipped'; };
    if (!setting()) return no('setting-off'); if (popped.has(tabId)) return no('already-popped'); if (suppressed.has(tabId)) return no('closed-by-hand');
    const tab = tabOf(tabId); if (!tab) return no('no-tab'); if (tab.contentKind !== 'web') return no('not-web'); if (tab.media !== 'playing') return no('media-' + tab.media); if (tab.muted) return no('tab-muted');
    if (tab.capturing?.length) return no('capturing');                 // camera, microphone or a screen share: a call
    if (tor(tabId) || tab.privacy === 'tor') return no('tor'); if (fullscreen(tabId)) return no('fullscreen'); if (isCallSite(tab.url)) return no('call-site');
    const playedFor = Math.min(now() - (tab.mediaAt || 0), now() - since);
    if (!(playedFor >= WATCH_MS)) return no('played-' + Math.round(playedFor) + 'ms');
    const hint = prepared.get(tabId); prepared.delete(tabId);
    const result = await enter(tabId, hint); note({ k: 'leave', tab: tabId, result }); return result;
  }
  async function arrive(tabId) {
    const mine = popped.get(tabId); if (!mine) return 'none';
    if (mine.manual) return 'kept';          // popped out by hand: left exactly as it is
    popped.delete(tabId); expected.add(tabId);
    const answers = await Promise.all(frames(tabId).map(frame => ask(frame, EXIT_SCRIPT)));
    const result = answers.includes('inactive') ? 'returned' : 'none';
    expected.delete(tabId); note({ k: 'arrive', tab: tabId, result }); return result;
  }
  /** The tabs that went off screen together are left one after the other, the one the person was in first, then the one whose sound began last; the first that pops out ends it (there is one small window). */
  async function leaveAll(ids, since) { for (const id of ids) if (await step(id, () => leave(id, since.get(id))) === 'popped') break; }
  /** Look at what is on screen: what went off it is left, what came onto it is arrived at. Called after every state change. */
  function sync() {
    const current = activeTabId(), ids = onScreenIds();
    if (shown && current === last && ids.length === shown.size && ids.every(id => shown.has(id))) return;
    const previous = last, before = shown; last = current;
    shown = new Map(ids.map(id => [id, before?.get(id) ?? now()]));
    if (current && current !== previous) arm(current);
    if (!before) return;
    for (const id of ids) if (!before.has(id)) void step(id, () => arrive(id));
    const gone = [...before.keys()].filter(id => !shown.has(id));
    if (!gone.length) return;
    const began = id => tabOf(id)?.mediaAt || 0;
    gone.sort((a, b) => (b === previous) - (a === previous) || began(b) - began(a));
    void leaveAll(gone, before);
  }
  /** The small window went away on its own: X (the video was paused with it), Back to tab (still playing, the app active) or a plain return (still playing, another app in front). `seen`: the video's state
   *  in the page's leave event ({ paused, ended }), when there was one. */
  /** Has anyone touched the computer just now? Read the moment the window is known to be gone (a press is that recent; a site, a timer or an ad's end often is not). Cannot tell: no. */
  const pressedLately = () => { try { return userActive() === true; } catch { return false; } };
  async function windowClosed(tabId, mine, seen, page = pageOf(tabId), touched = pressedLately()) {
    const { frame } = mine;
    trace(tabId, 'closed:start', { seen: seen || null, touched });
    const gone = () => pageOf(tabId) !== page;      // the tab loaded a new page meanwhile: the window went with the old one
    const stoppedAlready = !!seen && (seen.paused || seen.ended);
    if (!stoppedAlready) await new Promise(resolve => { const t = setTimer(resolve, LEAVE_LOOK_MS); t?.unref?.(); });
    let video = stoppedAlready ? { paused: true, ended: !!seen.ended, pip: false } : await ask(frame, VIDEO_STATE_SCRIPT);
    // no answer is not an answer (a busy page): asked once more with longer to give it; still nothing = nothing is known, so nothing is held against the video (it is not an X) and nobody is moved
    if (video === undefined && !gone()) video = await ask(frame, VIDEO_STATE_SCRIPT, ENTER_MS);
    trace(tabId, 'closed:video', { video: video === undefined ? 'no-answer' : video });
    if (gone()) { trace(tabId, 'closed:out', { why: 'navigated' }); return 'navigated'; }
    if (video === undefined) { note({ k: 'returned', tab: tabId, how: 'no-answer' }); return 'returned'; }
    if (video && video.pip) { trace(tabId, 'closed:out', { why: 'still-in-the-window' }); if (!popped.has(tabId)) { popped.set(tabId, mine); watch(); } return 'again'; }   // still, or again, in the small window: watched as before
    // Another page has the small window now: this one was closed to make room (Chromium has one for the whole app), whatever its video does now. Nobody pressed anything here.
    const elsewhere = await within(Promise.resolve().then(() => otherPip(tabId)), ELSEWHERE_MS * 2);
    trace(tabId, 'closed:elsewhere', { elsewhere: elsewhere === undefined ? 'no-answer' : elsewhere });
    if (gone()) { trace(tabId, 'closed:out', { why: 'navigated' }); return 'navigated'; }
    if (elsewhere === true) { note({ k: 'returned', tab: tabId, how: 'displaced' }); return 'displaced'; }
    // The player swapped its video while the window was open: the window's own element says what happened. Paused or ended = the X. Anything else (the page ended the window, an ad's teardown, Back to tab) is a plain return:
    // never a tab selected or a window raised by this path, whatever the active app is (a window that goes away after a swap is not a press we can tell), and nothing is held against the new video.
    if (video && video.swapped && !(video.old && (video.old.paused || video.old.ended))) { suppressed.delete(tabId); note({ k: 'returned', tab: tabId, how: 'swapped' }); return 'returned'; }
    if (!video || video.paused || video.ended || video.swapped) {
      // X pauses the video (Chromium does it): that pause is the one the person's next play follows, and the card's `paused` came BEFORE this point (a window going away and a video pausing land in either order, within
      // a few milliseconds of each other), when nothing was suppressed yet to count it. So it is counted here: the person plays the video again and it may pop out again (24 Nov: it took a second pause and play, and
      // switching the setting off and on did nothing). A video that is gone from the page says nothing about being paused: only a pause seen later counts.
      suppressed.add(tabId); if (video) pausedSince.add(tabId); note({ k: 'closed-by-hand', tab: tabId, how: 'x' }); return 'x';
    }
    suppressed.delete(tabId);
    // ONLY A REAL PRESS ON BACK TO TAB MAY BRING ACIRA FORWARD (14.6, the team): the window's button runs no page code, so a window the page itself closed (its script, a new source, fullscreen, picture in picture
    // forbidden, a failed video), one closed in a frame whose own exits cannot be seen, and one that went while nobody touched the computer all leave the person exactly where they are, in whatever app.
    if (video.site || !touched) { note({ k: 'returned', tab: tabId, how: video.site ? 'site:' + video.site : 'nobody-pressed' }); return 'returned'; }
    // D204, 26 Nov: Back to tab is told by the video still playing when the window goes away, whichever app is in front: the small window is Chromium's own and does not always activate Acira when its button is pressed
    // (the founder: "sometimes it redirects, sometimes it doesn't"), so waiting for the app to be active made the same press land on the tab only now and then. Acira's own exits, a swapped element and a paused video
    // (Close) were settled above and never reach this point.
    note({ k: 'back-to-tab', tab: tabId, appActive: active() });
    // a pop-out by hand can go back from the very tab that is in front (the person went to another app): the window still comes forward
    if (mine.manual || activeTabId() !== tabId) { trace(tabId, 'back:call', { front: activeTabId() === tabId }); try { back(tabId); trace(tabId, 'back:done', { front: activeTabId() === tabId }); } catch (error) { trace(tabId, 'back:threw', { error: String(error && error.stack || error).slice(0, 400) }); } note({ k: 'selected', tab: tabId }); }
    else trace(tabId, 'closed:out', { why: 'already-front' });
    return 'back';
  }
  /** The page said the small window is gone (`leavepictureinpicture`): the fast path. `seen` is { paused, ended } at that moment. Returns false when the exit is not one to look at. */
  function left(tabId, seen) {
    const mine = popped.get(tabId); if (!mine) { trace(tabId, 'signal:ignored', { why: 'nothing-watched', expected: expected.has(tabId) }); return false; }
    popped.delete(tabId); pausedSince.delete(tabId);
    if (expected.has(tabId)) { trace(tabId, 'signal:ignored', { why: 'own-exit' }); return false; }               // Acira's own exit or displacement: a return
    trace(tabId, 'signal');
    const page = pageOf(tabId), touched = pressedLately();
    void step(tabId, () => windowClosed(tabId, mine, seen && typeof seen === 'object' ? { paused: seen.paused === true, ended: seen.ended === true } : undefined, page, touched));
    return true;
  }
  /** The person closed the small window by hand (or the page ended it). */
  function watch() {
    if (watchTimer || !popped.size) return;
    watchTimer = setTimer(async () => {
      watchTimer = null;
      for (const [tabId, mine] of [...popped]) {
        if (expected.has(tabId)) continue;
        const states = await Promise.all(frames(tabId).map(frame => ask(frame, STATE_SCRIPT)));
        if (popped.get(tabId) !== mine || expected.has(tabId)) continue;
        // a frame that did not answer says nothing: the window is gone only when every frame says so
        if (!states.some(Boolean) && !states.includes(undefined)) { trace(tabId, 'poll:gone', { states }); popped.delete(tabId); pausedSince.delete(tabId); const page = pageOf(tabId), touched = pressedLately(); void step(tabId, () => windowClosed(tabId, mine, undefined, page, touched)); }
      }
      watch();
    }, WATCH_POLL_MS);
    watchTimer?.unref?.();
  }
  /** A pop-out this module did not make (the site's button, the right-click menu, the card, Alt+P) is watched from here on. */
  async function adopt(tabId, list) {
    if (popped.has(tabId) || entering.has(tabId)) return 'tracked';
    for (const frame of list) {
      if (await ask(frame, ADOPT_SCRIPT) !== true) continue;
      if (popped.has(tabId)) return 'tracked';
      displace(tabId); expected.delete(tabId); suppressed.delete(tabId); pausedSince.delete(tabId);      // the person asked for the window themselves
      popped.set(tabId, { frame, manual: true }); watch(); note({ k: 'adopted', tab: tabId }); return 'adopted';
    }
    return 'none';
  }
  /** The page said a video of `tabId` is in the small window (`enterpictureinpicture`; `frame`: the one that said so). */
  function entered(tabId, frame) { if (entering.has(tabId) || popped.has(tabId)) return false; void step(tabId, () => adopt(tabId, frame ? [frame] : frames(tabId))); return true; }
  /** The tab loaded a new page (or its page's process ended): the small window went with the old one, and nothing about the old page's video is held against the new one. */
  function navigated(tabId) { pages.set(tabId, pageOf(tabId) + 1); prepared.delete(tabId); popped.delete(tabId); suppressed.delete(tabId); pausedSince.delete(tabId); expected.delete(tabId); entering.delete(tabId); }
  /** Acira's own picture-in-picture request (the card's button, Alt+P): run() makes it and answers 'active' | 'inactive' | ... . Whatever this module popped out is marked for the duration, because the
   *  request may end it (an exit) or displace it (another video's window): that exit is a return, never a Back to tab, whichever way the page's event and the answer arrive. */
  async function ownPip(run, tabId) {
    const marked = [...popped.keys()]; for (const tabId of marked) expected.add(tabId);
    let result; try { result = await run(); } finally {
      later(async () => {
        for (const tabId of marked) {
          expected.delete(tabId);
          if (!popped.has(tabId)) continue;
          const states = await Promise.all(frames(tabId).map(frame => ask(frame, STATE_SCRIPT)));
          if (!states.some(Boolean)) { popped.delete(tabId); pausedSince.delete(tabId); }     // the window is gone and the request was ours
        }
      });
    }
    if (result === 'inactive') for (const id of marked) { popped.delete(id); pausedSince.delete(id); }
    // it went IN: that pop-out is watched like one made by the site's own button (Back to tab, X)
    if (result === 'active' && tabId) { if (popped.has(tabId) && marked.includes(tabId)) popped.delete(tabId); displace(tabId); void step(tabId, () => adopt(tabId, frames(tabId))); }
    return result;
  }
  return {
    sync, left, entered, navigated, ownPip,
    /** The tab's media state changed (media-controls): a pause then a play clears "closed by hand". */
    noteMedia(tabId, value) { if (value === 'playing' && tabId === activeTabId()) arm(tabId); if (explain) note({ k: 'media', tab: tabId, value, suppressed: suppressed.has(tabId), paused: pausedSince.has(tabId) }); if (!suppressed.has(tabId)) return; if (value === 'paused' || value === null) pausedSince.add(tabId); else if (value === 'playing' && pausedSince.has(tabId)) { suppressed.delete(tabId); pausedSince.delete(tabId); } },
    forget(tabId) { navigated(tabId); prepared.delete(tabId); popped.delete(tabId); suppressed.delete(tabId); pausedSince.delete(tabId); chain.delete(tabId); expected.delete(tabId); },
    /** Setting turned off: whatever this module popped out comes back. */
    async off() { suppressed.clear(); pausedSince.clear(); prepared.clear(); for (const [tabId, mine] of [...popped]) if (!mine.manual) await step(tabId, () => arrive(tabId)); },
    dispose() { clearTimer(watchTimer); watchTimer = null; clearTimer(prepTimer); prepTimer = null; },
    state: () => ({ popped: [...popped.keys()], suppressed: [...suppressed] }),
  };
}

/** The ONE way Acira comes forward for a small window: a press on its Back to tab (the controller calls `back` for nothing else). On macOS the app itself is brought forward: a window's focus alone does not take the front from another app. */
function bringForward({ platform = process.platform, app, window }) {
  if (!window || window.isDestroyed()) return false;
  if (window.isMinimized()) window.restore();
  window.show(); if (platform === 'darwin') app.focus({ steal: true }); window.focus();
  return true;
}
/** Is a page other than `mine` showing a video in the small window right now? `contentsList`: every webContents of the app. Answers as soon as one says yes; a page that never answers counts as no. */
async function pipElsewhere(contentsList, mine, ms = ELSEWHERE_MS) {
  const asks = [];
  for (const contents of contentsList || []) {
    try {
      if (!contents || contents === mine || contents.isDestroyed() || !/^(https?|file):/i.test(contents.getURL())) continue;
      for (const frame of [...(contents.mainFrame.framesInSubtree || [contents.mainFrame])].slice(0, 16)) asks.push(within(new Promise(resolve => resolve(frame.executeJavaScript(STATE_SCRIPT, false))), ms));
    } catch { /* a closing page */ }
  }
  if (!asks.length) return false;
  return new Promise(resolve => { let open = asks.length; for (const one of asks) one.then(value => { if (value === true) resolve(true); else if (!--open) resolve(false); }); });
}

module.exports = { createAutoPip, pipElsewhere, bringForward, PAGE_EXIT_MS, PRESS_IDLE_S, ADOPT_SCRIPT, ASK_MS, ELSEWHERE_MS, EXPLAIN_SCRIPT, RETRY_MS, isCallSite, QUALIFY_SCRIPT, ENTER_SCRIPT, EXIT_SCRIPT, STATE_SCRIPT, VIDEO_STATE_SCRIPT, LEAVE_LOOK_MS, OWN_MS, WATCH_MS, MIN_SECONDS, WATCH_POLL_MS, CALL_HOSTS };
