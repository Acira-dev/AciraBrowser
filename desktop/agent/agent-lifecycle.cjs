// SPDX-License-Identifier: AGPL-3.0-only
/* One agent per process (agent-main.cjs ensureAgent / peek / dispose).
 *
 * The agent can be switched OFF and ON again in one run. OFF (panel.cjs shutDownAgentCore) disposes it, and that takes a while: runs get up to 4 s, then the core,
 * the store and the phone listener close. Before, the agent stayed `current` until the very end of its dispose, so:
 *  - an ON (or a panel opening) inside that window was handed the dying agent: its IPC handlers were removed a moment later and the panel stayed broken
 *    ("No handler registered") until its window closed; the background wake was skipped too, because peek() still answered;
 *  - a second OFF (one per window: each panel follows the organisation's policy) disposed the same agent again, at the same time.
 * Now a dispose is single-flight per agent, the agent stops being `current` the moment its dispose starts, and a start waits for a dispose under way
 * (a new start beside the old one's teardown registers the same IPC handlers twice).
 */
'use strict';

/** @param {(...args: any[]) => Promise<any>} start */
function createAgentLifecycle(start) {
  let current = null;
  let starting = null;
  let stopping = null;
  const disposals = new WeakMap();

  /** Starts the agent once. Concurrent callers share one start; a failed start can be retried; a dispose under way is waited for first. */
  function ensure(...args) {
    if (stopping) return stopping.then(() => ensure(...args));
    if (current) return Promise.resolve(current);
    if (!starting) {
      const mine = Promise.resolve()
        .then(() => start(...args))
        .then((agent) => { if (starting === mine) starting = null; current = agent; return agent; },
          (error) => { if (starting === mine) starting = null; throw error; });
      starting = mine;
    }
    return starting;
  }

  /** The running agent, or null (not started, or being disposed). No start is triggered. */
  const peek = () => current;

  /** Disposes `agent` once: a second call gets the first call's promise. `body` must not throw (agent-main's catches every step). */
  function stop(agent, body) {
    if (disposals.has(agent)) return disposals.get(agent);
    if (current === agent) current = null;
    const done = Promise.resolve().then(body).catch(() => undefined).then(() => { if (stopping === done) stopping = null; });
    disposals.set(agent, done);
    stopping = done;
    return done;
  }

  /**
   * Runs `body` with the running agent, or with null while there is none: a start or a dispose under way is waited for first, and a start asked for while `body(null)` works waits until it is done
   * (it has the agent's files to itself).
   */
  function between(body) {
    if (stopping) return stopping.then(() => between(body));
    if (starting) return starting.then(() => between(body), () => between(body));
    if (current) { const agent = current; return Promise.resolve().then(() => body(agent)); }
    const work = Promise.resolve().then(() => body(null));
    const done = work.then(() => undefined, () => undefined).then(() => { if (stopping === done) stopping = null; });
    stopping = done;
    return work;
  }

  return { ensure, peek, stop, between };
}

module.exports = { createAgentLifecycle };
