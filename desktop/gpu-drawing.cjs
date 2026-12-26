'use strict';
/**
 * Is this window drawn in software? (13.5)
 *
 * Without graphics acceleration (a PC with no usable graphics driver, --disable-gpu, a GPU process that crashed and fell back) every animated
 * frame is painted by the CPU: the sidebar glide ran at about 5 frames a second there. Reduce motion fixes that, and until the person has made a
 * choice of their own the interface turns it on while this says "software" (src/runtime/motion.ts holds the rule).
 *
 * `softwareDrawingOf(status)` reads Electron's app.getGPUFeatureStatus(): `gpu_compositing` is "enabled" on a normal graphics stack and
 * "disabled_software" (or "unavailable_software", "disabled_off"...) without one. A status that says nothing leaves things as they were.
 * `createDrawingWatch` reads it once and again when Chromium says the GPU changed or the GPU process went away (a fallback to software
 * mid-session), and tells whoever subscribed when the answer changes.
 *
 * The first reading cannot be believed when it says "software": for the first ~250-300 ms of every launch, with a perfectly good GPU too, Chromium
 * reports `disabled_software` until its first `gpu-info-update` (measured on the final 13.5 tree: reads at 160-220 ms said software, the event came
 * at 250-310 ms, the status was "enabled" 50 ms later). Taking that at face value turned Reduce motion on for the first ~1.7 s of every launch on
 * a normal GPU. So a software reading at start is only believed at once when something certain says there is no GPU (--disable-gpu,
 * --disable-gpu-compositing, app.disableHardwareAcceleration()); otherwise the watch says "not software" and checks again once the first
 * `gpu-info-update` has settled (or `settleMs` after start when the event never comes).
 */
function softwareDrawingOf(status) {
  const value = status && typeof status === 'object' ? status.gpu_compositing : undefined;
  return typeof value === 'string' && value.length > 0 && !/^enabled/.test(value);
}

