'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { softwareDrawingOf, createDrawingWatch } = require(process.env.GPU_DRAWING_PATH || '../desktop/gpu-drawing.cjs');   // GPU_DRAWING_PATH: run the same tests against another copy (the tree before the fix)

test('software drawing is read from the compositing word only', () => {
  assert.equal(softwareDrawingOf({ gpu_compositing: 'enabled', webgl: 'enabled' }), false);
  assert.equal(softwareDrawingOf({ gpu_compositing: 'enabled_on' }), false);
  assert.equal(softwareDrawingOf({ gpu_compositing: 'disabled_software', webgl: 'disabled_off' }), true);
  assert.equal(softwareDrawingOf({ gpu_compositing: 'unavailable_software' }), true);
  assert.equal(softwareDrawingOf({ gpu_compositing: 'disabled_off' }), true);
  // a status that says nothing changes nothing
  for (const nothing of [undefined, null, {}, { gpu_compositing: '' }, { gpu_compositing: 3 }, 'x', []]) assert.equal(softwareDrawingOf(nothing), false);
});

function fakeApp(status) {
  const app = new EventEmitter();
  app.status = status;
  app.getGPUFeatureStatus = () => { if (app.status instanceof Error) throw app.status; return app.status; };
  return app;
}
function fakeTimers() {
  const pending = new Map();
  let next = 1;
  return {
    setTimer: (fn) => { const id = next++; pending.set(id, fn); return { id, unref() {} }; },
    clearTimer: (handle) => { if (handle) pending.delete(handle.id); },
    fire() { for (const [id, fn] of [...pending]) { pending.delete(id); fn(); } },
    count: () => pending.size
  };
}

test('the watch reads the status at start: a normal GPU is not software; no GPU is, once the first reading has settled or something certain says so', () => {
  assert.equal(createDrawingWatch({ app: fakeApp({ gpu_compositing: 'enabled' }) }).software(), false);
  assert.equal(createDrawingWatch({ app: fakeApp(new Error('before ready')) }).software(), false);
  // "software" at start is not believed yet (see the next test) ...
  const timers = fakeTimers(), app = fakeApp({ gpu_compositing: 'disabled_software' });
  const watch = createDrawingWatch({ app, ...timers }), told = [];
  watch.subscribe(software => told.push(software));
  assert.equal(watch.software(), false, 'a software reading before the first gpu-info-update is not trusted');
  assert.equal(timers.count(), 1, 'it is read again after the settle');
  timers.fire();
  assert.equal(watch.software(), true, 'still software after the settle: now it is');
  assert.deepEqual(told, [true]);
  // ... unless something certain says there is no GPU: then it is believed at once, with nothing to look at again
  for (const certain of [
    a => { a.commandLine = { hasSwitch: name => name === 'disable-gpu' }; },
    a => { a.commandLine = { hasSwitch: name => name === 'disable-gpu-compositing' }; },
    a => { a.isHardwareAccelerationEnabled = () => false; }
  ]) {
    const noGpu = fakeApp({ gpu_compositing: 'disabled_software' }); certain(noGpu);
    const t = fakeTimers(), w = createDrawingWatch({ app: noGpu, ...t });
    assert.equal(w.software(), true);
    assert.equal(t.count(), 0);
  }
  // a certain switch does not turn a normal GPU's reading into software
  const normal = fakeApp({ gpu_compositing: 'enabled' }); normal.commandLine = { hasSwitch: () => false }; normal.isHardwareAccelerationEnabled = () => true;
  assert.equal(createDrawingWatch({ app: normal }).software(), false);
});

test('a normal GPU never says software: the pre-init status of the first ~300 ms of a launch is not believed (13.5 final run: Reduce motion was on for 1.7 s)', () => {
  // measured on the tree: gpu_compositing says disabled_software at 160-220 ms, gpu-info-update at 250-310 ms, "enabled" 50 ms later
  const app = fakeApp({ gpu_compositing: 'disabled_software' }), timers = fakeTimers();
  const watch = createDrawingWatch({ app, ...timers }), told = [];
  watch.subscribe(software => told.push(software));
  assert.equal(watch.software(), false, 'what a window asks for at start (the preload reads this synchronously)');
  app.status = { gpu_compositing: 'enabled' };
  app.emit('gpu-info-update');
  assert.equal(timers.count(), 1, 'the event restarts the one settle timer, it does not add another');
  assert.equal(watch.software(), false);
  timers.fire();
  assert.equal(watch.software(), false);
  assert.deepEqual(told, [], 'nobody is ever told "software"');
});

