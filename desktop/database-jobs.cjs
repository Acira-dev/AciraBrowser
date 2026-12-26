'use strict';
// 14.7 (Windows report, 28 Nov: "on every boot the browser freezes and goes Not Responding for 10 s"): the work that reads or writes the WHOLE profile database
// ran on the main process's own thread, which is also the thread every window's messages wait on:
//   - every start, before the first window: PRAGMA quick_check (reads every page of browser.sqlite);
//   - once a day, 10 s after the start: the daily copy (a FULL checkpoint, then VACUUM INTO: the whole file read and written again).
// On a cold start (the first one after the computer boots) the file is not in memory and a real-time virus scanner looks at what is read and written, so these
// took seconds, and Windows marks a window whose thread does not answer for 5 s as Not Responding. Both now run on a worker thread (database-worker.cjs);
// main only waits for the answer, so its windows keep answering whatever the disk and the scanner do.
// A worker that cannot start or fails leaves the caller to do what it did before (check: the ordinary open inspects the file; copy: no copy today).
// Keep this file ASCII only.
const path = require('node:path');
const WORKER_FILE = path.join(__dirname, 'database-worker.cjs');

/** One job on a fresh worker thread; resolves with its answer, rejects when it cannot run or gives none within timeoutMs. `Worker` is for tests. */
function runJob(job, {timeoutMs = 300000, Worker = require('node:worker_threads').Worker} = {}) {
  return new Promise((resolve, reject) => {
    let worker = null, done = false;
    const finish = (error, value) => {
      if (done) return; done = true; clearTimeout(timer);
      // the answer is in: the worker has nothing left to do (a stopped one cannot hold the quit either)
      try { if (worker) void worker.terminate(); } catch { /* gone */ }
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('The database job took too long.')), timeoutMs);
    if (timer.unref) timer.unref();
    try { worker = new Worker(WORKER_FILE, {workerData: job}); } catch (error) { finish(error); return; }
    worker.once('message', message => message && message.error ? finish(new Error(message.error)) : finish(null, message));
    worker.once('error', error => finish(error));
    worker.once('exit', code => finish(new Error('The database job stopped (' + code + ').')));
  });
}

/** inspect() of `file` off the main thread. Resolves true only when the file is fine (or not there yet), so the open may skip its own look; false otherwise
 *  (newer, damaged, or the job could not run): the ordinary open then inspects and explains exactly as before. Never rejects. */
async function check(file, latest, options) {
  try { return (await runJob({kind: 'check', file, latest}, options)).ok === true; } catch { return false; }
}

/** A compacted copy of the live `file` written at `next` off the main thread (VACUUM INTO). Resolves when it is written; rejects on failure. */
async function copy(file, next, options) {
  const answer = await runJob({kind: 'copy', file, next}, options);
  if (!answer || answer.ok !== true) throw new Error('The copy was not written.');
  return answer.next;
}

module.exports = {check, copy, runJob, WORKER_FILE};
