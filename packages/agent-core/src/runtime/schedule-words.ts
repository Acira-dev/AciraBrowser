// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 Insider 2 (founder, 20 Dec 2026: he typed "stop the hourly thing qasap" and got a plan card that proposed reddit.com: "wtf bro im asking him to stop the work he gives me a plan").
// Words that ask to stop, pause, turn off, cancel, delete or resume a schedule (or the agent's own recurring work) are a control, not a task: they never get a plan card, never browse and never
// call a model. This file READS them, deterministically, in the 13 languages (en de fr es it pt ru tr ar hi ja ko zh) and matches them against the person's schedules. The run manager acts.
//
// The shape, so an ordinary task that merely mentions a time ("check reddit every hour and summarise") is never read as one:
//  - the control verb comes FIRST (after a few filler words: "please", "can you", "hey acira", "I want you to") in the languages that put the verb first, or LAST (before a polite ending) in
//    the languages that put it last (tr hi ja ko; zh and ar either way); the message is short (12 words, 40 characters without spaces);
//  - and it names a schedule: a schedule word or a cadence ("schedule", "hourly", "every day", "Zeitplan", "毎時"), or words of one of the person's schedules (its title, its task, its site),
//    as in "pause my reddit replies" or "stop posting". Without a schedule word, words that match no schedule are an ordinary message ("pause the music on youtube").
// Only the person's own typed words are ever read here (the caller checks the composer's typed fact): a page, a comment or the model can never reach it.
// The panel keeps a byte copy (apps/agent-panel/src/chat/scheduleWords.ts, the bundle split: the panel imports no core code; a panel test keeps the two equal): change both.

import { isStopPhrase } from './stop-phrases'

export type ScheduleAct = 'off' | 'on' | 'delete'
export type Cadence = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'once'

/** What a schedule looks like to this reader (a ScheduleView reduced). `kind` is the cadence of its rule, when it has one. */
export interface ScheduleLike {
  id: string
  title: string
  prompt?: string
  enabled: boolean
  kind?: Cadence | string
}

export interface ScheduleWords {
  act: ScheduleAct
  /** The cadence the words name ("hourly", "every day"), if any. */
  cadence?: Cadence
  /** The words name a schedule as such ("schedule", "recurring", a cadence): a control even when no schedule matches. */
  anchored: boolean
  /** The other words that may name one schedule ("reddit", "replies", "posting"), lower-cased. */
  terms: string[]
  /** The text itself, normalised: for the languages without spaces, matched against schedule words as substrings. */
  text: string
  /** The verb is also an ordinary word ("para" is "for" in Spanish, "end", "drop"): the words count only with a schedule word. */
  loose?: boolean
  /** A word for a schedule as such ("schedule", "Zeitplan", "recurring"; not a cadence): vague words then show the schedules to pick from. */
  scheduleWord?: boolean
  /** A site's own item ("the scheduled post on reddit", "my scheduled payment"): a task, never a schedule. */
  siteItem?: boolean
  /** The words name a site ("on substack", "from medium", an address): never a deletion offered. */
  namesSite?: boolean
  /** The words after the verb, as typed (to find a schedule's title written as a phrase). */
  object: string[]
  /** The control verb as typed ("stop", "turn off", "止めて"). */
  verb: string
}

/** "scheduled" and its forms: a schedule word only before a generic word ("my scheduled task", "the scheduled one"); before any other noun it is a site's own item ("scheduled post"). */
const SCHEDULED_ADJ = /^(?:scheduled|geplant\w*|programm[ée]\w*|planifi[ée]\w*|programad\w*|programmat\w*|agendad\w*|запланированн\w*|zamanlanm\w*)$/u
/** Words that put the object on a site ("on substack", "from medium"). */
const SITE_PREP = new Set(['on', 'from', 'at', 'auf', 'von', 'sur', 'chez', 'de', 'en', 'su', 'da', 'em', 'no', 'na', 'на', 'с', 'со'])
/** Particles and generic words of the languages written without spaces ("の", "的", "任务"). */
const COMPACT_EMPTY = /[のをはがにでへと的了把个吧啊们을를은는이가의에서도]|タスク|作業|任务|工作|작업|일|事情|东西/gu

/** Verbs that are also ordinary words or ordinary requests: without a schedule word they never make a control. */
const LOOSE = new Set(['para', 'end', 'drop', 'continue', 'restore', 'quit', 'kein', 'halte', 'mute', 'kill', 'mach', 'mache', 'stell', 'stelle', 'active', 'activa', 'ativa', 'liga', 'ligue', 'cancel', 'cancela', 'cancelar', 'annule', 'annuler', 'annulla', 'cancele', 'remove', 'remova', 'trash', 'erase', 'retire', 'quita', 'quitar', 'apaga', 'apague', 'apagar', 'turn', 'switch', 'shut', 'coupe', 'couper', 'suspende', 'pausa'])

const normalize = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[\s ]+/g, ' ')
    .trim()