test('a fallback to software mid-session is told once, after Chromium has settled', () => {
  const app = fakeApp({ gpu_compositing: 'enabled' }), timers = fakeTimers();
  const watch = createDrawingWatch({ app, ...timers }), told = [];
  watch.subscribe(software => told.push(software));
  // the GPU process dies: nothing is said until the status has changed
  app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' });
  assert.equal(timers.count(), 1);
  timers.fire();
  assert.deepEqual(told, [], 'status still says enabled: no change, no message');
  app.status = { gpu_compositing: 'disabled_software' };
  app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' });
  app.emit('gpu-info-update');
  assert.equal(timers.count(), 1, 'two events in a row make one read');
  timers.fire();
  assert.deepEqual(told, [true]);
  assert.equal(watch.software(), true);
  timers.fire();
  assert.deepEqual(told, [true], 'nothing new, nothing said');
  // and back, if the GPU comes back
  app.status = { gpu_compositing: 'enabled' };
  app.emit('gpu-info-update'); timers.fire();
  assert.deepEqual(told, [true, false]);
});

test('other processes going away, a throwing listener and a stopped watch change nothing', () => {
  const app = fakeApp({ gpu_compositing: 'enabled' }), timers = fakeTimers();
  app.status = { gpu_compositing: 'disabled_software' }; app.commandLine = { hasSwitch: name => name === 'disable-gpu' };   // software from the start, for certain
  const watch = createDrawingWatch({ app, ...timers }), told = [];
  assert.equal(watch.software(), true);
  app.emit('child-process-gone', {}, { type: 'Utility' });
  assert.equal(timers.count(), 0, 'a utility process is not the GPU');
  watch.subscribe(() => { throw new Error('bad listener'); });
  watch.subscribe(software => told.push(software));
  app.status = { gpu_compositing: 'enabled' };
  app.emit('gpu-info-update'); timers.fire();
  assert.deepEqual(told, [false], 'the second listener still hears it');
  watch.dispose();
  assert.equal(app.listenerCount('gpu-info-update'), 0);
  assert.equal(app.listenerCount('child-process-gone'), 0);
});

// ---- Beta 15 (Linux): the one line in main.log that says how this machine draws ----
const { drawingReport, logDrawingState } = require(process.env.GPU_DRAWING_PATH || '../desktop/gpu-drawing.cjs');

function reportApp({ info, status = { gpu_compositing: 'enabled', webgl: 'enabled', video_decode: 'disabled_software' }, switches = {}, accel = true } = {}) {
  const app = fakeApp(status);
  app.isHardwareAccelerationEnabled = () => accel;
  app.getGPUInfo = async () => { if (info instanceof Error) throw info; return info; };
  app.commandLine = { hasSwitch: name => name in switches, getSwitchValue: name => String(switches[name] ?? '') };
  return app;
}

test('the drawing line holds the feature words, the device, the display server and the switches, and nothing personal', async () => {
  const app = reportApp({ info: { gpuDevice: [{ active: true, vendorId: 32902, deviceId: 18086, driverVendor: 'Mesa' }], auxAttributes: { glRenderer: 'llvmpipe (LLVM 15.0.7, 128 bits)' } }, switches: { 'ozone-platform': 'wayland', 'disable-gpu': '' } });
  const text = await drawingReport({ app, platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'sway', HOME: '/home/someone', USER: 'someone' }, software: true });
  assert.match(text, /features: gpu_compositing=enabled video_decode=disabled_software webgl=enabled/);
  assert.match(text, /software=true/);
  assert.match(text, /hardwareAcceleration=true/);
  assert.match(text, /gpu\(active\)=32902:18086 Mesa/);
  assert.match(text, /renderer=llvmpipe \(LLVM 15\.0\.7, 128 bits\)/);
  assert.match(text, /switches: ozone-platform=wayland disable-gpu/);
  assert.match(text, /session=wayland desktop=sway/);
  assert.doesNotMatch(text, /someone|\/home/);
});

