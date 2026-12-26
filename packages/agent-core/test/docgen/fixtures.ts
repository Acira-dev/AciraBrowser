// SPDX-License-Identifier: AGPL-3.0-only
// D2: shared sample content (the "research five laptops" scenario) for the docgen tests and for the sample files in .scratch/.runtime/d2-samples.
import type { DocumentSpec, PresentationSpec, SpreadsheetSpec } from '../../src/docgen/spec'

export const LAPTOPS = [
  { name: 'Aero 14', price: 1299, weight: 1.24, battery: 18, rating: 4.6, url: 'https://example.com/aero-14' },
  { name: 'Brisa Pro 16', price: 1799, weight: 1.9, battery: 14, rating: 4.4, url: 'https://example.com/brisa-pro-16' },
  { name: 'Cobalt Air', price: 999, weight: 1.1, battery: 20, rating: 4.2, url: 'https://example.com/cobalt-air' },
  { name: 'Dune X1', price: 1499, weight: 1.35, battery: 16, rating: 4.7, url: 'https://example.com/dune-x1' },
  { name: 'Ember 13', price: 849, weight: 1.05, battery: 12, rating: 4.0, url: 'https://example.com/ember-13' },
]

export const SOURCES = [
  { title: 'Aero 14 specifications', url: 'https://example.com/aero-14', accessed: '16 Nov 2026' },
  { title: 'Brisa Pro 16 review', url: 'https://example.com/brisa-pro-16', accessed: '16 Nov 2026' },
  { title: 'Independent battery tests', url: 'https://example.org/battery-2026' },
]

export const REPORT_MD = `## Summary

Five laptops were compared on **price**, weight, battery life and review rating. The *Dune X1* has the best rating (4.7) and the *Ember 13* is the cheapest at $849 [1].

## Comparison

| Laptop | Price (USD) | Weight (kg) | Battery (h) | Rating |
| --- | ---: | ---: | ---: | ---: |
${LAPTOPS.map((l) => `| ${l.name} | ${l.price} | ${l.weight} | ${l.battery} | ${l.rating} |`).join('\n')}

### What to weigh

- Battery life above 16 hours: Aero 14, Cobalt Air, Dune X1
- Under 1.2 kg: Cobalt Air, Ember 13
  - Ember 13 trades battery for price
- Best value per rating point: see the spreadsheet

1. Shortlist the two best rated laptops
2. Check stock and delivery dates
3. Order one for a trial week

> Prices change daily. Confirm on the vendor page before buying.

\`\`\`
price_per_point = price / rating
\`\`\`

See [the vendor page](https://example.com/aero-14) or https://example.org/battery-2026 for details.
`

export const REPORT: DocumentSpec = {
  title: 'Laptop comparison for the design team',
  subtitle: 'Five ultraportables, prices and battery life',
  author: 'Acira',
  date: '16 November 2026',
  markdown: REPORT_MD,
  sources: SOURCES,
  contents: true,
}

export const REPORT_WITH_CHART: DocumentSpec = {
  title: 'Laptop battery and price',
  blocks: [
    { type: 'heading', level: 1, text: 'Battery life' },
    { type: 'paragraph', text: 'Battery life in hours, from the vendor pages **and** independent tests.' },
    { type: 'chart', chart: { type: 'column', title: 'Battery life (hours)', categories: LAPTOPS.map((l) => l.name), series: [{ name: 'Hours', values: LAPTOPS.map((l) => l.battery) }], unit: 'h' } },
    { type: 'chart', chart: { type: 'pie', title: 'Share of total price', categories: LAPTOPS.map((l) => l.name), series: [{ name: 'Price', values: LAPTOPS.map((l) => l.price) }] } },
    { type: 'table', table: { columns: ['Laptop', 'Price'], rows: LAPTOPS.map((l) => [l.name, l.price]), caption: 'Prices', note: 'USD, 16 Nov 2026' } },
    { type: 'quote', text: 'The best laptop is the one you can charge less often.', source: 'Design team' },
    { type: 'code', text: 'a = 1\nb = 2' },
    { type: 'page_break' },
    { type: 'heading', level: 2, text: 'Next steps' },
    { type: 'list', items: ['Order two units', 'Test for a week', 'Decide'], ordered: true },
  ],
}

