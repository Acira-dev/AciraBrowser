// SPDX-License-Identifier: AGPL-3.0-only
// Built-in skills: Travel, Dev (including the two that also work from Claude Code connected to Acira).
import { asks, LOOK_AND_SEARCH, LOOK_ONLY, never, onSite } from './rules'
import type { LibrarySkill } from './types'

export const TRAVEL_DEV: LibrarySkill[] = [
  // ------------------------------------------------------------------------------------------------------ Travel
  {
    id: 'compare-flights',
    group: 'travel',
    title: 'Compare flight options',
    tagline: 'Cheapest, fastest and best balance in one table. It never books.',
    prompt:
      'Compare flights from {{from}} to {{to}} on {{dates}} for {{travelers}} using Google Flights and two airline or booking sites.\n' +
      'Make a table: airline, times, stops, duration, total price, baggage rules, link. Mark the cheapest, the fastest and the best balance.\n' +
      'Only look: do not sign in, enter passenger details or book anything.',
    params: [
      { key: 'from', label: 'From', required: true, placeholder: 'Paris' },
      { key: 'to', label: 'To', required: true, placeholder: 'Lisbon' },
      { key: 'dates', label: 'Dates', required: true, placeholder: '12 to 16 March, flexible by a day' },
      { key: 'travelers', label: 'Travelers', default: '1 adult' },
    ],
    rules: [...LOOK_AND_SEARCH],
    posture: 'ask_first',
  },
  {
    id: 'compare-hotels',
    group: 'travel',
    title: 'Compare hotel options',
    tagline: 'Price, location and real review themes side by side.',
    prompt:
      'Compare hotels in {{city}} ({{area|any area}}) for {{dates}} with a budget of {{budget|no fixed budget}}.\n' +
      'Use two booking sites and the hotels\' own sites. Make a table: hotel, area, price for the stay, cancellation terms, rating, and the two most repeated review points (good and bad), with links.\n' +
      'Recommend one and say why. Only look: do not sign in, enter guest or card details, or book anything.',
    params: [
      { key: 'city', label: 'City', required: true, placeholder: 'Lisbon' },
      { key: 'dates', label: 'Dates', required: true, placeholder: '12 to 16 March' },
      { key: 'budget', label: 'Budget per night (optional)', placeholder: 'up to 150 EUR' },
      { key: 'area', label: 'Area (optional)', placeholder: 'near Alfama' },
    ],
    rules: [...LOOK_AND_SEARCH],
    posture: 'ask_first',
  },

  // --------------------------------------------------------------------------------------------------------- Dev
  {
    id: 'staging-status',
    group: 'dev',
    title: 'Check my staging admin',
    tagline: 'Is it up, what build, any warnings. Two lines on whether to worry.',
    prompt:
      'Open {{url}} and check the status page or dashboard.\n' +
      'Report: is the service up, the version or build shown, the last deploy time, any error or warning banners, and queue or job counts if shown.\n' +
      'Tell me in two lines whether I should worry. Only read: do not click anything that changes data.',
    params: [{ key: 'url', label: 'Staging admin address', kind: 'url', required: true, placeholder: 'https://staging.example.com/admin' }],
    startUrl: '{{url}}',
    rules: [...LOOK_ONLY],
    posture: 'read_only',
    schedule: { frequency: 'weekdays', time: '09:00', label: 'Every weekday at 9:00' },
    externalPrompt: 'Open the staging admin at {{url}} and check its status: is it up, which build, the last deploy time, any warnings. Read only; do not change anything.',
  },
  {
    id: 'staging-cleanup',
    group: 'dev',
    title: 'Clean up stale test users',
    tagline: 'A list first, then deletes one at a time. Acira asks before every delete.',
    prompt:
      'Open {{url}} and list the users that look like {{rule}}. Show me the list with why each one qualifies, and export it as CSV in the chat.\n' +
      'Then, only after I tell you which ones, delete them one at a time. Acira will ask me before every delete.\n' +
      'Never delete anyone who is not on my list.',
    params: [
      { key: 'url', label: 'Admin users page', kind: 'url', required: true, placeholder: 'https://staging.example.com/admin/users' },
      { key: 'rule', label: 'Which users', default: 'test users that have not been active in 30 days' },
    ],
    startUrl: '{{url}}',
    rules: [...asks('delete', 'submit_form', 'send_message', 'post_public', 'purchase', 'subscribe'), ...never('account_change'), ...onSite('url', 'read', 'navigate', 'click')],
    posture: 'ask_first',
    externalPrompt:
      'Open the staging admin at {{url}}, export the users CSV, and list the users that look like {{rule}}. Delete only the ones I confirm, one at a time; Acira asks me before each delete.',
  },
]
