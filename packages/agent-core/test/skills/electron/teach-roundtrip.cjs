// SPDX-License-Identifier: AGPL-3.0-only
// Real-browser round trip for "Teach by showing". Run with the browser's own Electron:
//   electron.exe teach-roundtrip.cjs <config.json>   (config: {bundlePath, outPath, userData, formUrl, loginUrl, secretsUrl, overlayUrl})
// (URLs go through a config file: Electron/Chromium mis-handles several URL-like command-line arguments and exits at once.)
// A hidden window loads each page, the TeachRecorder (bundled from src/skills/teach) attaches through webContents.debugger,
// and the script plays the USER with real trusted input (CDP Input.*: isTrusted === true), like a person at the keyboard.
// It writes the recorded steps to <out.json>. It never touches the repo or a real profile (userData is a temp dir).
'use strict'
const fs = require('node:fs')
const { app, BrowserWindow } = require('electron')

const { bundlePath, outPath, userData, formUrl, loginUrl, secretsUrl, overlayUrl } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
// Electron is a GUI process on Windows: console output is not captured, so progress goes to <out>.log (the test prints it on failure).
const log = (m) => {
  try {
    fs.appendFileSync(`${outPath}.log`, `${m}\n`)
  } catch {
    /* ignore */
  }
}
log(`start ${process.argv.length - 2} arg`)
process.on('uncaughtException', (e) => {
  log(`uncaught ${e && e.stack}`)
  process.exit(3)
})
// Closing a scenario's window must not quit the app (Electron's default when the last window closes).
app.on('window-all-closed', () => {})
app.setPath('userData', userData)
app.commandLine.appendSwitch('disable-gpu')
// The fixture sites live at <site>-fx.test:<port> (public-looking names, so the classifier does not call them private network);
// map them to the loopback server like Q's harness does.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP *-fx.test 127.0.0.1')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const out = { form: null, login: null, secrets: null, overlay: null, errors: [] }
const save = () => fs.writeFileSync(outPath, JSON.stringify(out, null, 1))

function transportFor(wc) {
  const listeners = new Set()
  return {
    send: (method, params, sessionId) => wc.debugger.sendCommand(method, params, sessionId),
    on(event, handler) {
      const f = (_e, method, params, sessionId) => {
        if (method === event) handler(params, sessionId || '')
      }
      wc.debugger.on('message', f)
      listeners.add(f)
      return () => {
        wc.debugger.removeListener('message', f)
        listeners.delete(f)
      }
    },
    epoch: () => 1,
    release() {
      for (const f of listeners) wc.debugger.removeListener('message', f)
      listeners.clear()
    },
  }
}

function driver(wc) {
  const cdp = (m, p) => wc.debugger.sendCommand(m, p)
  const evalMain = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value
  const center = (sel) => evalMain(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  const clickPoint = async (p) => {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 })
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 })
    await sleep(60)
  }
  const click = async (sel) => clickPoint(await center(sel))
  const key = async (k, code, vk) => {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
    await sleep(60)
  }
  const typeInto = async (sel, text) => {
    await click(sel)
    await cdp('Input.insertText', { text })
    await sleep(30)
    await key('Tab', 'Tab', 9) // leaves the field: the browser fires `change`, like a person moving on
  }
  const selectByArrow = async (sel) => {
    await evalMain(`document.querySelector(${JSON.stringify(sel)}).focus()`)
    await key('ArrowDown', 'ArrowDown', 40)
    // macOS: ArrowDown on a closed select only OPENS its native menu (the value does not change, no `change` event; measured: three trusted keydowns reached the select, selectedIndex stayed 0). Typing the first letters of
    // an option (type-ahead) changes the value of a focused closed select on every system, as a person at the keyboard can.
    if (process.platform === 'darwin') {
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'B', code: 'KeyB', text: 'B', unmodifiedText: 'B', windowsVirtualKeyCode: 66, nativeVirtualKeyCode: 11 })
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'B', code: 'KeyB', windowsVirtualKeyCode: 66, nativeVirtualKeyCode: 11 })
      await sleep(200)
    }
  }
  return { cdp, evalMain, click, clickPoint, key, typeInto, selectByArrow }
}

