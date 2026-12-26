'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
/* What the agent keeps for a browser profile (chats, tasks, recordings, attached files, memory, rules, schedules, its sign-in) goes when the profile is removed: "deleted from this computer".
 *
 * The profile's id is written to a small list before the removal is committed and leaves it only when nothing of it is left, so an Acira that closed in the middle finishes at the next start.
 * On that start an id that is still one of the browser's profiles is taken off the list and nothing of it is touched: its removal never reached the disk, the person still has the profile.
 * The agent itself is reached through its one door (agent-gate.cjs): with no agent on this computer nothing is loaded and nothing is written but the list. */
const fs = require('node:fs');
const path = require('node:path');

const FILE = 'removed-profiles.json';
const valid = id => typeof id === 'string' && id.length > 0 && id.length <= 200;

/** @param {{userData: string, agent: {stopProfile(id: string): void, eraseProfile(id: string): Promise<boolean>, keepsData(): boolean}, log?: (message: string) => void}} options */
function createRemovedProfiles({userData, agent, log = () => {}}) {
  const file = path.join(userData, FILE);
  const read = () => { try { const list = JSON.parse(fs.readFileSync(file, 'utf8')).profiles; return Array.isArray(list) ? [...new Set(list.filter(valid))] : []; } catch { return []; } };
  const write = list => {
    try {
      if (!list.length) { fs.rmSync(file, {force: true}); return; }
      fs.writeFileSync(file + '.tmp', JSON.stringify({profiles: list}));
      fs.renameSync(file + '.tmp', file);
    } catch (error) { log(`the list of removed profiles could not be written: ${error.message}`); }
  };
  const drop = id => { const list = read(); if (list.includes(id)) write(list.filter(item => item !== id)); };

  /** Erases it now. Throws when something is left: the id stays on the list and the next start tries again. */
  async function erase(id) {
    if (!await agent.eraseProfile(id)) throw new Error('something the agent kept is still in use; the next start removes it');
    drop(id);
  }
  return {
    waiting: read,
    /** The agent has something on this computer (whatever its switch says): the question before a removal then names it. */
    keepsData: () => agent.keepsData(),
    /** Its tasks stop before its pages close. */
    stop(id) { try { agent.stopProfile(id); } catch (error) { log(`the tasks of a removed profile: ${error.message}`); } },
    /** The removal is about to be committed. */
    note(id) { if (valid(id) && agent.keepsData()) write([...new Set([...read(), id])]); },
    erase,
    /** The next start: `profiles` are the ids of the profiles the browser has. */
    async finish(profiles) {
      const have = new Set(profiles);
      for (const id of read()) {
        if (have.has(id)) { drop(id); continue; }
        try { await erase(id); } catch (error) { log(`a removed profile is not fully erased yet: ${error.message}`); }
      }
    }
  };
}

module.exports = {createRemovedProfiles, FILE};
