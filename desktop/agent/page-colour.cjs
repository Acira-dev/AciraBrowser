'use strict';
// The page's colour for the agent's panel (21 Dec 2026): the glass of the panel takes its colour from the page beside it. One small still picture (at most 160 px wide) of the tab in front, taken once the page has loaded and
// once more a moment later (pictures on a page come late), and handed to the panel, which blurs it once and keeps nothing else of it.
//   It lives in this process's memory only, one picture, for the tab in front: never written, never logged, never sent anywhere. A tab the agent may not see (private, Tor, secured, Acira's own pages) never has one, and
//   coming to such a tab takes the last one away.
//   No timer of its own: the panel's reader of the selected text (selection.cjs), which runs only while the panel is on screen, calls `look()` as it goes round. Nothing happens on a page that did not change.
// createPageColour({send, now}) -> {look({tabId, url, wc, allowed}), current(), clear()}
const WIDTH = 160, QUALITY = 72, AGAIN_MS = 2600, LATE_MS = 4000, MAX_CHARS = 60000;

function createPageColour({ send, now = Date.now, log = () => {} }) {
  let key = '', takenAt = 0, times = 0, inflight = false, picture = null;
  const give = value => { if (value === picture) return; picture = value; try { send(value); } catch (error) { log('page colour not delivered', error && error.message); } };
  const clear = () => { key = ''; times = 0; takenAt = 0; give(null); };
  /** `allowed`: the agent may see this tab. `front` false (the chat is the tab in front): the colour stays what it was. */
  function look({ tabId, url, wc, allowed, front = true }) {
    if (!front) return;
    if (!allowed || !tabId || !/^https?:/i.test(String(url || ''))) { if (key || picture) clear(); return; }
    const next = tabId + '\n' + url;
    if (next !== key) { key = next; times = 0; takenAt = 0; }
    if (inflight || times >= 2 || (times === 1 && now() - takenAt < AGAIN_MS)) return;
    if (!wc || wc.isDestroyed() || (wc.isLoadingMainFrame && wc.isLoadingMainFrame())) return;
    inflight = true;
    const mine = key;
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(() => resolve(null), LATE_MS); if (timer.unref) timer.unref(); });
    let taking; try { taking = wc.capturePage(undefined, { stayHidden: true, stayAwake: false }); } catch { inflight = false; times = 2; return; }
    Promise.race([taking, late]).then(image => {
      if (mine !== key) return; // the person went on: this picture is of another page
      times += 1; takenAt = now();
      if (!image || image.isEmpty()) return;
      const value = 'data:image/jpeg;base64,' + image.resize({ width: WIDTH, quality: 'good' }).toJPEG(QUALITY).toString('base64');
      if (value.length <= MAX_CHARS) give(value);
    }).catch(() => { times += 1; takenAt = now(); }).finally(() => { clearTimeout(timer); inflight = false; });
  }
  return { look, clear, current: () => picture };
}
module.exports = { createPageColour, AGAIN_MS };