test('the drawing line says nothing off Linux, survives a failing graphics query and a silent one, and keeps unsafe characters out', async () => {
  assert.equal(await drawingReport({ app: reportApp({ info: {} }), platform: 'darwin' }), '');
  assert.equal(await drawingReport({ app: reportApp({ info: {} }), platform: 'win32' }), '');
  assert.match(await drawingReport({ app: reportApp({ info: new Error('boom') }), platform: 'linux', env: {} }), /gpu: not reported.*session=unknown/);
  const fake = fakeTimers();
  const never = reportApp({}); never.getGPUInfo = () => new Promise(() => {});
  const pending = drawingReport({ app: never, platform: 'linux', env: { DISPLAY: ':0' }, waitMs: 5, ...fake });
  fake.fire();
  assert.match(await pending, /gpu: not reported.*session=x11/);
  const odd = await drawingReport({ app: reportApp({ info: { auxAttributes: { glRenderer: 'a\nb "c" /home/x' } } }), platform: 'linux', env: { XDG_CURRENT_DESKTOP: 'KDE\nplasma;rm -rf' } });
  assert.doesNotMatch(odd, /\n/);
  assert.doesNotMatch(odd, /;rm|"c"/);
  const broken = reportApp({ info: {}, status: new Error('before ready') }); broken.isHardwareAccelerationEnabled = () => { throw new Error('x'); };
  assert.match(await drawingReport({ app: broken, platform: 'linux', env: {} }), /features: unknown/);
});

test('the line is written once, after the first gpu-info-update has settled (or after the wait when it never comes), and again only when the answer changes', async () => {
  const wrote = [];
  const timers = fakeTimers(), app = reportApp({ info: { gpuDevice: [] } }), watch = createDrawingWatch({ app, ...timers });
  const stop = logDrawingState({ app, watch, platform: 'linux', env: {}, record: (kind, text) => wrote.push({ kind, text }), ...timers });
  assert.equal(wrote.length, 0, 'nothing is written at once: the first reading may still be the one before the graphics process reported in');
  app.emit('gpu-info-update');
  app.emit('gpu-info-update');
  timers.fire(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(wrote.length, 1);
  assert.equal(wrote[0].kind, 'Drawing (start)');
  assert.match(wrote[0].text, /gpu_compositing=enabled/);
  timers.fire(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(wrote.length, 1, 'no second line while nothing changed');
  app.status = { gpu_compositing: 'disabled_software' };   // a fallback to software in the middle of a session
  app.emit('child-process-gone', {}, { type: 'GPU' });
  timers.fire(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(wrote.length, 2);
  assert.equal(wrote[1].kind, 'Drawing (changed)');
  assert.match(wrote[1].text, /software=true/);
  stop();
  assert.equal(watch.listening(), 0);
  watch.dispose();
});

test('without the event the line still comes, off Linux nothing is listened for, and a log that cannot be written changes nothing', async () => {
  const timers = fakeTimers(), wrote = [], app = reportApp({ info: {} });
  logDrawingState({ app, platform: 'linux', env: {}, record: (kind, text) => wrote.push(kind), ...timers });
  timers.fire(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(wrote, ['Drawing (start)']);
  const quiet = reportApp({ info: {} });
  logDrawingState({ app: quiet, platform: 'darwin', record: () => assert.fail('nothing is written on a Mac'), ...timers });
  logDrawingState({ app: quiet, platform: 'win32', record: () => assert.fail('nothing is written on Windows'), ...timers });
  assert.equal(quiet.listenerCount('gpu-info-update'), 0);
  const throwing = reportApp({ info: {} });
  logDrawingState({ app: throwing, platform: 'linux', env: {}, record: () => { throw new Error('disk full'); }, ...timers });
  timers.fire(); await new Promise(resolve => setImmediate(resolve));
});

test('main.cjs writes it on Linux only, once per process, through the main.log recorder', () => {
  const main = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'desktop', 'main.cjs'), 'utf8');
  const hook = main.split('\n').find(line => line.includes('logDrawingState'));
  assert.ok(hook, 'main.cjs starts the drawing line');
  assert.match(hook, /process\.platform!=='linux'\)return/);
  assert.match(hook, /processErrors\.record\(kind,text\)/);
  assert.equal(main.split('logDrawingState').length - 1, 1, 'one place starts it, so one line per launch');
});
