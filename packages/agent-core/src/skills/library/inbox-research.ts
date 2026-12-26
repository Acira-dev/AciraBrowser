// SPDX-License-Identifier: AGPL-3.0-only
// Built-in skills: Inbox & email, Research.
import { asks, LOOK_AND_SEARCH, LOOK_ONLY, never, onSite } from './rules'
import type { LibrarySkill } from './types'

export const INBOX_RESEARCH: LibrarySkill[] = [
  // ----------------------------------------------------------------------------------------------- Inbox & email
  {
    id: 'inbox-triage',
    group: 'inbox',
    title: 'Triage my unread email',
    tagline: 'A table of what needs you, most urgent first. It only reads.',
    prompt:
      'Open my inbox at {{inbox}} and look at the unread emails from {{window}}.\n' +
      'Make a table with one row per email: sender, subject, what it needs from me, and urgency (high, medium, low), most urgent first.\n' +
      'Finish with the three things I should deal with first.\n' +
      'Only read: do not open links or attachments, and do not reply, forward, archive, delete or mark anything.',
    params: [
      { key: 'inbox', label: 'Inbox address', default: 'https://mail.google.com', kind: 'url', required: true },
      { key: 'window', label: 'How far back', default: 'the last 24 hours' },
    ],
    startUrl: '{{inbox}}',
    rules: [...LOOK_ONLY, ...onSite('inbox', 'read', 'navigate', 'click')],
    posture: 'ask_first',
    schedule: { frequency: 'weekdays', time: '08:00', label: 'Every weekday at 8:00' },
  },
  {
    id: 'draft-replies',
    group: 'inbox',
    title: 'Draft replies for my approval',
    tagline: 'Replies written and waiting. Nothing is sent until you say so.',
    prompt:
      'Open my inbox at {{inbox}}. For {{who}}, write a reply in a {{tone}} tone and leave it in the reply box as a draft.\n' +
      'Do not press Send. After each draft, show me the email and your draft together, then wait.\n' +
      'I will tell you which ones to send, and you will ask me before sending each one. Do not archive, delete or label anything.',
    params: [
      { key: 'inbox', label: 'Inbox address', default: 'https://mail.google.com', kind: 'url', required: true },
      { key: 'who', label: 'Which emails', default: 'the unread emails that ask me a question' },
      { key: 'tone', label: 'Tone', default: 'friendly and brief' },
    ],
    startUrl: '{{inbox}}',
    rules: [...asks('send_message', 'submit_form', 'post_public', 'purchase', 'subscribe'), ...never('delete', 'account_change'), ...onSite('inbox', 'read', 'navigate', 'click', 'input_text')],
    posture: 'ask_first',
  },
  {
    id: 'find-invoices',
    group: 'inbox',
    title: 'Find my invoices and total them',
    tagline: 'Every invoice or receipt in one table, with totals per vendor.',
    prompt:
      'Search my email at {{inbox}} for {{what}} from {{period}}.\n' +
      'Make a table: date, vendor, invoice or order number, amount, currency, and the email subject. Then add up the totals per vendor and per currency.\n' +
      'If an amount is unclear, write "check" instead of guessing. Only read: do not download, forward, reply to or delete anything.',
    params: [
      { key: 'inbox', label: 'Inbox address', default: 'https://mail.google.com', kind: 'url', required: true },
      { key: 'what', label: 'Look for', default: 'invoices and receipts' },
      { key: 'period', label: 'Time period', default: 'this year' },
    ],
    startUrl: '{{inbox}}',
    rules: [...LOOK_AND_SEARCH, ...never('file_upload'), ...asks('file_download'), ...onSite('inbox', 'read', 'navigate', 'click', 'input_text')],
    posture: 'ask_first',
  },

  // --------------------------------------------------------------------------------------------------- Research
  {
    id: 'compare-products',
    group: 'research',
    title: 'Compare products side by side',
    tagline: 'One table with prices, specs and where each fact came from.',
    prompt:
      'Compare these products:\n{{products}}\n' +
      'Use {{sites|reliable stores and review sites}}. Build one table with a row per product and columns for {{criteria}}, plus the page each fact came from.\n' +
      'Then recommend one and say why in two sentences.\n' +
      'Only read: do not sign in, add anything to a cart or buy anything.',
    params: [
      { key: 'products', label: 'Products to compare (one per line)', kind: 'multiline', required: true, placeholder: 'Sony WH-1000XM5\nBose QuietComfort Ultra' },
      { key: 'criteria', label: 'What matters', default: 'price, key specs, rating and delivery time' },
      { key: 'sites', label: 'Sites to use (optional)', placeholder: 'amazon.com, bestbuy.com' },
    ],
    rules: [...LOOK_AND_SEARCH],
    posture: 'ask_first',
  },
  {
    id: 'summarize-article',
    group: 'research',
    title: 'Summarize a long article or PDF',
    tagline: 'The short version, the key numbers, and what is weakly supported.',
    prompt:
      'Read {{url|the page I am on}} all the way through, including any "read more" sections.\n' +
      'Summarize it in {{length}}, then list the key claims, any numbers or dates that matter, and anything that seems one-sided or unsupported.\n' +
      'If it is a PDF, tell me how many pages you read.',
    params: [
      { key: 'url', label: 'Address (leave empty for the page you are on)', kind: 'url' },
      { key: 'length', label: 'Length', default: 'about 200 words' },
    ],
    startUrl: '{{url}}',
    rules: [...LOOK_ONLY],
    posture: 'read_only',
  },
  {
    id: 'monitor-page',
    group: 'research',
    title: 'Watch a page and tell me what changed',
    tagline: 'A daily check. You only hear about it when something is different.',
    prompt:
      'Open {{url}} and note {{watch}}.\n' +
      'First call previous_result to see what you reported last time (it is empty the first time).\n' +
      'Then tell me in plain words what changed since then: what is new, what is gone, what is different. If nothing changed, say "No change" and stop.\n' +
      'End with a compact list of today\'s key facts so the next check can compare against it.',
    params: [
      { key: 'url', label: 'Page to watch', kind: 'url', required: true, placeholder: 'https://competitor.example/pricing' },
      { key: 'watch', label: 'What to watch', default: 'prices, plans, availability, headlines and anything new' },
    ],
    startUrl: '{{url}}',
    rules: [...LOOK_ONLY],
    posture: 'read_only',
    schedule: { frequency: 'daily', time: '09:00', label: 'Every day at 9:00' },
    usesPreviousResult: true,
  },
  {
    id: 'news-briefing',
    group: 'research',
    title: 'News briefing on my topics',
    tagline: 'Five items that matter, with links, ready when you sit down.',
    prompt:
      'Find the most important news from the last 24 hours about {{topics}} from {{sources|a few reputable sources}}.\n' +
      'Give me a briefing of five items. Each item: one headline, two sentences, and the link. Point out where sources disagree.\n' +
      'Only read: do not sign in, subscribe or post anything.',
    params: [
      { key: 'topics', label: 'Topics', required: true, placeholder: 'AI regulation in the EU; my industry' },
      { key: 'sources', label: 'Sources (optional)', placeholder: 'reuters.com, ft.com' },
    ],
    rules: [...LOOK_AND_SEARCH],
    posture: 'ask_first',
    schedule: { frequency: 'weekdays', time: '08:00', label: 'Every weekday at 8:00' },
  },
]
