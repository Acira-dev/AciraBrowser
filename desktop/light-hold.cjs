'use strict';
// Beta 14.7 (battery, the founder's choice): THE SIDEBAR'S EDGE LIGHT HOLDS STILL WHILE THE PAGE UNDER IT MOVES. While a page of this window scrolls, is typed in or
// shows a playing video, the light stays exactly where it is (the same pause it rests with, src/ui/edgeBreath.ts: it stays lit, nothing is drawn and no frame is asked
// for), and goes on from the same step when the page is still again. Main says it to the interface as `{type:'light-hold', held}` only when it changes.
// Held until: SCROLL_RELEASE_MS after the last scroll event; TYPE_RELEASE_MS after the last key (so the light does not stop and start between words); while a video
// that can be seen plays, and VIDEO_RELEASE_MS after it stops. A video that cannot be seen (a background tab, scrolled out of view, a tiny one) and sound without a
// picture do not hold it.
// Timers: one, armed only to let go after scrolling or typing (re-armed when it fires early: input came meanwhile). None at rest and none while a video holds the
// light. A second, short one only while a video's picture is being looked for.
// Keep this file ASCII only (main's script text stays one byte per character).

const SCROLL_RELEASE_MS = 400;
const TYPE_RELEASE_MS = 2000;
const VIDEO_RELEASE_MS = 400;
/** A video that has just started may have no picture size yet: looked at again once, this much later. */
const VIDEO_SECOND_LOOK_MS = 700;
/** A layout is applied many times during a motion: the videos are looked at once, this much after the first. */
const LAYOUT_LOOK_MS = 120;
/** The smallest picture, in the page's own pixels as seen in its frame, that counts as a video the page is playing (not a 1x1 tracker or a thumbnail's preview). */
const MIN_WIDTH = 200, MIN_HEIGHT = 112;
const MAX_FRAMES = 20;

const SCROLL_EVENTS = new Set(['mouseWheel', 'gestureScrollBegin', 'gestureScrollUpdate', 'gestureScrollEnd', 'gestureFlingStart']);
const KEY_EVENTS = new Set(['keyDown', 'rawKeyDown', 'char']);

/** Run in each frame of a shown page: 1 when a video with a picture is playing where it can be seen. */
const VIDEO_SCRIPT = `(()=>{for(const v of document.querySelectorAll('video')){if(v.paused||v.ended||v.readyState<2||!v.videoWidth)continue;const r=v.getBoundingClientRect();if(Math.min(r.right,innerWidth)-Math.max(r.left,0)<${MIN_WIDTH}||Math.min(r.bottom,innerHeight)-Math.max(r.top,0)<${MIN_HEIGHT})continue;const s=getComputedStyle(v);if(s.visibility!=='hidden'&&Number(s.opacity)>0)return 1;}return 0;})()`;

/** Whether this page shows a playing video in any of its frames. Never throws. */
async function pageShowsVideo(contents, ms = 1000) {
  let frames, timer;
  try { frames = [...(contents.mainFrame.framesInSubtree || [contents.mainFrame])].slice(0, MAX_FRAMES); } catch { return false; }
  const late = new Promise(done => { timer = setTimeout(done, ms, []); timer.unref?.(); });
  const asked = Promise.all(frames.map(frame => Promise.resolve().then(() => frame.executeJavaScript(VIDEO_SCRIPT, false)).catch(() => 0)));
  try { return (await Promise.race([asked, late])).some(a => Number(a) === 1); } finally { clearTimeout(timer); }
}

/**
 * The hold's state for one window.
 *   emit(held)          told when it changes
 *   shown(page)         whether that page is on screen in this window now
 *   showsVideo(page)    resolves true when it shows a playing video (pageShowsVideo)
 */
function createLightHold({ emit, shown, showsVideo = pageShowsVideo, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = t => clearTimeout(t) }) {
  let held = false, video = false, until = 0, timer = null, lookTimer = null, lookAt = Infinity, looking = 0, over = false;
  /** Pages with media the engine says is playing (a video or only sound): only these are ever looked at. */
  const playing = new Set();
  const later = (fn, ms) => { const t = setTimer(fn, Math.max(0, ms)); t?.unref?.(); return t; };
  const stop = () => { if (timer) clearTimer(timer); timer = null; };
  const update = () => {
    const next = !over && (video || now() < until);
    if (video) stop();   // while a video holds the light nothing needs to be timed
    else if (next && !timer) timer = later(fire, until - now());
    if (next !== held) { held = next; try { emit(held); } catch {} }
  };
  // Letting go after a scroll or typing: a video may have scrolled out of view or into it meanwhile.
  function fire() { timer = null; if (now() >= until && playing.size) void look(); else update(); }
  const keep = ms => { until = Math.max(until, now() + ms); update(); };
  const visible = page => { try { return !page.isDestroyed?.() && shown(page); } catch { return false; } };
  /** Looks at the playing pages that are on screen. Only the latest look counts. */
  async function look() {
    const turn = ++looking;
    let seen = false;
    for (const page of [...playing].filter(visible)) { try { seen = await showsVideo(page); } catch {} if (seen) break; }
    if (over || turn !== looking) return;
    if (video && !seen) until = Math.max(until, now() + VIDEO_RELEASE_MS);
    video = !!seen; update();
  }
  const lookIn = ms => {
    if (lookTimer && lookAt <= now() + ms) return;
    if (lookTimer) clearTimer(lookTimer);
    lookAt = now() + ms; lookTimer = later(() => { lookTimer = null; void look(); }, ms);
  };
  return {
    /** An input event a page of this window received (webContents 'input-event'). */
    input(type) { if (!over) { if (SCROLL_EVENTS.has(type)) keep(SCROLL_RELEASE_MS); else if (KEY_EVENTS.has(type)) keep(TYPE_RELEASE_MS); } },
    /** A page's media started or paused (the engine's events, one element at a time). A paused page stays known: another element of it may still play. */
    media(page, started) {
      if (over || !started && !playing.has(page)) return;
      playing.add(page); void look();
      if (started) lookIn(VIDEO_SECOND_LOOK_MS);
    },
    /** A page is gone, or shows another document. */
    gone(page) { if (playing.delete(page) && !over) void look(); },
    /** What is on screen may have changed (a tab switch, a split, the pages put away). Nothing to do while nothing plays. */
    layoutChanged() { if (!over && playing.size) lookIn(LAYOUT_LOOK_MS); },
    held: () => held,
    dispose() { over = true; stop(); if (lookTimer) clearTimer(lookTimer); lookTimer = null; playing.clear(); held = video = false; },
  };
}

module.exports = { SCROLL_RELEASE_MS, TYPE_RELEASE_MS, VIDEO_RELEASE_MS, VIDEO_SECOND_LOOK_MS, LAYOUT_LOOK_MS, VIDEO_SCRIPT, pageShowsVideo, createLightHold };
