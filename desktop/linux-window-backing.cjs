'use strict';
/* Linux on X11: when a window grows (Maximise, a half tile, a resize by the edge), the X server fills the new part with the window's "back pixel" before the app can draw it. The engine
   sets that pixel once, when it makes the window, from the desktop theme's window colour: nearly white under a light desktop theme, so a dark Acira flashed white there. No Electron call
   changes it (proven with the app stopped during the resize: the constructor's backgroundColor, setBackgroundColor, nativeTheme.themeSource, a view over the window). So it is set here
   with the one X request that does, ChangeWindowAttributes with CWBackPixel.

   The limits this file keeps, each held by a test (tests/linux-window-backing.test.cjs):
   - the local display only, over its unix socket; a DISPLAY that names a host (or TCP) is skipped;
   - the access cookie is read only from where Xlib reads it ($XAUTHORITY, else $HOME/.Xauthority), only an entry Xlib would use for this machine; it is never logged, kept, or written
     anywhere but that socket;
   - after the connection's setup, one request: ChangeWindowAttributes(this window's own X id, CWBackPixel). Then the sending side is closed; the server closing the connection with
     no error before it is the "taken";
   - asynchronous, ended after DEFAULT_TIMEOUT at the latest, the socket destroyed; nothing here throws or rejects, so no window and no start depends on it;
   - never on Mac or Windows, never on a Wayland session unless Chromium was told to use X11 (an XWayland window), and never for a handle that is not an X window's;
   - only when the colour changes: nothing runs or stays open at rest. */
const net = require('node:net'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { waylandSession } = require('./pointer-point.cjs');

const DEFAULT_TIMEOUT = 1000;
/* A setup answer is a few kilobytes; anything past this is not an X server. */
const MOST_REPLY = 1 << 20;
/* X resource ids a client makes start far above this; the handle of a native Wayland window is a small counter, and the server's own windows (the root) lie below it too. */
const FIRST_CLIENT_ID = 0x10000;
const AUTH_NAME = 'MIT-MAGIC-COOKIE-1', FAMILY_LOCAL = 256, FAMILY_WILD = 0xffff;
const pad = size => (4 - size % 4) % 4;

/* '#rgb', '#rrggbb' or 'rgb(r, g, b)' as an opaque 0xAARRGGBB pixel; anything else (a see-through colour, a colour function) gives null. */
function backPixel(colour) {
  const text = String(colour || '').trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text), long = /^#([0-9a-f]{6})$/i.exec(text), rgb = /^rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)$/i.exec(text);
  let value = null;
  if (short) value = parseInt(short.slice(1).map(digit => digit + digit).join(''), 16);
  else if (long) value = parseInt(long[1], 16);
  else if (rgb && rgb.slice(1).every(part => Number(part) <= 255)) value = Number(rgb[1]) * 0x10000 + Number(rgb[2]) * 0x100 + Number(rgb[3]);
  return value === null ? null : 0xff000000 + value;
}

/* The local display only: ':0', ':99.0' or 'unix:1', as its unix socket. Anything that names a host or a protocol gives null. */
function localDisplay(value) {
  const found = /^(?:unix)?:(\d{1,5})(?:\.\d{1,3})?$/.exec(String(value || ''));
  return found ? { number: found[1], to: { path: `/tmp/.X11-unix/X${found[1]}` } } : null;
}

/* Where Xlib looks (libXau's XauFileName): $XAUTHORITY, else $HOME/.Xauthority, else nowhere. */
const authorityFile = env => env.XAUTHORITY !== undefined ? env.XAUTHORITY : env.HOME ? path.join(env.HOME, '.Xauthority') : '';

/* The cookie Xlib would use from such a file (entries of a 16-bit family and four counted strings, big endian): the first one for this display's number (or any number) that is
   either this machine's local entry or a wildcard one. Another machine's entry is never used. */
function displayCookie(bytes, number, hostname) {
  let at = 0;
  const counted = () => { const size = bytes.readUInt16BE(at), part = bytes.subarray(at + 2, at + 2 + size); if (part.length !== size) throw new RangeError('cut short'); at += 2 + size; return part; };
  try {
    while (at + 2 <= bytes.length) {
      const family = bytes.readUInt16BE(at); at += 2;
      const address = counted().toString(), display = counted().toString(), name = counted().toString(), data = counted();
      if (name === AUTH_NAME && (!display || display === number) && (family === FAMILY_WILD || family === FAMILY_LOCAL && address === hostname)) return data;
    }
  } catch { /* a damaged file */ }
  return null;
}

