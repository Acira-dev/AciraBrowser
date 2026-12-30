'use strict';
// One picture's text on a Mac, in a short-lived process of its own (desktop/shot-text.cjs starts it): Vision's models and the unpacked picture go back to the system when it ends, and a fault in them never touches Acira.
// It loads the one native module main names, gets the picture and answers twice: the small reader's lines at once, then the exact ones, when main says go (`wait`: another process may be having the exact reader
// prepared, which takes the system about a minute the first time on a Mac; afterwards it takes half a second). No network, no disk.
if (process.parentPort) process.parentPort.once('message', event => {
  const { addon, wait } = event.data, png = Buffer.from(event.data.png), read = quick => { try { return require(addon).readText(png, quick); } catch { return null; /* it could not be read */ } };
  const exact = () => { process.parentPort.postMessage({ lines: read(false) }); setTimeout(() => process.exit(0), 5000).unref(); };
  if (!wait) { exact(); return; }
  process.parentPort.once('message', exact); process.parentPort.postMessage({ quick: true, lines: read(true) });
});
