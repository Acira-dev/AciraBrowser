// SPDX-License-Identifier: AGPL-3.0-only
// Built-in skill: research, then a real file (Word, PowerPoint, Excel, PDF). The file is made by create_file and saved in Downloads\Acira.
import { LOOK_AND_SEARCH } from './rules'
import type { LibrarySkill } from './types'

export const DOCUMENTS: LibrarySkill[] = [
  {
    id: 'research-to-file',
    group: 'research',
    title: 'Make a report, deck or spreadsheet from my research',
    tagline: 'Research a topic, then get the Word, PowerPoint or Excel file, with sources.',
    prompt:
      'Research {{topic}} using {{sites|reliable sources}}. Collect the key facts and numbers, and write down which page each one came from.\n' +
      'Then make {{deliverable}} and save it. Lead with the conclusion, use a table for comparisons and a chart for numbers, and list the page addresses as sources.\n' +
      'Only read: do not sign in, buy, subscribe or send anything. When the file is saved, tell me in two sentences what is in it.',
    params: [
      { key: 'topic', label: 'What to research', kind: 'multiline', required: true, placeholder: 'Compare these laptops on price and battery life:\nAero 14\nDune X1\nEmber 13' },
      { key: 'deliverable', label: 'What to make', default: 'a Word report and an Excel spreadsheet of the numbers', placeholder: 'a 6-slide PowerPoint deck' },
      { key: 'sites', label: 'Sites to use (optional)', placeholder: 'rtings.com, manufacturer pages' },
    ],
    rules: [...LOOK_AND_SEARCH],
    posture: 'ask_first',
  },
]
