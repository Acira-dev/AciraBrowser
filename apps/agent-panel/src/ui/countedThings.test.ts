// SPDX-License-Identifier: AGPL-3.0-only
// Counted things (sites, tools, passwords) follow the language's own plural: "3 Websites", "2 сайта". They were an English word with an "s" in every language.
import { afterEach, describe, expect, it } from 'vitest'
import { setLocale } from '@browser/i18n'
import { leavesLine, summaryHeadline } from '../features/leaves/model'
import { previewText } from '../features/import/model'
import { previewLine } from '../features/import/wizard-model'
import { countsText } from '../features/vault/model'
import { formatEstimate } from '../run/format'

const leaves = (sites: number, secrets: number) => ({ leaves: { sites: Array.from({ length: sites }, (_, i) => ({ host: `${i}.example`, actions: 1, typedBytes: 0, urlBytes: 0, savedLogins: 0, savedCards: 0 })), model: { provider: 'openai', local: false, textItems: 1, textChars: 2048, images: 2, imageBytes: 10 }, secrets: { toModel: secrets, masked: 0, vaultToModel: 0, filledIntoSites: 0, crossProfileLeft: 0 }, quarantine: [] } }) as unknown as Parameters<typeof leavesLine>[0]
const estimate = { steps: { low: 8, high: 25 }, seconds: { low: 40, high: 80 }, costUsd: { low: 0.1, high: 0.5 }, basis: 'history', basedOn: 3, model: 'unknown' } as unknown as Parameters<typeof formatEstimate>[0]

describe('counted things in the person’s language', () => {
  afterEach(async () => { await setLocale('en') })
  it('German', async () => {
    await setLocale('de')
    expect(leavesLine(leaves(3, 1))).toBe('Acira hat Daten an 3 Websites gesendet · 2.0 KB Seitentext und 2 Screenshots gingen an openai · 1 Geheimnis hat die KI erreicht')
    expect(countsText({ logins: 1, cards: 2 })).toBe('1 gespeicherte Anmeldung und 2 gespeicherte Karten')
    expect(previewLine('tabs', { count: 9, pinned: 2, groups: 1 })).toBe('9 Tabs, 2 angeheftet, 1 Gruppe')
    expect(formatEstimate(estimate)).toEqual({ line: 'Schätzung: 8 bis 25 Schritte, 40 bis 80 Sek., $0.10 bis $0.50', basis: 'Aus 3 ähnlichen früheren Läufen.' })
    expect(previewText({ token: 't', name: 'a.csv', total: 5, fresh: 3, update: 1, same: 1, skipped: 0 })).toBe('a.csv: 3 neu, 1 geändert, 1 bereits gespeichert, 0 nicht verwendbar.')
  })
  it('Russian has its three forms', async () => {
    await setLocale('ru')
    for (const [n, words] of [[1, '1 сайт '], [3, '3 сайта '], [5, '5 сайтов ']] as const) expect(leavesLine(leaves(n, 0))).toContain(`на ${words}`)
    const s = { runs: { total: 7, measured: 5, unknown: 2 }, sites: [1, 2], secrets: { toModel: 2 } } as unknown as Parameters<typeof summaryHeadline>[0]
    expect(summaryHeadline(s)).toContain('2 более ранних запуска не измерялись')
  })
})