function createDrawingWatch({ app, settleMs = 1500, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let software = false, timer = null, stopped = false;
  const listeners = new Set();
  const read = () => { try { return softwareDrawingOf(app.getGPUFeatureStatus()); } catch { return software; } };
  // Something that settles it without waiting: the person (or the packaging) switched the GPU off.
  const certainlyNoGpu = () => { try { return Boolean(app.commandLine?.hasSwitch?.('disable-gpu') || app.commandLine?.hasSwitch?.('disable-gpu-compositing') || app.isHardwareAccelerationEnabled?.() === false); } catch { return false; } };
  const refresh = () => {
    timer = null;
    if (stopped) return;
    const next = read();
    if (next === software) return;
    software = next;
    for (const listener of [...listeners]) { try { listener(software); } catch { /* one listener must not stop the others */ } }
  };
  // Chromium updates the status a moment after the event that changed it (the GPU process is relaunched, then the fallback is decided).
  const later = () => { if (stopped) return; if (timer) clearTimer(timer); timer = setTimer(refresh, settleMs); timer?.unref?.(); };
  const onInfo = () => later();
  const onGone = (_event, details) => { if (details && details.type === 'GPU') later(); };
  const first = read();
  software = first && certainlyNoGpu();
  app.on('gpu-info-update', onInfo);
  app.on('child-process-gone', onGone);
  if (first && !software) later();   // "software" so early may be the status before the GPU reported in: look again once it has settled
  return {
    software: () => software,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** How many are subscribed (each window subscribes once and lets go when it closes: tests/window-listeners-app.test.cjs counts it). */
    listening: () => listeners.size,
    refresh,
    dispose() { stopped = true; if (timer) clearTimer(timer); timer = null; listeners.clear(); app.removeListener?.('gpu-info-update', onInfo); app.removeListener?.('child-process-gone', onGone); }
  };
}

/**
 * One line for main.log saying how this machine draws (Beta 15, Linux): a report of "choppy" or "slow" on Linux used to need a back-and-forth to learn whether the graphics
 * stack was in use at all. The line holds only what Chromium itself reports about the graphics path: the feature words (`gpu_compositing=enabled`...), the graphics
 * device's vendor and device ids and renderer name, the display server and the few switches that change the path. No address, no name, no file path.
 * `drawingReport` never throws and never waits longer than `waitMs` for the device list; on a platform other than Linux it says nothing (`''`).
 */
const SAFE_WORD = /[^A-Za-z0-9._:+(), \/-]/g;
const word = (value, max = 60) => String(value ?? '').replace(SAFE_WORD, '?').slice(0, max);
async function drawingReport({ app, platform = process.platform, env = process.env, software = null, waitMs = 3000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (platform !== 'linux' || !app) return '';
  const parts = [];
  try {
    const status = app.getGPUFeatureStatus();
    if (status && typeof status === 'object') parts.push('features: ' + Object.keys(status).sort().slice(0, 30).map(key => word(key, 30) + '=' + word(status[key], 30)).join(' '));
  } catch { parts.push('features: unknown'); }
  if (typeof software === 'boolean') parts.push('software=' + software);
  try { if (typeof app.isHardwareAccelerationEnabled === 'function') parts.push('hardwareAcceleration=' + Boolean(app.isHardwareAccelerationEnabled())); } catch { /* the line goes on without it */ }
  try {
    let timer = null;
    const info = await Promise.race([
      Promise.resolve(app.getGPUInfo('basic')),
      new Promise(resolve => { timer = setTimer(() => resolve(null), waitMs); timer?.unref?.(); })
    ]);
    if (timer) clearTimer(timer);
    const devices = Array.isArray(info?.gpuDevice) ? info.gpuDevice.slice(0, 3) : [];
    for (const device of devices) parts.push((device.active ? 'gpu(active)=' : 'gpu=') + word(device.vendorId, 12) + ':' + word(device.deviceId, 12) + (device.driverVendor ? ' ' + word(device.driverVendor, 30) : ''));
    const renderer = info?.auxAttributes?.glRenderer;
    if (renderer) parts.push('renderer=' + word(renderer, 80));
    if (!devices.length && !renderer) parts.push('gpu: not reported');
  } catch { parts.push('gpu: not reported'); }
  try {
    const switches = ['ozone-platform', 'ozone-platform-hint', 'use-gl', 'use-angle', 'use-vulkan', 'enable-features', 'disable-features']
      .map(name => app.commandLine?.hasSwitch?.(name) ? name + '=' + word(app.commandLine.getSwitchValue(name), 80) : '').filter(Boolean);
    for (const flag of ['disable-gpu', 'disable-gpu-compositing', 'disable-software-rasterizer', 'in-process-gpu']) if (app.commandLine?.hasSwitch?.(flag)) switches.push(flag);
    if (switches.length) parts.push('switches: ' + switches.join(' '));
  } catch { /* the line goes on without it */ }
  const session = /^(wayland|x11|tty|mir)$/i.test(env.XDG_SESSION_TYPE || '') ? env.XDG_SESSION_TYPE.toLowerCase() : (env.WAYLAND_DISPLAY ? 'wayland' : env.DISPLAY ? 'x11' : 'unknown');
  parts.push('session=' + session + (env.XDG_CURRENT_DESKTOP ? ' desktop=' + word(env.XDG_CURRENT_DESKTOP, 40) : ''));
  parts.push('electron=' + word(process.versions?.electron, 20) + ' chromium=' + word(process.versions?.chrome, 20));
  return parts.join('; ');
}

/**
 * Writes `drawingReport` to the log once the first reading can be believed (the same settling as the watch: after the first `gpu-info-update`, or `settleMs` after start),
 * and again when the watch says the answer changed (a fallback to software in the middle of a session). `record(kind, text)` is processErrors.record.
 */
function logDrawingState({ app, watch, record, platform = process.platform, env = process.env, settleMs = 2500, setTimer = setTimeout, clearTimer = clearTimeout, waitMs }) {
  if (platform !== 'linux' || !app || typeof record !== 'function') return () => {};
  let timer = null, done = false, stopped = false;
  const say = async reason => {
    if (stopped) return;
    const text = await drawingReport({ app, platform, env, software: watch ? watch.software() : null, waitMs, setTimer, clearTimer });
    if (!stopped && text) try { record('Drawing (' + reason + ')', text); } catch { /* a log that cannot be written changes nothing */ }
  };
  const first = () => { if (done || stopped) return; done = true; if (timer) clearTimer(timer); timer = null; app.removeListener?.('gpu-info-update', onInfo); void say('start'); };
  // the first gpu-info-update, plus a moment for the status to settle behind it (gpu-drawing's own reading waits the same way)
  const onInfo = () => { if (done || stopped) return; if (timer) clearTimer(timer); timer = setTimer(first, 400); timer?.unref?.(); };
  app.on?.('gpu-info-update', onInfo);
  timer = setTimer(first, settleMs); timer?.unref?.();   // the event may never come (a machine with no GPU process answers late or not at all)
  const unsubscribe = watch?.subscribe?.(() => { if (done) void say('changed'); });
  return () => { stopped = true; if (timer) clearTimer(timer); timer = null; app.removeListener?.('gpu-info-update', onInfo); try { unsubscribe?.(); } catch { /* already gone */ } };
}

let shared = null;
/** One watch for the whole process; made on first ask, after the app is ready. */
function sharedDrawingWatch(app = require('electron').app) { return shared ||= createDrawingWatch({ app }); }

module.exports = { softwareDrawingOf, createDrawingWatch, sharedDrawingWatch, drawingReport, logDrawingState };
