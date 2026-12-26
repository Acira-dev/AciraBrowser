// SPDX-License-Identifier: AGPL-3.0-only
// Built-in skills: Shopping, Work admin.
import { asks, LOOK_AND_SEARCH, LOOK_ONLY, never, onSite } from './rules'
import type { LibrarySkill } from './types'

export const SHOPPING_WORK: LibrarySkill[] = [
  // ---------------------------------------------------------------------------------------------------- Shopping
  {
    id: 'cheapest-price',
    group: 'shopping',
    title: 'Find the cheapest price',
    tagline: 'Three stores compared, shipping included. It never buys.',
    prompt:
      'Find the cheapest total price for {{product}} across {{stores|three well-known stores that ship to me}}, including shipping and tax where shown.\n' +
      'Make a table: store, price, shipping, delivery date, link, and whether the seller or condition (new, used, refurbished) differs.\n' +
      'Tell me which one you would pick and why. Do not sign in, add to a cart or buy. If I decide to buy, I will say so and you will ask me before paying.',
    params: [
      { key: 'product', label: 'Product', required: true, placeholder: 'Sony WH-1000XM5, black' },
      { key: 'stores', label: 'Stores (optional)', placeholder: 'amazon.com, bestbuy.com, walmart.com' },
    ],
    rules: [...LOOK_AND_SEARCH],
    posture: 'ask_first',
  },
  {
    id: 'price-drop-watch',
    group: 'shopping',
    title: 'Watch a price and tell me when it drops',
    tagline: 'A daily check on one product page. Quiet unless the price moves.',
    prompt:
      'Open {{url}} and read the current price and whether it is in stock.\n' +
      'First call previous_result to see the price you reported last time (it is empty the first time).\n' +
      'Start your answer with "PRICE DROP" if the price is lower than last time or at or below {{target|any lower price}}. Otherwise say whether it rose or stayed the same, and by how much.\n' +
      'End with one line: product, price, stock, date. Do not sign in, add to a cart or buy.',
    params: [
      { key: 'url', label: 'Product page', kind: 'url', required: true },
      { key: 'target', label: 'Price you would buy at (optional)', placeholder: '$250' },
    ],
    startUrl: '{{url}}',
    rules: [...LOOK_ONLY],
    posture: 'read_only',
    schedule: { frequency: 'daily', time: '09:00', label: 'Every day at 9:00' },
    usesPreviousResult: true,
  },

  // -------------------------------------------------------------------------------------------------- Work admin
  {
    id: 'form-fill',
    group: 'work',
    title: 'Fill a web form from data I paste',
    tagline: 'Every field matched and filled. It stops before Submit.',
    prompt:
      'Open {{url|the page I am on}} and fill in the form using only this data:\n{{data}}\n' +
      'Match each value to the right field by its label. If a field has no matching data, leave it empty and list it for me.\n' +
      'Never type passwords, card numbers or codes. When everything is filled, stop and show me what you entered. Do not press Submit until I say so.',
    params: [
      { key: 'url', label: 'Form address (leave empty for the page you are on)', kind: 'url' },
      { key: 'data', label: 'Data to enter', kind: 'multiline', required: true, placeholder: 'Name: Ada Lovelace\nEmail: ada@example.com\nCompany: Analytical Engines Ltd' },
    ],
    startUrl: '{{url}}',
    rules: [...asks('submit_form', 'send_message', 'post_public', 'purchase', 'subscribe'), ...never('delete', 'account_change'), ...onSite('url', 'read', 'navigate', 'input_text', 'select', 'click')],
    posture: 'ask_first',
  },
  {
    id: 'table-to-csv',
    group: 'work',
    title: 'Pull a table into CSV',
    tagline: 'Every row of a table, even across pages, as clean CSV.',
    prompt:
      'On {{url|the page I am on}}, find {{which}}.\n' +
      'Extract every row, going through all pages of the table if it is paginated, and give it to me as CSV in a code block with a header row.\n' +
      'Tell me how many rows you got and whether anything was cut off. Only read.',
    params: [
      { key: 'url', label: 'Address (leave empty for the page you are on)', kind: 'url' },
      { key: 'which', label: 'Which table', default: 'the main table' },
    ],
    startUrl: '{{url}}',
    rules: [...LOOK_ONLY],
    posture: 'read_only',
  },
  {
    id: 'update-row',
    group: 'work',
    title: 'Update a row in a web spreadsheet or admin app',
    tagline: 'One row, before and after, saved only when you say.',
    prompt:
      'Open {{url}}, find the row for {{row}} and show it to me.\n' +
      'Then change it like this:\n{{changes}}\n' +
      'Show me the row before and after. Ask me before you save, and save only that one row. Do not delete or add rows, and do not touch any other row.',
    params: [
      { key: 'url', label: 'App address', kind: 'url', required: true },
      { key: 'row', label: 'Which row (name or ID)', required: true },
      { key: 'changes', label: 'What to change', kind: 'multiline', required: true, placeholder: 'Status: Shipped\nTracking: 1Z999AA10123456784' },
    ],
    startUrl: '{{url}}',
    rules: [...asks('submit_form', 'send_message', 'post_public', 'purchase', 'subscribe'), ...never('delete', 'account_change'), ...onSite('url', 'read', 'navigate', 'input_text', 'select', 'click')],
    posture: 'ask_first',
  },
]
