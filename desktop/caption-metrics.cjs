'use strict';
// Windows: the system's OWN caption height on this PC, as far as Acira can learn it without native code.
//
// Why it matters (14.9): Electron uses a caption overlay height only when it is ABOVE that height (45.2.1, shell/browser/ui/views/win_frame_view.cc TitlebarHeight: `if (custom_height >
// TitlebarMaximizedVisualHeight())`, SM_CYCAPTION in DIP) and otherwise falls back to its taller default. The slim row the window buttons stand in alone (caption-guard.cjs slimRow) is one above
// it. Windows' own number is 23, so the row is 24. On a PC where it is larger (a title bar made taller, or Settings > Accessibility > Text size above 100 %), 24 would be ignored: the
// buttons would be the engine's default height while their box and their hit rules assume 24. So the two settings that make it larger are read once, and the row follows.
//
// Read from the registry with reg.exe (as install-mark.cjs and default-browser.cjs do): nothing here needs a native module.
//   HKCU\Control Panel\Desktop\WindowMetrics, CaptionHeight: REG_SZ, in twips, negative ("-330" = 22 px at 96 DPI; SM_CYCAPTION is one more: 23).
//   HKCU\Software\Microsoft\Accessibility, TextScaleFactor: REG_DWORD, 100 to 225 (Text size); absent = 100.
// How Windows turns the text size into a caption height is not documented, so the estimate is GENEROUS on purpose: an estimate above the real height only makes the row a few DIP taller than it
// had to be (the engine honours anything above the real height, and the box follows the row); one below it would bring the mismatch back. Not Windows, or nothing readable: Windows' own 23.
const { execFile } = require('node:child_process'), { systemTool } = require('./windows-system-tool.cjs');

const STOCK = 23;
let system = STOCK, reading = null;

/** One value out of `reg query`'s text: a REG_SZ as its text, a REG_DWORD as a number; null when it is not there. */
function regValue(text, name) {
  const found = new RegExp('(?:^|\\s)' + name + '\\s+REG_(SZ|DWORD)\\s+(\\S+)', 'i').exec(String(text || ''));
  if (!found) return null;
  return found[1].toUpperCase() === 'DWORD' ? parseInt(found[2], 16) : found[2];
}

/** The caption height to assume, in DIP, from the two settings (either may be null). Never under Windows' own 23, never absurd. */
function estimateCaptionHeight({ captionHeight = null, textScale = null } = {}) {
  let px = STOCK - 1;
  const raw = captionHeight === null || captionHeight === '' ? NaN : Number(captionHeight);
  if (Number.isFinite(raw) && raw !== 0) px = raw < 0 ? Math.round(-raw / 15) : Math.round(raw);
  const base = Math.max(STOCK, Math.min(120, px + 1));
  const scale = Number.isFinite(Number(textScale)) && textScale !== null ? Math.max(100, Math.min(225, Number(textScale))) : 100;
  return scale > 100 ? Math.ceil(base * scale / 100) + 2 : base;
}

/** Read the two settings (Windows only) and remember the estimate. Resolves with it; never rejects. */
function readSystemCaptionHeight({ platform = process.platform, exec = execFile } = {}) {
  if (platform !== 'win32') return Promise.resolve(system);
  const query = (key, value) => new Promise(done => {
    try { exec(systemTool('reg.exe'), ['query', key, '/v', value], { windowsHide: true, timeout: 4000 }, (error, stdout) => done(error ? '' : String(stdout || ''))); } catch { done(''); }
  });
  return Promise.all([query('HKCU\\Control Panel\\Desktop\\WindowMetrics', 'CaptionHeight'), query('HKCU\\Software\\Microsoft\\Accessibility', 'TextScaleFactor')])
    .then(([metrics, access]) => { system = estimateCaptionHeight({ captionHeight: regValue(metrics, 'CaptionHeight'), textScale: regValue(access, 'TextScaleFactor') }); return system; })
    .catch(() => system);
}

/** The same read, once per process however many windows ask. */
function readOnce(options) { return reading || (reading = readSystemCaptionHeight(options)); }

/** What is assumed now (23 until a read says otherwise). */
const systemCaptionHeight = () => system;
/** Tests only: assume this height (null puts Windows' own back). */
const assumeSystemCaptionHeight = height => { system = Number.isFinite(height) && height >= STOCK ? Math.round(height) : STOCK; };

module.exports = { STOCK, regValue, estimateCaptionHeight, readSystemCaptionHeight, readOnce, systemCaptionHeight, assumeSystemCaptionHeight };
