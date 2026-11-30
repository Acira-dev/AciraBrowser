'use strict';
// Runs on a worker thread (database-jobs.cjs), never on the main process's own thread: the work on the profile database that reads or writes the WHOLE
// file. One job per worker, its answer is the first message. Keep this file ASCII only.
//   check: database.cjs inspect() (a read-only look: user_version, then PRAGMA quick_check, which reads every page). Answers {ok:true}, or {ok:false, code}.
//   copy:  a complete, compacted copy of the live file at `target`, through its own read-only connection: VACUUM INTO `target`.next, then renamed. The
//          main process keeps writing meanwhile (the file is in WAL mode, so a reader never blocks it). Answers {ok:true, next} once `next` is written;
//          main moves it into place (database-backups.cjs takeLater), so a copy that is no longer wanted is never put there.
const {parentPort, workerData} = require('node:worker_threads');
const fs = require('node:fs');

function copy({file, next}) {
  const {DatabaseSync} = require('node:sqlite');
  fs.rmSync(next, {force: true});
  const db = new DatabaseSync(file, {readOnly: true});
  try {
    db.exec('PRAGMA busy_timeout=3000;');
    db.exec("VACUUM INTO '" + String(next).replaceAll("'", "''") + "'");
  } finally { try { db.close(); } catch { /* closed */ } }
  return {ok: true, next};
}

function run(job) {
  if (job && job.kind === 'check') {
    try { require('./database.cjs').inspect(job.file, job.latest); return {ok: true}; }
    catch (error) { return {ok: false, code: String(error && error.code || ''), message: String(error && error.message || error).slice(0, 300)}; }
  }
  if (job && job.kind === 'copy') return copy(job);
  return {error: 'Unknown database job.'};
}

if (parentPort) {
  let answer;
  try { answer = run(workerData); } catch (error) { answer = {error: String(error && error.message || error).slice(0, 300)}; }
  parentPort.postMessage(answer);
}

module.exports = {run};