export const DECK: PresentationSpec = {
  title: 'Laptop refresh for the design team',
  subtitle: 'Five candidates compared',
  author: 'Acira',
  date: '16 November 2026',
  theme: 'ocean',
  slides: [
    { layout: 'bullets', title: 'Summary', bullets: ['**Dune X1** has the best rating (4.7)', 'Ember 13 is the cheapest at $849', 'Cobalt Air is the lightest and lasts 20 hours', 'Brisa Pro 16 costs the most and weighs the most'], notes: 'Say the recommendation first.', source: 'Source: vendor price pages, 16 Nov 2026' },
    { layout: 'chart', title: 'Battery life by laptop', chart: { type: 'column', title: 'Hours of battery', categories: LAPTOPS.map((l) => l.name), series: [{ name: 'Hours', values: LAPTOPS.map((l) => l.battery) }], unit: 'h' }, takeaway: 'Cobalt Air lasts 20 hours, two hours more than the Aero 14.' },
    { layout: 'table', title: 'Price and weight', table: { columns: ['Laptop', 'Price (USD)', 'Weight (kg)', 'Rating'], rows: LAPTOPS.map((l) => [l.name, l.price, l.weight, l.rating]) }, takeaway: 'The cheapest option is also the lightest but one.' },
    { layout: 'big_numbers', title: 'The numbers that matter', stats: [{ value: '$849', label: 'Lowest price', note: 'Ember 13' }, { value: '20 h', label: 'Longest battery', note: 'Cobalt Air' }, { value: '4.7', label: 'Best rating', note: 'Dune X1' }] },
    { layout: 'two_column', title: 'Strengths and trade-offs', left: { heading: 'Strengths', bullets: ['Light bodies', 'Long battery'] }, right: { heading: 'Trade-offs', bullets: ['Fewer ports', 'Higher price for the best rated'] } },
    { layout: 'cards', title: 'Three ways to buy', cards: [{ heading: 'Buy one', text: 'Test the Dune X1 for a week.' }, { heading: 'Buy two', text: 'Compare the Dune X1 and the Cobalt Air side by side.' }, { heading: 'Wait', text: 'Prices usually drop in late November.' }] },
    { layout: 'section', title: 'Recommendation', subtitle: 'What we would do next' },
    { layout: 'closing', title: 'Next steps', bullets: ['Order two units', 'Review after one week', 'Roll out in December'] },
  ],
}

export const WORKBOOK: SpreadsheetSpec = {
  title: 'Laptop comparison',
  author: 'Acira',
  sheets: [
    {
      name: 'Laptops',
      columns: [
        { header: 'Laptop', type: 'text' },
        { header: 'Price', type: 'currency', currency: 'USD', total: 'average' },
        { header: 'Weight (kg)', type: 'number', decimals: 2, total: 'average' },
        { header: 'Battery (h)', type: 'integer', total: 'max' },
        { header: 'Rating', type: 'number', decimals: 1 },
        { header: 'Price per rating point', type: 'currency', currency: 'USD' },
        { header: 'Release', type: 'date' },
        { header: 'Link', type: 'url' },
      ],
      rows: LAPTOPS.map((l, i) => [l.name, l.price, l.weight, l.battery, l.rating, { formula: '=B{row}/E{row}' }, `2026-0${i + 1}-15`, { text: 'Page', url: l.url }]),
      notes: ['Prices in USD on 16 Nov 2026.', 'Source: vendor pages (see Sources).'],
      bars: ['Battery (h)'],
    },
    {
      name: 'Summary',
      columns: [{ header: 'Metric' }, { header: 'Value', type: 'number', decimals: 2 }],
      rows: [
        ['Cheapest price', { formula: '=MIN(Laptops!B2:B6)' }],
        ['Best rating', { formula: '=MAX(Laptops!E2:E6)' }],
        ['Total of all prices', { formula: '=SUM(Laptops!B2:B6)' }],
      ],
    },
  ],
  sources: SOURCES,
}
