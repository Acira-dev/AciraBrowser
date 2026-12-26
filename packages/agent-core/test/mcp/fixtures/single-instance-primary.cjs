'use strict'
// Test fixture (run with Electron): a stand-in for the running Acira. It takes Electron's single-instance lock for the user-data folder it is given
// and writes what happens to a log: "primary" when it got the lock, "secondary" when it did not, and one "second-instance" line for every other
// program that asked for the same lock. The bridge process must never show up there.
const { app } = require('electron')
const fs = require('node:fs')

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3)
const dir = arg('data')
const log = arg('log')
app.setPath('userData', dir)
const got = app.requestSingleInstanceLock()
fs.appendFileSync(log, got ? 'primary\n' : 'secondary\n')
if (!got) app.quit()
app.on('second-instance', (_event, argv) => fs.appendFileSync(log, `second-instance ${argv.join(' ')}\n`))
app.on('window-all-closed', () => undefined)
setTimeout(() => app.quit(), 60_000).unref()
