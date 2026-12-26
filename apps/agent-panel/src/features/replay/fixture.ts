// SPDX-License-Identifier: AGPL-3.0-only
// Test fixture shared by the replay tests: one run with two tabs, an approval, a block, a takeover and an unconfirmed read.
import type { ReplayPlan } from './plan'

import { tr } from '../../ui/tr'
const profile = { profileId: 'p1', label: 'A', name: 'Personal', home: true }

export const samplePlan = (): ReplayPlan => ({
  runId: 'run1', chatId: 'c1',
  clock: { startAt: 1000, endAt: 61000, durationMs: 60000 },
  tabs: [{ tabId: 't1', profile }, { tabId: 't2', profile }],
  frames: [
    { seq: 1, tMs: 0, tabId: 't1', kind: 'pre', profile },
    { seq: 2, tMs: 4000, tabId: 't1', kind: 'pre', profile, box: { x: 100, y: 50, width: 200, height: 40 } },
    { seq: 3, tMs: 5000, tabId: 't1', kind: 'post', profile },
    { seq: 4, tMs: 6000, tabId: 't2', kind: 'final', profile },
  ],
  markers: [
    { id: 'm1', tMs: 4000, kind: 'approval', severity: 'ask', tpl: 'approval.requested', values: { choice: 'allow_once', label: tr("pn.replay.fixture.placeOrder") }, eventSeq: 5 },
    { id: 'm2', tMs: 5500, kind: 'block', severity: 'block', tpl: 'block', eventSeq: 6 },
    { id: 'm3', tMs: 40000, kind: 'takeover', severity: 'info', tpl: 'takeover', eventSeq: 9 },
  ],
  steps: [
    { eventSeq: 2, tMs: 1000, tool: 'navigate', kind: 'navigate', tabId: 't1', profile, summary: tr("pn.replay.fixture.openedShopTest"), delivery: 'done', verdict: 'allow', workerId: 'w1' },
    { eventSeq: 4, tMs: 4000, tool: 'click', kind: 'click', tabId: 't1', profile, summary: tr("pn.replay.fixture.clickedPlaceOrder"), delivery: 'done', verdict: 'ask', workerId: 'w1' },
    { eventSeq: 8, tMs: 6000, tool: 'read', kind: 'read', tabId: 't2', profile, summary: tr("pn.replay.fixture.readTheReceipt"), delivery: 'unknown', workerId: 'w1' },
  ],
})