/** Punctuation that ends or splits words (the apostrophe stays inside a word: "don't", "s'il"). */
const SPLIT = /[\s.,;:!?¿¡"“”«»()[\]{}<>/\\|。！？、，；：…・「」『』（）—–-]+/u
const tokens = (t: string): string[] => t.split(SPLIT).filter(Boolean)

/** Languages written without spaces between words. */
const NO_SPACES = /[぀-ヿ㐀-鿿豈-﫿]/u

// ---- verbs ------------------------------------------------------------------------------------------------------------------
// Each entry is a phrase of whole words (spaced languages) or a run of characters (ja zh, ko endings). A particle verb ("turn X off", "schalte X aus") is written verb ... particle.

interface VerbForm { words: string[]; act: ScheduleAct; /** a particle that must follow later in the message ("off", "aus") */ particle?: string[] }
const v = (phrase: string, act: ScheduleAct, particle?: string[]): VerbForm => ({ words: phrase.split(' '), act, ...(particle ? { particle } : {}) })

/** Verbs that come first (en de fr es it pt ru ar, and zh / ko / tr / hi forms that can open a sentence). */
const VERB_FIRST: VerbForm[] = [
  // en
  ...['stop', 'pause', 'halt', 'disable', 'deactivate', 'kill', 'end', 'suspend', 'cancel', 'unschedule', 'mute', 'stop running', 'quit', 'no more', "don't run", 'do not run', 'never run'].map((p) => v(p, 'off')), // i18n-ignore: a reading word list, never shown
  ...['turn', 'switch', 'shut'].map((p) => v(p, 'off', ['off', 'down'])),
  ...['delete', 'remove', 'erase', 'get rid of', 'trash', 'drop'].map((p) => v(p, 'delete')),
  ...['resume', 'unpause', 'restart', 'reactivate', 'enable', 'reenable', 're-enable', 'restore', 'continue', 'start again'].map((p) => v(p, 'on')),
  ...['turn', 'switch'].map((p) => v(p, 'on', ['on'])),
  // de
  ...['stopp', 'stoppe', 'stoppen', 'stopf', 'pausiere', 'pausieren', 'beende', 'beenden', 'deaktiviere', 'deaktivieren', 'unterbrich', 'unterbrechen', 'storniere', 'stornieren', 'abbrechen', 'abschalten', 'ausschalten', 'halte', 'kein'].map((p) => v(p, 'off')),
  ...['schalte', 'schalt', 'mach', 'mache', 'stell', 'stelle'].map((p) => v(p, 'off', ['aus', 'ab'])),
  ...['hör', 'hoer', 'höre', 'brich'].map((p) => v(p, 'off', ['auf', 'ab'])),
  ...['lösche', 'löschen', 'losche', 'entferne', 'entfernen'].map((p) => v(p, 'delete')),
  ...['aktiviere', 'aktivieren', 'reaktiviere', 'reaktivieren', 'fortsetzen', 'einschalten', 'anschalten'].map((p) => v(p, 'on')),
  ...['schalte', 'schalt', 'mach', 'mache'].map((p) => v(p, 'on', ['ein', 'an'])),
  ...['setze', 'setz', 'nimm'].map((p) => v(p, 'on', ['fort', 'auf'])),
  // fr
  ...['arrête', 'arrete', 'arrêter', 'arreter', 'arrêtez', 'stoppe', 'stopper', 'suspends', 'suspendre', 'désactive', 'desactive', 'désactiver', 'coupe', 'couper', 'annule', 'annuler', 'mets en pause', 'mettre en pause'].map((p) => v(p, 'off')),
  ...['mets', 'mettez'].map((p) => v(p, 'off', ['pause'])),
  ...['supprime', 'supprimer', 'efface', 'effacer', 'retire', 'retirer'].map((p) => v(p, 'delete')),
  ...['reprends', 'reprendre', 'réactive', 'reactive', 'réactiver', 'active', 'activer', 'relance', 'relancer', 'rallume', 'rallumer'].map((p) => v(p, 'on')),
  // es
  ...['para', 'parar', 'detén', 'deten', 'detener', 'pausa', 'pausar', 'desactiva', 'desactivar', 'apaga', 'apagar', 'cancela', 'cancelar', 'suspende', 'suspender', 'deja de', 'pon en pausa'].map((p) => v(p, 'off')),
  ...['borra', 'borrar', 'elimina', 'eliminar', 'quita', 'quitar'].map((p) => v(p, 'delete')),
  ...['reanuda', 'reanudar', 'activa', 'activar', 'reactiva', 'reactivar', 'enciende', 'encender'].map((p) => v(p, 'on')),
  // it
  ...['ferma', 'fermare', 'interrompi', 'interrompere', 'sospendi', 'sospendere', 'metti in pausa', 'disattiva', 'disattivare', 'spegni', 'spegnere', 'annulla', 'annullare', 'smetti di', 'basta con'].map((p) => v(p, 'off')),
  ...['elimina', 'eliminare', 'cancella', 'cancellare', 'rimuovi', 'rimuovere'].map((p) => v(p, 'delete')),
  ...['riprendi', 'riprendere', 'riattiva', 'riattivare', 'attiva', 'attivare', 'accendi', 'accendere'].map((p) => v(p, 'on')),
  // pt
  ...['pare', 'parar', 'para', 'pausa', 'pausar', 'pause', 'desative', 'desativar', 'desativa', 'desligue', 'desliga', 'desligar', 'cancele', 'cancela', 'cancelar', 'suspenda', 'suspende', 'interrompa', 'interrompe', 'chega de'].map((p) => v(p, 'off')),
  ...['apague', 'apaga', 'apagar', 'exclua', 'exclui', 'excluir', 'remova', 'remove', 'remover', 'delete', 'deleta'].map((p) => v(p, 'delete')),
  ...['retome', 'retoma', 'retomar', 'reative', 'reativa', 'reativar', 'ative', 'ativa', 'ativar', 'ligue', 'liga', 'religue'].map((p) => v(p, 'on')),
  // ru
  ...['останови', 'остановите', 'остановить', 'стоп', 'приостанови', 'приостановите', 'приостановить', 'выключи', 'выключите', 'выключить', 'отключи', 'отключите', 'отключить', 'отмени', 'отмените', 'отменить', 'прекрати', 'прекратите', 'поставь на паузу', 'хватит'].map((p) => v(p, 'off')),
  ...['удали', 'удалите', 'удалить', 'убери', 'уберите'].map((p) => v(p, 'delete')),
  ...['возобнови', 'возобновите', 'возобновить', 'включи', 'включите', 'включить', 'запусти снова'].map((p) => v(p, 'on')),
  // ar
  ...['أوقف', 'اوقف', 'أوقفي', 'توقف عن', 'عطل', 'عطّل', 'ألغ', 'الغ', 'ألغِ', 'ألغي', 'الغي', 'إلغاء', 'الغاء', 'أطفئ', 'اطفئ'].map((p) => v(p, 'off')),
  ...['احذف', 'احذفي', 'امسح', 'أزل', 'ازل'].map((p) => v(p, 'delete')),
  ...['استأنف', 'استانف', 'شغل', 'شغّل', 'فعّل', 'فعل', 'أعد تشغيل', 'اعد تشغيل'].map((p) => v(p, 'on')),
  // zh (verb first: 停止每小时的任务)
  ...['停止', '停掉', '暂停', '关掉', '关闭', '取消', '别再', '不要再', '停'].map((p) => v(p, 'off')),
  ...['删除', '删掉'].map((p) => v(p, 'delete')),
  ...['恢复', '重新开始', '打开', '开启', '启用'].map((p) => v(p, 'on')),
]

/** Verbs that come last (tr hi ja ko, zh with 把, ar spoken order). A form matches when the message ENDS with it (before a polite ending). */
const VERB_LAST: Array<{ end: string; act: ScheduleAct }> = [
  // tr
  ...['durdur', 'durdurun', 'durdurur musun', 'duraklat', 'duraklatın', 'kapat', 'kapatın', 'kapatır mısın', 'iptal et', 'iptal edin', 'devre dışı bırak', 'sonlandır', 'bitir'].map((end) => ({ end, act: 'off' as const })), // i18n-ignore: a reading word list, never shown
  ...['sil', 'silin', 'kaldır', 'kaldırın'].map((end) => ({ end, act: 'delete' as const })),
  ...['devam ettir', 'yeniden başlat', 'aç', 'açın', 'etkinleştir', 'tekrar aç'].map((end) => ({ end, act: 'on' as const })), // i18n-ignore: a reading word list, never shown
  // hi
  ...['बंद करो', 'बंद कर दो', 'बंद करें', 'बंद कीजिए', 'रोको', 'रोक दो', 'रोकें', 'रोकिए', 'रद्द करो', 'रद्द करें', 'पॉज़ करो', 'पॉज करो', 'बंद'].map((end) => ({ end, act: 'off' as const })),
  ...['हटाओ', 'हटा दो', 'हटाएं', 'डिलीट करो', 'मिटाओ', 'मिटा दो'].map((end) => ({ end, act: 'delete' as const })),
  ...['फिर से शुरू करो', 'चालू करो', 'चालू करें', 'शुरू करो'].map((end) => ({ end, act: 'on' as const })),
  // ja
  ...['止めて', 'とめて', '止める', '停止して', '停止', '一時停止して', '一時停止', 'オフにして', 'オフ', '無効にして', '無効化して', '中止して', '中止', 'キャンセルして', 'キャンセル', 'やめて', '止めてください', '停止してください'].map((end) => ({ end, act: 'off' as const })),
  ...['削除して', '削除', '消して', '削除してください'].map((end) => ({ end, act: 'delete' as const })),
  ...['再開して', '再開', 'オンにして', '有効にして', '再開してください'].map((end) => ({ end, act: 'on' as const })),
  // ko
  ...['꺼줘', '꺼 줘', '꺼', '꺼주세요', '멈춰', '멈춰줘', '멈춰 줘', '멈춰주세요', '중지해', '중지해줘', '중지', '일시정지', '일시 정지', '정지해', '정지', '취소해', '취소해줘', '취소', '끄기', '비활성화'].map((end) => ({ end, act: 'off' as const })),
  ...['삭제해', '삭제해줘', '삭제', '지워', '지워줘'].map((end) => ({ end, act: 'delete' as const })),
  ...['다시 시작해', '재개해', '재개', '켜줘', '켜', '켜주세요', '활성화'].map((end) => ({ end, act: 'on' as const })),
  // zh (verb last: 把每小时的任务停了)
  ...['停了', '停掉', '停下', '停止', '暂停', '关了', '关掉', '关闭', '取消', '停', '关'].map((end) => ({ end, act: 'off' as const })),
  ...['删了', '删掉', '删除'].map((end) => ({ end, act: 'delete' as const })),
  ...['恢复', '打开', '开启'].map((end) => ({ end, act: 'on' as const })),
]

/** Words before the verb that do not change what is asked. */
const FILLERS = new Set([
  'please', 'pls', 'plz', 'can', 'could', 'would', 'will', 'you', 'u', 'hey', 'hi', 'ok', 'okay', 'now', 'just', 'acira', 'i', 'want', 'need', 'to', 'go', 'ahead', 'and', 'kindly', 'yo', 'so', 'right', 'quickly', "let's", 'lets', 'me', 'help', "i'd", 'like', 'we', 'should', 'oh', 'actually',
  'bitte', 'kannst', 'du', 'mal', 'jetzt', 'sofort', 'hallo', 'hey', 'ich', 'will', 'möchte', 'dass', 'könntest', 'würdest', 'sie', 'doch',
  "s'il", 'te', 'vous', 'plaît', 'plait', 'peux-tu', 'pouvez-vous', 'peux', 'tu', 'pouvez', 'merci', 'de', 'stp', 'svp', 'salut', 'je', 'veux', 'que', 'maintenant',
  'por', 'favor', 'puedes', 'podrías', 'podrias', 'hola', 'ahora', 'quiero', 'oye',
  'per', 'favore', 'puoi', 'potresti', 'ciao', 'ora', 'adesso', 'voglio', 'che',
  'você', 'voce', 'pode', 'poderia', 'olá', 'ola', 'agora', 'quero', 'oi',
  'пожалуйста', 'можешь', 'можете', 'привет', 'сейчас', 'хочу', 'чтобы', 'ты', 'вы',
  'lütfen', 'lutfen', 'hemen', 'şimdi',
  'من', 'فضلك', 'رجاء', 'رجاءً', 'الآن',
  'कृपया', 'अभी',
])

/** Endings after the object that do not change what is asked ("asap", "now", "please", "right now", "for now", "thanks"). Unknown trailing words are allowed too, within the length cap. */
const POLITE_END = ['please', 'pls', 'now', 'asap', 'right now', 'for now', 'thanks', 'thank you', 'immediately', 'bitte', 'sofort', 'jetzt', 'svp', "s'il te plaît", "s'il vous plaît", 'por favor', 'per favore', 'пожалуйста', 'lütfen', 'من فضلك', 'कृपया', 'ください', 'お願い', 'お願いします', '주세요', '좀', '请', '吧', '了', '啊', '一下'] // i18n-ignore: a reading word list, never shown

// ---- what names a schedule --------------------------------------------------------------------------------------------------

/** Words that name a schedule as such, per language (a word, or the start of one: "zeitplan" covers "zeitpläne" through its stem below). */
const ANCHORS: string[] = [
  // en
  'schedule', 'schedules', 'scheduled', 'scheduler', 'recurring', 'repeating', 'automation', 'automations', 'routine', 'routines', 'cron', 'background job', 'background task', 'background work',
  // de
  'zeitplan', 'zeitpläne', 'zeitplaene', 'geplant', 'geplante', 'geplanten', 'geplanter', 'wiederkehrend', 'wiederkehrende', 'wiederkehrenden', 'automatisierung', 'routine',
  // fr
  'planification', 'programmation', 'programmé', 'programmée', 'programmées', 'programmés', 'planifié', 'planifiée', 'planifiées', 'récurrent', 'récurrente', 'récurrentes', 'automatisation',
  // es
  'programación', 'programacion', 'programado', 'programada', 'programadas', 'programados', 'recurrente', 'recurrentes', 'automatización', 'automatizacion', 'rutina',
  // it
  'pianificazione', 'programmazione', 'programmato', 'programmata', 'programmate', 'pianificato', 'pianificata', 'ricorrente', 'ricorrenti', 'automazione',
  // pt
  'agendamento', 'agendamentos', 'agendado', 'agendada', 'agendadas', 'agendados', 'programação', 'programacao', 'recorrente', 'automação', 'automacao', 'rotina',
  // ru
  'расписание', 'расписания', 'расписанию', 'запланированн', 'регулярн', 'автоматизаци',
  // tr
  'zamanlama', 'zamanlamayı', 'zamanlanmış', 'zamanlanmis', 'planlı', 'otomasyon', 'rutin', 'tekrarlanan',
  // ar
  'الجدول', 'الجدولة', 'المجدولة', 'المجدول', 'مجدولة', 'مجدول', 'المتكررة', 'المتكرر', 'الأتمتة',
  // hi
  'शेड्यूल', 'शेड्यूल्ड', 'निर्धारित', 'ऑटोमेशन', 'दोहराने',
  // ja / zh / ko (substrings)
  'スケジュール', '予約', '定期', '自動化', '定时', '计划任务', '日程', '自动化', '定期', '일정', '스케줄', '예약', '반복', '자동화',
]

/** Cadence words (they anchor too). Substrings for the languages without spaces. */
const CADENCES: Array<[string, Cadence]> = [
  // hourly
  ...['hourly', 'every hour', 'each hour', 'per hour', 'stündlich', 'stuendlich', 'jede stunde', 'jeder stunde', 'toutes les heures', 'chaque heure', 'cada hora', 'por hora', 'ogni ora', 'orario', 'oraria', 'de hora em hora', 'a cada hora', 'toda hora', 'ежечасн', 'каждый час', 'saatlik', 'her saat', 'كل ساعة', 'ساعي', 'हर घंटे', 'घंटेवार', '毎時', '1時間ごと', '一時間ごと', '1時間毎', '每小时', '每个小时', '매시간', '시간마다'].map((w) => [w, 'hourly'] as [string, Cadence]),
  // weekdays (before daily: "every weekday" holds "day")
  ...['weekday', 'weekdays', 'every weekday', 'werktags', 'werktäglich', 'en semaine', 'días laborables', 'dias laborables', 'giorni feriali', 'dias úteis', 'dias uteis', 'по будням', 'hafta içi', 'أيام العمل', 'कार्यदिवस', '平日', '工作日', '평일'].map((w) => [w, 'weekdays'] as [string, Cadence]), // i18n-ignore: a reading word list, never shown
  // daily
  ...['daily', 'every day', 'each day', 'every morning', 'every evening', 'every night', 'nightly', 'täglich', 'taeglich', 'jeden tag', 'jeden morgen', 'jeden abend', 'quotidien', 'quotidienne', 'tous les jours', 'chaque jour', 'chaque matin', 'chaque soir', 'diario', 'diaria', 'cada día', 'cada dia', 'todos los días', 'todos los dias', 'cada mañana', 'giornaliero', 'giornaliera', 'quotidiano', 'quotidiana', 'ogni giorno', 'ogni mattina', 'ogni sera', 'diário', 'diária', 'todo dia', 'todos os dias', 'toda manhã', 'toda manha', 'ежедневн', 'каждый день', 'каждое утро', 'каждый вечер', 'günlük', 'gunluk', 'her gün', 'her gun', 'her sabah', 'كل يوم', 'يومي', 'يومية', 'كل صباح', 'हर दिन', 'रोज़', 'रोज', 'दैनिक', 'हर सुबह', '毎日', '毎朝', '毎晩', '每天', '每日', '每天早上', '매일', '매일 아침'].map((w) => [w, 'daily'] as [string, Cadence]), // i18n-ignore: a reading word list, never shown
  // weekly
  ...['weekly', 'every week', 'each week', 'wöchentlich', 'woechentlich', 'jede woche', 'hebdomadaire', 'chaque semaine', 'toutes les semaines', 'semanal', 'cada semana', 'todas las semanas', 'settimanale', 'ogni settimana', 'toda semana', 'todas as semanas', 'еженедельн', 'каждую неделю', 'haftalık', 'haftalik', 'her hafta', 'أسبوعي', 'كل أسبوع', 'साप्ताहिक', 'हर हफ्ते', 'हर हफ़्ते', '毎週', '每周', '每星期', '매주'].map((w) => [w, 'weekly'] as [string, Cadence]),
]

/** Words that carry no name of a schedule ("the hourly THING", "my reddit ONE"). */
const EMPTY = new Set([
  'the', 'a', 'an', 'my', 'our', 'your', 'back', 'this', 'that', 'these', 'those', 'it', 'its', 'all', 'of', 'for', 'on', 'in', 'at', 'from', 'with', 'about', 'thing', 'things', 'one', 'ones', 'job', 'jobs', 'task', 'tasks', 'work', 'stuff', 'run', 'runs', 'running', 'asap', 'qasap', 'now', 'please', 'pls', 'thanks', 'again', 'for', 'good', 'forever', 'anymore', 'any', 'more', 'right', 'away', 'immediately', 'up', 'out', 'off', 'down', 'on', 'there', 'here', 'agent', 'acira', 'bro', 'dude', 'man', 'mate', 'too', 'also', 'still', 'that\'s', 'is', 'are', 'doing', 'you\'re', 'which', 'what',
  'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einen', 'mein', 'meine', 'meinen', 'meiner', 'diese', 'diesen', 'dieser', 'mit', 'von', 'für', 'auf', 'aus', 'ab', 'ein', 'an', 'auf', 'fort', 'ding', 'job', 'aufgabe', 'aufgaben', 'bitte', 'sofort', 'jetzt', 'alle', 'alles', 'wieder', 'mal',
  'le', 'la', 'les', 'l\'', 'un', 'une', 'mon', 'ma', 'mes', 'ce', 'cette', 'ces', 'du', 'des', 'de', 'tâche', 'tâches', 'tache', 'taches', 'truc', 'en', 'pause', 'tout', 'toutes', 'tous',
  'el', 'los', 'las', 'mi', 'mis', 'este', 'esta', 'esa', 'ese', 'del', 'tarea', 'tareas', 'cosa', 'todo', 'todas', 'todos',
  'il', 'lo', 'gli', 'i', 'mio', 'mia', 'miei', 'mie', 'questo', 'questa', 'quello', 'quella', 'compito', 'attività', 'cosa', 'tutto', 'tutti', 'tutte',
  'o', 'a', 'os', 'as', 'meu', 'minha', 'meus', 'minhas', 'esse', 'essa', 'isso', 'do', 'da', 'dos', 'das', 'tarefa', 'tarefas', 'coisa',
  'мой', 'моё', 'мое', 'мою', 'мои', 'это', 'эту', 'этот', 'задачу', 'задачи', 'задача', 'все', 'всё', 'на', 'паузу',
  'bu', 'şu', 'benim', 'görevi', 'görev', 'işi', 'iş', 'şeyi', 'tüm', 'hepsini',
  'ال', 'هذا', 'هذه', 'المهمة', 'المهام', 'كل',
  'मेरा', 'मेरी', 'मेरे', 'यह', 'वह', 'वाला', 'वाली', 'काम', 'को', 'का', 'की', 'के', 'टास्क',
])

/** Words that end a control and begin a new task ("stop the hourly one and instead check twitter"): the message is then an ordinary one. */
const INSTEAD = new Set(['instead', 'stattdessen', 'statt', 'plutôt', 'plutot', 'lugar', 'invece', 'vez', 'вместо', 'yerine', 'بدلا', 'बजाय'])

const SPACED_MAX_WORDS = 12
const COMPACT_MAX_CHARS = 40

/** A cadence of the words, if they name one. Weekdays are looked for before daily ("every weekday"). */
function cadenceOf(t: string, words: readonly string[]): Cadence | undefined {
  for (const [w, c] of CADENCES) if (hasWord(t, words, w)) return c
  return undefined
}

/** `w` (one word or a phrase) in the text: as whole words in a spaced language (a word may also be a stem: "ежечасн" in "ежечасную"), as a substring where there are no spaces. */
function hasWord(t: string, words: readonly string[], w: string): boolean {
  if (NO_SPACES.test(w) || /[가-힯]/u.test(w)) return t.includes(w)
  const parts = w.split(' ')
  if (parts.length === 1) return words.some((x) => x === w || (w.length >= 5 && x.startsWith(w)))
  for (let i = 0; i + parts.length <= words.length; i++) if (parts.every((p, j) => words[i + j] === p || (j === parts.length - 1 && p.length >= 5 && words[i + j]!.startsWith(p)))) return true
  return false
}

function anchoredBy(t: string, words: readonly string[]): boolean {
  return ANCHORS.some((a) => hasWord(t, words, a))
}

/** The control verb of the message, and the index of the first word after it (spaced languages). */
function verbFirst(words: readonly string[]): { act: ScheduleAct; rest: number; verb: string; particle?: string[]; loose: boolean } | undefined {
  let i = 0
  while (i < words.length && i < 6 && FILLERS.has(words[i]!)) i++
  // the longest phrase first ("turn off" before "turn", "mets en pause" before "mets")
  let best: { act: ScheduleAct; rest: number; particle?: string[]; len: number; loose: boolean } | undefined
  for (const f of VERB_FIRST) {
    const n = f.words.length
    if (i + n > words.length) continue
    if (!f.words.every((w, j) => words[i + j] === w)) continue
    if (f.particle && !words.slice(i + n).some((w) => f.particle!.includes(w))) continue
    if (!best || n > best.len || (n === best.len && f.particle && !best.particle)) best = { act: f.act, rest: i + n, len: n, ...(f.particle ? { particle: f.particle } : {}), loose: n === 1 && LOOSE.has(f.words[0]!) }
  }
  return best ? { act: best.act, rest: best.rest, verb: words.slice(best.rest - best.len, best.rest).join(' '), ...(best.particle ? { particle: best.particle } : {}), loose: best.loose === true } : undefined
}

/** For the languages written without spaces, or that put the verb last: the verb at the start or the end of the text, polite endings removed. */
function verbAtEdge(t: string): { act: ScheduleAct; body: string; verb: string } | undefined {
  let s = t.replace(/[\s.,;:!?。！？、…]+$/u, '').trim()
  for (let k = 0; k < 3; k++) {
    const p = POLITE_END.find((e) => s.endsWith(e) && s.length > e.length)
    if (!p) break
    s = s.slice(0, s.length - p.length).replace(/[\s.,;:!?。！？、…]+$/u, '').trim()
  }
  const ends = VERB_LAST.filter((f) => s.endsWith(f.end) && (s.length === f.end.length || /[\s぀-ヿ㐀-鿿가-힯を을를은는이가了把]/u.test(s.charAt(s.length - f.end.length - 1)) || NO_SPACES.test(f.end))).sort((a, b) => b.end.length - a.end.length)[0]
  if (ends) return { act: ends.act, body: s.slice(0, s.length - ends.end.length), verb: ends.end }
  // zh / ja verb first without spaces: 停止每小时的任务
  const first = VERB_FIRST.filter((f) => f.words.length === 1 && NO_SPACES.test(f.words[0]!) && s.startsWith(f.words[0]!)).sort((a, b) => b.words[0]!.length - a.words[0]!.length)[0]
  if (first) return { act: first.act, body: s.slice(first.words[0]!.length), verb: first.words[0]! }
  return undefined
}

/**
 * The control the person's words ask for, or undefined for an ordinary message. Deterministic; no model; only the shape of the words (a schedule list is not needed: `matchSchedules` decides,
 * with the list, whether unanchored words name one).
 */
export function readScheduleWords(text: string): ScheduleWords | undefined {
  if (typeof text !== 'string') return undefined
  const t = normalize(text)
  if (!t || t.length > 160) return undefined
  const words = tokens(t)
  if (words.length === 0) return undefined
  const compact = NO_SPACES.test(t) || /[가-힯]/u.test(t)
  if (!compact && words.length > SPACED_MAX_WORDS) return undefined
  if (compact && t.replace(/\s/g, '').length > COMPACT_MAX_CHARS) return undefined
  if (words.some((w) => INSTEAD.has(w))) return undefined
  let act: ScheduleAct | undefined
  let loose = false
  let verb = ''
  let objectWords: string[] = []
  const first = verbFirst(words)
  if (first) {
    act = first.act
    loose = first.loose
    verb = first.verb
    objectWords = words.slice(first.rest).filter((w) => !first.particle?.includes(w))
  } else {
    const edge = verbAtEdge(t)
    if (!edge) return undefined
    act = edge.act
    verb = edge.verb
    objectWords = tokens(edge.body)
  }
  const cadence = cadenceOf(t, words)
  const anchored = cadence !== undefined || anchoredBy(t, words)
  const verbWords = new Set(VERB_FIRST.flatMap((f) => [...f.words, ...(f.particle ?? [])]))
  const generic = (w: string): boolean => EMPTY.has(w) || FILLERS.has(w) || verbWords.has(w) || CADENCES.some(([c]) => c === w || (c.length >= 5 && w.startsWith(c))) || ANCHORS.some((a) => a === w || (a.length >= 5 && w.startsWith(a))) || /^\d+$/.test(w)
  // security review SW (20 Dec 2026): "the scheduled post on reddit", "my scheduled payment" are a site's own items; "scheduled" anchors only before a generic word or at the end
  const adj = words.findIndex((w) => SCHEDULED_ADJ.test(w))
  const siteItem = adj >= 0 && adj + 1 < words.length && !generic(words[adj + 1]!) && !INSTEAD.has(words[adj + 1]!)
  const namesSite = ADDRESS.test(t) || words.some((w, i) => SITE_PREP.has(w) && i + 1 < words.length && !generic(words[i + 1]!) && i > (first?.rest ?? 0))
  // a cadence or schedule word of several words ("toutes les heures", "cada hora", "every hour") leaves none of its words behind as words of their own
  const spaced = objectWords.slice()
  for (const phrase of [...CADENCES.map(([c]) => c), ...ANCHORS].filter((x) => x.includes(' ') || x.length <= 4)) {
    const parts = phrase.split(' ')
    for (let i = 0; i + parts.length <= spaced.length; i++) if (parts.every((p, j) => spaced[i + j] === p)) spaced.splice(i, parts.length, '')
  }
  let terms = spaced.filter((w) => w.length >= 3 && !generic(w))
  if (compact) {
    // the languages without spaces: what is left once the verb, the cadence, the schedule words and the particles are taken out ("把每小时的任务停了" leaves nothing)
    let rest = objectWords.join('')
    for (const [c] of CADENCES) rest = rest.split(c).join('')
    for (const a of ANCHORS) rest = rest.split(a).join('')
    rest = rest.replace(COMPACT_EMPTY, '').replace(/\s/g, '')
    terms = rest.length >= 2 ? [rest] : []
  }
  const scheduleWord = !siteItem && anchoredBy(t, words)
  const anchoredNow = !siteItem && (cadence !== undefined || anchored)
  // an object is needed: a bare "stop" is a stop phrase (handled apart), "stop it" names nothing
  if (!anchoredNow && terms.length === 0) return undefined
  return { act, ...(cadence ? { cadence } : {}), anchored: anchoredNow, terms, text: t, object: objectWords, verb, ...(loose ? { loose: true } : {}), ...(scheduleWord ? { scheduleWord: true } : {}), ...(siteItem ? { siteItem: true } : {}), ...(namesSite ? { namesSite: true } : {}) }
}

// ---- matching -------------------------------------------------------------------------------------------------------------

/** The words of a schedule that can name it: its title, the sites in its task, the longer words of its task. */
function keysOf(s: ScheduleLike): string[] {
  const text = normalize(`${s.title} ${s.prompt ?? ''}`)
  const out = new Set<string>()
  for (const w of tokens(text)) {
    if (w.length < 3 || EMPTY.has(w) || FILLERS.has(w)) continue
    out.add(w)
    // a site ("reddit.com", "r/acirabrowser"): its name too
    for (const part of w.split(/[.:@_]/)) if (part.length >= 3 && !['www', 'com', 'org', 'net', 'http', 'https'].includes(part)) out.add(part)
  }
  return [...out]
}

/** Two words name the same thing: equal, or one is the other with an ending ("posting" / "posts", "replies" / "reply"). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true
  const n = Math.min(a.length, b.length)
  if (n < 4) return false
  let k = 0
  while (k < n && a[k] === b[k]) k++
  return k >= 4 && k >= Math.ceil(n * 0.6)
}

/** The title's own words (generic ones left out). */
function titleWords(title: string): string[] {
  return tokens(normalize(title)).filter((w) => w.length >= 2 && !EMPTY.has(w) && !FILLERS.has(w))
}

/**
 * The schedule's title written as a phrase in the words ("pause my reddit replies", "the music digest one"). A one-word title counts only as "my <title>", "the <title> one" or "<title> schedule",
 * so a common word ("stop the music") never names a schedule called "Music".
 */
function titleIn(w: ScheduleWords, s: ScheduleLike): boolean {
  const tw = titleWords(s.title)
  if (tw.length === 0) return false
  if (NO_SPACES.test(w.text) || /[가-힯]/u.test(w.text)) return normalize(s.title).replace(/\s/g, '').length >= 2 && w.text.replace(/\s/g, '').includes(normalize(s.title).replace(/\s/g, ''))
  const o = w.object
  for (let i = 0; i + tw.length <= o.length; i++) {
    if (!tw.every((x, j) => sameWord(o[i + j]!, x))) continue
    if (tw.length >= 2) return true
    const before = o[i - 1], after = o[i + 1]
    if ((before && OWN_BEFORE.has(before)) || (after && OWN_AFTER.has(after))) return true
  }
  return false
}
const OWN_BEFORE = new Set(['my', 'mein', 'meine', 'meinen', 'mon', 'ma', 'mes', 'mi', 'mis', 'mio', 'mia', 'meu', 'minha', 'мой', 'мою', 'мои', 'benim'])
const OWN_AFTER = new Set(['one', 'schedule', 'job', 'task', 'zeitplan', 'planification', 'programación', 'pianificazione', 'agendamento', 'расписание'])

/**
 * The other words name this schedule: EVERY one is the schedule's own (its title, its task, its site), and there are two or more of them or the one is a word of its title
 * ("the music digest schedule", "the reddit schedule"); never "the daily digest emails from medium" (emails, medium are not the schedule's).
 */
function termsName(w: ScheduleWords, s: ScheduleLike): boolean {
  if (w.terms.length === 0) return false
  const keys = keysOf(s)
  const title = titleWords(s.title)
  const compact = NO_SPACES.test(w.text) || /[가-힯]/u.test(w.text)
  if (compact) return w.terms.every((t) => keys.some((k) => k.length >= 2 && t.includes(k) && t.replace(k, '').replace(COMPACT_EMPTY, '').length === 0))
  if (!w.terms.every((t) => keys.some((k) => sameWord(t, k)))) return false
  return w.terms.length >= 2 || title.some((k) => sameWord(w.terms[0]!, k))
}

export interface ScheduleMatch {
  /** The schedules the words name, in the list's order. Empty = none. */
  matches: readonly ScheduleLike[]
  /** True when the words named exactly what they mean (a title, the schedule's own words, a cadence with generic words): ONE match is then switched at once. False = show them to pick from. */
  specific: boolean
}

/**
 * Which of `list` the words name (security review SW-1 / SW-2, RULED 20 Dec 2026). Switched at once only when the words name exactly one schedule: its title as a phrase, its own words, or generic words
 * ("the hourly thing", "the daily one", "it") with a matching cadence. A cadence never picks a schedule by itself when the other words are not the schedule's ("cancel my daily newsletter
 * subscription", "stop the hourly price alerts on amazon"). Vague words with a schedule word ("turn off the schedule") show the schedules to pick from. Anything else is an ordinary message:
 * undefined. A site's own item ("delete the scheduled post on reddit") is never a schedule, and a deletion that names a site is never offered.
 */
export function matchSchedules(w: ScheduleWords, list: readonly ScheduleLike[]): ScheduleMatch | undefined {
  if (w.siteItem) return undefined
  if (w.act === 'delete' && w.namesSite) return undefined
  // the title as a phrase, and no word of their own beside it ("remove the duplicates from my reddit replies" is a task)
  const titled = list.filter((s) => titleIn(w, s) && w.terms.every((t) => keysOf(s).some((k) => sameWord(t, k))))
  if (titled.length > 0) return { matches: titled, specific: titled.length === 1 }
  if (!w.anchored) return undefined
  const byCadence = w.cadence ? list.filter((s) => cadenceFits(w.cadence!, s.kind)) : list
  if (w.terms.length === 0) {
    if (w.cadence) return { matches: byCadence, specific: true }
    return w.scheduleWord ? { matches: [...list], specific: false } : undefined
  }
  const named = byCadence.filter((s) => termsName(w, s))
  if (named.length > 0) return { matches: named, specific: true }
  if (!w.scheduleWord) return undefined
  // a schedule word with words that name no schedule clearly: the ones that share a word, to pick from (none: said so)
  const near = byCadence.filter((s) => { const keys = keysOf(s); return w.terms.some((t) => keys.some((k) => sameWord(t, k))) })
  return { matches: near, specific: false }
}

/** A stop that may end a task at once: stop, cancel, end, kill (never mute, pause, drop or turn off), in the 13 languages. */
const STOP_VERBS = new Set(['stop', 'cancel', 'end', 'kill', 'halt', 'abort', 'stopp', 'stoppe', 'stoppen', 'beende', 'beenden', 'abbrechen', 'brich', 'hör', 'hoer', 'höre', 'arrête', 'arrete', 'arrêter', 'arreter', 'arrêtez', 'stopper', 'annule', 'annuler', 'detén', 'deten', 'detener', 'para', 'parar', 'cancela', 'cancelar', 'ferma', 'fermare', 'interrompi', 'annulla', 'annullare', 'pare', 'cancele', 'interrompa', 'останови', 'остановите', 'остановить', 'отмени', 'отмените', 'отменить', 'прекрати', 'прекратите', 'стоп', 'أوقف', 'اوقف', 'ألغ', 'الغ', 'ألغِ', 'ألغي', 'الغي', 'إلغاء', 'الغاء', '停止', '停掉', '停了', '停下', '取消', '停', 'durdur', 'durdurun', 'iptal et', 'iptal edin', 'sonlandır', 'रोको', 'रोक दो', 'रोकें', 'रोकिए', 'रद्द करो', 'रद्द करें', 'बंद करो', '止めて', 'とめて', '停止して', '中止', '中止して', 'キャンセル', 'キャンセルして', 'やめて', '止めてください', '停止してください', '멈춰', '멈춰줘', '멈춰 줘', '멈춰주세요', '중지', '중지해', '중지해줘', '취소', '취소해', '취소해줘', '정지', '정지해'])

/** Words that say a running TASK is meant ("the lyon task", "the netflix search", "the agent's music job"), in the 13 languages. */
const RUN_WORDS = new Set(['task', 'tasks', 'job', 'run', 'search', 'research', 'agent', "agent's", 'chat', 'aufgabe', 'suche', 'recherche', 'agenten', 'tâche', 'tache', "l'agent", 'tarea', 'búsqueda', 'busqueda', 'investigación', 'agente', 'attività', 'compito', 'ricerca', 'tarefa', 'pesquisa', 'задачу', 'задача', 'поиск', 'агента', 'görev', 'görevi', 'arama', 'aramayı', 'araştırma', 'المهمة', 'البحث', 'الوكيل', 'टास्क', 'काम', 'खोज', 'タスク', '検索', '調査', 'エージェント', '작업', '검색', '에이전트', '任务', '搜索', '调查'])
const COMPACT_RUN_WORDS = ['タスク', '検索', '調査', 'エージェント', '작업', '검색', '에이전트', '任务', '搜索', '调查']

/** The words say a running task is meant (a task word with a stop verb): a named stop may then end it at once; never "stop the music", "mute the music", "cancel my netflix". */
export function namesATask(w: ScheduleWords): boolean {
  if (w.act !== 'off' || !STOP_VERBS.has(w.verb)) return false
  if (NO_SPACES.test(w.text) || /[\uac00-\ud7af]/u.test(w.text)) return COMPACT_RUN_WORDS.some((x) => w.text.includes(x))
  return w.object.some((x) => RUN_WORDS.has(x))
}

/**
 * 14.11 Insider 2 (Q4, SS2-1 RULED 20 Dec 2026): the words stop THIS running task: a stop verb (stop, cancel, end, kill), a task word ("task", "job", "search"...), and every other word is a word
 * of the task's title ("stop the lyon task" -> "Lyon hotels under 100 euros"). "stop the music", "mute the music", "cancel my netflix", "pause the video" never stop a task.
 */
export function wordsNameTitle(w: ScheduleWords, title: string): boolean {
  if (!namesATask(w)) return false
  const tw = tokens(normalize(title)).filter((x) => x.length >= 3)
  if (NO_SPACES.test(w.text) || /[\uac00-\ud7af]/u.test(w.text)) {
    let rest = w.object.join('')
    for (const x of COMPACT_RUN_WORDS) rest = rest.split(x).join('')
    rest = rest.replace(COMPACT_EMPTY, '').replace(/\s/g, '')
    return rest.length >= 2 && normalize(title).replace(/\s/g, '').includes(rest)
  }
  const own = w.object.filter((t) => t.length >= 3 && !RUN_WORDS.has(t) && !EMPTY.has(t) && !FILLERS.has(t))
  return own.length > 0 && own.every((t) => tw.some((k) => sameWord(t, k)))
}

function cadenceFits(c: Cadence, kind: string | undefined): boolean {
  if (!kind) return false
  if (c === 'daily') return kind === 'daily' || kind === 'weekdays'
  return kind === c
}

/** A plain stop phrase ("stop", "cancel" ... in the 13 languages): the person pressing Stop. */
export { isStopPhrase }

// ---- the agent's other own things (founder, 20 Dec 2026: "remove stuff like schedules etc from the chat") -------------------------------------------------
// Words that manage the running task, a saved skill or the agent's own settings are never a task either. The running task and a skill are acted on (a Stop, a removal that asks once); anything
// else about the agent's own settings is ONE plain line with a button to the right page of Settings. "post my replies every hour" or "check reddit hourly and summarise" stay tasks: these words
// must name the agent's own thing (a task word, "skill", or a settings word with "my" / "your" / "Acira" / "settings"), carry no address and no task verb.

/** Words that name the running task (or everything the agent is doing). */
const TASK_WORDS = ['task', 'tasks', 'agent', 'doing', 'working', 'everything', 'run', 'current', 'running', 'aufgabe', 'aufgaben', 'alles', 'machst', 'tâche', 'tâches', 'tache', "l'agent", 'tout', 'fais', 'tarea', 'tareas', 'agente', 'todo', 'haces', 'attività', 'compito', 'tutto', 'fai', 'tarefa', 'tarefas', 'tudo', 'fazendo', 'задачу', 'задача', 'задачи', 'агента', 'всё', 'все', 'görevi', 'görev', 'ajanı', 'her şeyi', 'المهمة', 'الوكيل', 'كل شيء', 'टास्क', 'काम', 'एजेंट', 'सब कुछ', 'タスク', '作業', 'エージェント', '全部', '작업', '태스크', '에이전트', '모두', '任务', '代理', '全部', '所有任务'] // i18n-ignore: a reading word list, never shown

/** Words that name a saved skill. */
const SKILL_WORDS = ['skill', 'skills', 'fähigkeit', 'compétence', 'compétences', 'habilidad', 'habilidades', 'abilità', 'habilidade', 'habilidades', 'навык', 'навыки', 'навыка', 'beceri', 'beceriyi', 'beceriler', 'مهارة', 'المهارة', 'المهارات', 'स्किल', 'कौशल', 'スキル', '스킬', '技能']

/** A page of Settings › Your AI, by the words that name it (a word, or the start of one). */
export type SettingsPage = 'rules' | 'memory' | 'model' | 'plan' | 'connectors' | 'vault' | 'skills' | 'schedules' | 'settings'
const PAGE_WORDS: Array<[string, SettingsPage]> = [
  ...['rules', 'rule', 'regeln', 'règles', 'reglas', 'regole', 'regras', 'правила', 'kurallar', 'القواعد', 'قواعدي', 'قواعدك', 'नियम', 'ルール', '규칙', '规则'].map((w) => [w, 'rules'] as [string, SettingsPage]),
  ...['memory', 'memories', 'gedächtnis', 'erinnerungen', 'mémoire', 'souvenirs', 'memoria', 'recuerdos', 'ricordi', 'memória', 'memórias', 'память', 'bellek', 'hafıza', 'الذاكرة', 'ذاكرتك', 'मेमोरी', 'याददाश्त', 'メモリ', '記憶', '메모리', '기억', '记忆'].map((w) => [w, 'memory'] as [string, SettingsPage]),
  ...['model', 'models', 'ai', 'provider', 'api key', 'modell', 'ki', 'modèle', 'ia', 'modelo', 'modello', 'модель', 'ии', 'yapay zeka', 'النموذج', 'نموذجك', 'मॉडल', 'モデル', '모델', '模型'].map((w) => [w, 'model'] as [string, SettingsPage]),
  ...['usage', 'credits', 'nutzung', 'guthaben', 'utilisation', 'crédits', 'uso', 'créditos', 'utilizzo', 'crediti', 'использование', 'кредиты', 'kullanım', 'kredi', 'الاستخدام', 'الرصيد', 'उपयोग', 'क्रेडिट', '使用量', 'クレジット', '사용량', '크레딧', '用量', '额度'].map((w) => [w, 'plan'] as [string, SettingsPage]),
  ...['connectors', 'connector', 'integrations', 'connected apps', 'konnektoren', 'connecteurs', 'conectores', 'connettori', 'коннекторы', 'bağlayıcılar', 'الموصلات', 'कनेक्टर', 'コネクタ', '커넥터', '连接器'].map((w) => [w, 'connectors'] as [string, SettingsPage]),
  ...['vault', 'saved passwords', 'tresor', 'coffre', 'bóveda', 'cassaforte', 'cofre', 'хранилище', 'kasa', 'الخزنة', 'वॉल्ट', '保管庫', '보관함', '保险库'].map((w) => [w, 'vault'] as [string, SettingsPage]),
  ...SKILL_WORDS.map((w) => [w, 'skills'] as [string, SettingsPage]),
  ...['schedules', 'zeitpläne', 'planifications', 'programaciones', 'pianificazioni', 'agendamentos', 'расписания', 'zamanlamalar', 'الجداول', 'शेड्यूल', 'スケジュール', '일정', '计划任务', '定时任务'].map((w) => [w, 'schedules'] as [string, SettingsPage]),
  ...['settings', 'einstellungen', 'paramètres', 'réglages', 'ajustes', 'configuración', 'impostazioni', 'configurações', 'настройки', 'ayarlar', 'الإعدادات', 'सेटिंग्स', '設定', '설정', '设置'].map((w) => [w, 'settings'] as [string, SettingsPage]),
]

/** "my", "your", "Acira", "the agent's" in the 13 languages: what makes a settings word the agent's own (not "the rules of chess"). */
const OWN_WORDS = new Set(['my', 'your', 'acira', "acira's", "agent's", 'mein', 'meine', 'meinen', 'meiner', 'dein', 'deine', 'deinen', 'deiner', 'ihre', 'ihren', 'mes', 'ma', 'mon', 'tes', 'ta', 'ton', 'vos', 'votre', 'mi', 'mis', 'tu', 'tus', 'mio', 'mia', 'miei', 'mie', 'tuo', 'tua', 'tuoi', 'tue', 'meu', 'minha', 'meus', 'minhas', 'seu', 'sua', 'teu', 'мои', 'мой', 'моя', 'мою', 'твои', 'твой', 'твоя', 'твою', 'ваши', 'ваш', 'вашу', 'benim', 'senin', 'sizin', 'मेरे', 'मेरी', 'मेरा', 'तुम्हारे', 'तुम्हारी', 'आपके', 'आपकी'])
const OWN_COMPACT = ['私の', 'あなたの', '내 ', '나의', '너의', '당신의', '我的', '你的', 'acira']

/** Task verbs: words that make a message a task even when it names a settings word ("email my rules to Sam"). */
const TASK_VERBS = new Set(['email', 'send', 'post', 'write', 'reply', 'search', 'find', 'buy', 'book', 'check', 'summarise', 'summarize', 'read', 'compare', 'download', 'upload', 'fill', 'order', 'translate', 'print', 'share', 'look', 'research', 'browse', 'visit', 'go', 'schreibe', 'sende', 'suche', 'finde', 'kaufe', 'écris', 'envoie', 'cherche', 'trouve', 'achète', 'escribe', 'envía', 'busca', 'encuentra', 'compra', 'scrivi', 'invia', 'cerca', 'trova', 'compra', 'escreva', 'envie', 'procure', 'encontre', 'compre', 'напиши', 'отправь', 'найди', 'купи'])

export type AgentWords =
  | { area: 'task' }
  | { area: 'skill'; act: ScheduleAct; terms: string[]; text: string }
  | { area: 'settings'; page: SettingsPage }

const ADDRESS = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|org|net|io|dev|app|co|de|fr|es|it|ru|jp|cn|uk|test|example)\b/i

