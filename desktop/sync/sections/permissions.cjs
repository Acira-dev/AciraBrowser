'use strict';
// Launch plan, sync: site permissions (applied in the background). The transfer rule exactly (desktop/transfer/inventory.cjs permissionMoves): every refusal travels, an allow travels only for the low-risk
// permissions; a powerful allow (camera, microphone, location, notifications, ...) never leaves a computer and never arrives, whatever a package says. Items:
//   {id:'perm:<hash>', requester, embedder, permission, decision: 'allow' | 'deny'}
// A removal elsewhere ("ask again") puts the decision back to "ask" here. A permission this computer decided otherwise (a powerful allow) is not in the list, so it is never touched.
const crypto = require('node:crypto');
const { build, clean, sorted, ordinary } = require('./common.cjs');
const { CAPS, permissionMoves } = require('../../transfer/inventory.cjs');

const permId = (row) => 'perm:' + crypto.createHash('sha256').update(`${row.requester}\n${row.embedder}\n${row.permission}`).digest('hex').slice(0, 24);

function createPermissionsSection(deps) {
  return {
    section: 'permissions', title: 'Site permissions', available: true, quiet: true, applied: 'background', mode: 'merge', limit: CAPS.permissions,
    cut: (profileId) => (deps.database?.permissions(profileId) || []).filter((row) => permissionMoves(row.permission, row.decision)).length > CAPS.permissions,
    async read(profileId) {
      const payload = await build(deps, profileId, ['privacy']);
      const items = new Map();
      for (const row of payload.sites?.permissions || []) items.set(permId(row), { id: permId(row), requester: row.requester, embedder: row.embedder, permission: row.permission, decision: row.decision === 'block' ? 'deny' : row.decision });
      return sorted([...items.values()]);
    },
    async apply(profileId, plan) {
      const wanted = [...(plan.add || []), ...(plan.change || [])];
      if (!ordinary(deps.getState(), profileId)) return { skipped: wanted.map((item) => item.id) };
      const cleaned = clean({ sites: { permissions: wanted.map(({ requester, embedder, permission, decision }) => ({ requester, embedder, permission, decision })) } }).sites?.permissions || [];
      const accepted = new Map(cleaned.map((row) => [permId(row), row]));
      const skipped = [];
      for (const item of wanted) {
        const row = accepted.get(item.id);
        if (!row || permId(row) !== item.id || !permissionMoves(row.permission, row.decision)) { skipped.push(item.id); continue; }
        deps.database.setPermission(profileId, row.requester, row.embedder, row.permission, row.decision === 'block' ? 'deny' : row.decision);
      }
      for (const item of plan.removed || []) {
        if (item && typeof item.requester === 'string' && typeof item.embedder === 'string' && typeof item.permission === 'string' && permId(item) === item.id) deps.database.setPermission(profileId, item.requester, item.embedder, item.permission, 'ask');
      }
      return { skipped };
    },
  };
}

module.exports = { createPermissionsSection, permId };