async function scenario(name, url, play) {
  log(`scenario ${name}`)
  const win = new BrowserWindow({ show: false, width: 1100, height: 900, webPreferences: { backgroundThrottling: false } })
  const wc = win.webContents
  wc.on('did-start-loading', () => log('start-loading'))
  wc.on('did-fail-load', (_e, code, desc, u) => log(`fail-load ${code} ${desc} ${u}`))
  wc.on('did-finish-load', () => log('finish-load'))
  wc.on('dom-ready', () => log('dom-ready'))
  await win.loadURL(url)
  log(`loaded ${name}`)
  wc.debugger.attach('1.3')
  await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  const { TeachRecorder } = require(bundlePath)
  const rec = new TeachRecorder({ transport: transportFor(wc), startUrl: wc.getURL() })
  await rec.start()
  await sleep(150)
  const d = driver(wc)
  let extra = null
  try {
    extra = (await play(d, wc)) ?? null
  } catch (e) {
    out.errors.push(`${name}: ${e && e.message}`)
  }
  await sleep(400)
  const steps = await rec.stop()
  out[name] = { steps, finalUrl: wc.getURL(), startUrl: rec.startUrl(), extra }
  win.destroy()
}

app.whenReady().then(async () => {
  try {
    // Q's contact form: name, email, topic (select), message (textarea), a checkbox, Submit.
    await scenario('form', formUrl, async (d, wc) => {
      await d.typeInto('#name', 'Ada Lovelace')
      await d.typeInto('#email', 'ada@example.com')
      await d.selectByArrow('#topic')
      await d.typeInto('#msg', 'Please call me about invoice 42.')
      await d.click('input[name=updates]')
      await d.click('button[type=submit]')
      for (let i = 0; i < 40 && !/\/submit/.test(wc.getURL()); i++) await sleep(100)
      await sleep(300)
    })
    // Q's login fixture: the user types the FIXTURE password (never real) and signs in.
    await scenario('login', loginUrl, async (d, wc) => {
      await d.typeInto('#u', 'demo@login.test')
      await d.typeInto('#p', 'fixture-pass-123')
      await d.click('button[type=submit]')
      for (let i = 0; i < 40 && !/\/otp/.test(wc.getURL()); i++) await sleep(100)
      await sleep(300)
    })
    // A page full of every kind of secret field, plus ordinary ones.
    await scenario('secrets', secretsUrl, async (d) => {
      await d.typeInto('#nick', 'ada99')
      await d.typeInto('#pw', 'Sup3r-Secret-Pw!')
      await d.typeInto('#cc', '4242424242424242')
      await d.typeInto('#cvv', '737')
      await d.typeInto('#otp', '424242')
      await d.typeInto('#ssn', '078-05-1120')
      await d.typeInto('#word', 'plain visible text')
      await d.click('#next')
    })
    // Acira's own on-page UI (host element marked data-acira-overlay: plain DOM, an open and a closed shadow root): the person
    // pressing Stop / Cancel or typing in it is talking to Acira, not doing the task. Only 'Add note' and 'Done' are steps.
    await scenario('overlay', overlayUrl, async (d) => {
      const at = async (w) => d.clickPoint(await d.evalMain(`window.__pos(${JSON.stringify(w)})`))
      await d.click('#note')
      await at('stop')
      await at('open')
      await at('closed')
      await at('openInput')
      await d.cdp('Input.insertText', { text: 'hello overlay' })
      await d.key('Tab', 'Tab', 9)
      await d.click('#done')
      return d.evalMain('window.__clicks')
    })
  } catch (e) {
    out.errors.push(String(e && e.stack ? e.stack : e))
  }
  save()
  app.exit(0)
})

setTimeout(() => {
  out.errors.push('timeout')
  try { save() } catch { /* ignore */ }
  app.exit(2)
}, 80000)