/**
 * The agent's own thing the words manage, or undefined. A schedule is read by readScheduleWords first; this reads the running task, a skill, or a settings page. Deterministic, no model.
 */
export function readAgentWords(text: string): AgentWords | undefined {
  if (typeof text !== 'string') return undefined
  const t = normalize(text)
  if (!t || t.length > 160 || ADDRESS.test(t)) return undefined
  const words = tokens(t)
  const compact = NO_SPACES.test(t) || /[가-힯]/u.test(t)
  if (words.length === 0 || (!compact && words.length > SPACED_MAX_WORDS) || (compact && t.replace(/\s/g, '').length > COMPACT_MAX_CHARS)) return undefined
  if (words.some((w) => INSTEAD.has(w))) return undefined
  const has = (w: string): boolean => hasWord(t, words, w)
  const first = verbFirst(words)
  const edge = first ? undefined : verbAtEdge(t)
  const act = first?.act ?? edge?.act
  const object = first ? words.slice(first.rest).filter((w) => !first.particle?.includes(w)) : edge ? tokens(edge.body) : []
  // the running task: a stop verb and nothing but task words ("stop the task", "cancel the current task", "stop what you're doing", "pause the agent")
  if (act === 'off' && object.length > 0 && object.some((w) => TASK_WORDS.includes(w)) && object.every((w) => TASK_WORDS.includes(w) || EMPTY.has(w) || FILLERS.has(w) || w === "you're" || w === 'are')) return { area: 'task' }
  if (act === 'off' && compact && TASK_WORDS.some((w) => (NO_SPACES.test(w) || /[가-힯]/u.test(w)) && t.includes(w)) && !SKILL_WORDS.some((w) => t.includes(w))) {
    const rest = edge ? edge.body.replace(/[\s]/g, '') : ''
    if (rest.length <= 8) return { area: 'task' }
  }
  // a saved skill: "remove my reddit skill", "turn off the inbox skill", "lösche den Skill"
  if (act && SKILL_WORDS.some(has)) {
    const terms = object.filter((w) => w.length >= 3 && !EMPTY.has(w) && !FILLERS.has(w) && !SKILL_WORDS.includes(w) && !/^\d+$/.test(w))
    return { area: 'skill', act, terms, text: t }
  }
  // a settings page of the agent's own: a settings word with "my" / "your" / "Acira" / "settings", no task verb
  if (words.some((w) => TASK_VERBS.has(w))) return undefined
  const own = words.some((w) => OWN_WORDS.has(w)) || OWN_COMPACT.some((w) => t.includes(w)) || PAGE_WORDS.some(([w, p]) => p === 'settings' && has(w))
  if (!own) return undefined
  const page = PAGE_WORDS.find(([w, p]) => p !== 'settings' && has(w))?.[1] ?? (PAGE_WORDS.some(([w, p]) => p === 'settings' && has(w)) ? 'settings' : undefined)
  return page ? { area: 'settings', page } : undefined
}

export interface SkillLike { id: string; name: string; description?: string }

/** Which saved skills the words name: their own words (any of them); none named = all when the words named no skill in particular. */
export function matchSkills(w: Extract<AgentWords, { area: 'skill' }>, list: readonly SkillLike[]): readonly SkillLike[] {
  if (w.terms.length === 0) return list
  const keysOfSkill = (k: SkillLike): string[] => tokens(normalize(`${k.name} ${k.description ?? ''}`)).filter((x) => x.length >= 3 && !EMPTY.has(x))
  return list.filter((k) => { const keys = keysOfSkill(k); return w.terms.some((t) => keys.some((x) => sameWord(t, x))) || ((NO_SPACES.test(w.text) || /[가-힯]/u.test(w.text)) && keys.some((x) => w.text.includes(x))) })
}
