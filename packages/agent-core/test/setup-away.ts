// SPDX-License-Identifier: AGPL-3.0-only
// AWAY2: the product waits up to 10 s for the safety server's reconnect before the away rules decide a step (guard/away-decision-client.ts). The older away tests were written for "the away rules decide at once";
// they keep that meaning with no wait. test/guard/away2-*.test.ts set the product's own bound on their route.
import { setAwayBackWaitDefaultForTests, setLiveRetriesDefaultForTests } from '../src/guard/away-decision-client'
setAwayBackWaitDefaultForTests(0)
setLiveRetriesDefaultForTests(false) // AWAY3: one silent call on a live link is retried in the product; the older tests expect the away rules after the one call