function setupRequest(cookie) {
  const name = Buffer.from(cookie ? AUTH_NAME : ''), data = cookie || Buffer.alloc(0), head = Buffer.alloc(12);
  head[0] = 0x6c;/* little endian */ head.writeUInt16LE(11, 2); head.writeUInt16LE(name.length, 6); head.writeUInt16LE(data.length, 8);
  return Buffer.concat([head, name, Buffer.alloc(pad(name.length)), data, Buffer.alloc(pad(data.length))]);
}

/* ChangeWindowAttributes(window, value mask CWBackPixel, the pixel). */
function backPixelRequest(id, pixel) {
  const bytes = Buffer.alloc(16);
  bytes[0] = 2; bytes.writeUInt16LE(4, 2); bytes.writeUInt32LE(id, 4); bytes.writeUInt32LE(2, 8); bytes.writeUInt32LE(pixel, 12);
  return bytes;
}

function send({ to, cookie, id, pixel, connect, timeout }) {
  return new Promise(resolve => {
    let socket, timer, heard = Buffer.alloc(0), accepted = false, done = false;
    const finish = result => { if (done) return; done = true; clearTimeout(timer); try { socket?.destroy(); } catch { /* already gone */ } resolve(result); };
    try {
      timer = setTimeout(() => finish(false), timeout); timer.unref?.();
      socket = connect(to);
      socket.on('error', () => finish(false));
      socket.on('close', () => finish(accepted && heard.length === 0));
      socket.on('data', chunk => {
        try {
          heard = Buffer.concat([heard, chunk]);
          if (heard.length > MOST_REPLY) return finish(false);
          if (!accepted) {
            if (heard.length < 8) return;
            if (heard[0] !== 1) return finish(false);/* refused, or asking for more authentication */
            const size = 8 + heard.readUInt16LE(6) * 4;
            if (heard.length < size) return;
            accepted = true; heard = heard.subarray(size);
            socket.end(backPixelRequest(id, pixel));
          }
          /* what can come now is 32 bytes a packet: 0 is an error (our request refused); an event the server sends to every client is passed over */
          while (heard.length >= 32) { if (heard[0] === 0) return finish(false); heard = heard.subarray(32); }
        } catch { finish(false); }
      });
      socket.write(setupRequest(cookie));
    } catch { finish(false); }
  });
}

function createWindowBacking({ platform = process.platform, env = process.env, connect = options => net.connect(options), read = file => fs.readFileSync(file), hostname = () => os.hostname(), timeout = DEFAULT_TIMEOUT } = {}) {
  const wanted = new Map();
  let queue = Promise.resolve();
  const nothing = () => Promise.resolve(false);
  /* ozone: the --ozone-platform (or -hint) value Chromium was given, '' when none. Resolves true when the server took the colour, false otherwise; never rejects. */
  return function setBacking(window, colour, ozone = '') {
    try {
      if (platform !== 'linux' || waylandSession({ platform, env, ozone })) return nothing();
      const id = window.getNativeWindowHandle().readUInt32LE(0), pixel = backPixel(colour), display = localDisplay(env.DISPLAY);
      if (id < FIRST_CLIENT_ID || pixel === null || !display || wanted.get(id) === pixel) return nothing();
      wanted.set(id, pixel);
      /* one at a time, in the order asked, so the last colour asked is the one that stays */
      const result = queue.then(async () => {
        let cookie = null;
        try { const file = authorityFile(env); if (file) cookie = displayCookie(read(file), display.number, hostname()); } catch { /* no file: a server that asks for none */ }
        const taken = await send({ to: display.to, cookie, id, pixel, connect, timeout });
        if (!taken && wanted.get(id) === pixel) wanted.delete(id);/* the next call tries again */
        return taken;
      });
      queue = result.catch(() => false);
      return queue;
    } catch { return nothing(); }
  };
}

module.exports = { createWindowBacking, setBacking: createWindowBacking(), backPixel, localDisplay, authorityFile, displayCookie, DEFAULT_TIMEOUT };
