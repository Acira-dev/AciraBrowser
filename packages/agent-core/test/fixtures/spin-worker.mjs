// Test double for the PDF worker: a parser that never finishes and never yields (a tight CPU loop), proving the hard kill.
// It writes a heartbeat (the current time) to the file named by SPIN_HEARTBEAT about every 20 ms, so the test can see when it stopped.
import { writeFileSync } from 'node:fs'

const file = process.env.SPIN_HEARTBEAT
let last = 0
for (;;) {
  const now = Date.now()
  if (file && now - last >= 20) {
    writeFileSync(file, String(now))
    last = now
  }
}
