// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat, round 3): the German of the chat, the run and the chats list speaks formally ("Versuchen Sie es erneut"), also in the imperatives the pronoun test of the root list cannot see ("Versuche es", "Ersetze ihn").
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const de = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../../src/i18n/de.json'), 'utf8')) as Record<string, string>
const IMPERATIVE = /(?:^|[.:!?]\s+|\bund\s+|\boder\s+|,\s+)(?:Ersetze|Versuche|Wähle|Prüfe|Starte|Wechsle|Öffne|Gib|Lass|Nimm|Klicke|Drücke|Warte|Verbinde|Ändere|Tippe|Lies|Nutze|Probiere|Schreibe|Formuliere|Kopiere|Entferne|Aktualisiere|Speichere|Verwende|Lade|Melde|Beende|Stoppe|Wiederhole|Zeige)\b(?!\s+Sie)|\b(?:du|dich|dir|dein\w*)\b/

// "Warte weiterhin auf Sie" is Acira talking about itself ("I keep waiting for you"), not an order
const SELF = new Set(['pn.run.WorkLog.stillWaitingForYouFinish'])

describe('the German of the chat lane is formal', () => {
  it('no du form in a chat, run or chats-list text', () => {
    const informal = Object.entries(de).filter(([id, text]) => /^(pn\.(chat|run)\.|agent\.chats\.)/.test(id) && !SELF.has(id) && IMPERATIVE.test(text)).map(([id]) => id)
    expect(informal).toEqual([])
  })
})
