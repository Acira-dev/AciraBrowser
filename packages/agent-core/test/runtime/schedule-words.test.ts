// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 Insider 2 (founder, 20 Dec 2026: "stop the hourly thing qasap" got a plan card). Words that ask to stop, pause, turn off, cancel, delete or resume a schedule are read here, in the 13
// languages, and matched against the person's schedules; an ordinary task that merely mentions an hour is never one.
import { describe, expect, it } from 'vitest'
import { matchSchedules, readAgentWords, readScheduleWords, wordsNameTitle, type ScheduleLike } from '../../src/runtime/schedule-words'

const REDDIT: ScheduleLike = { id: 's1', title: 'Reddit replies', prompt: 'Reply to new posts on reddit.com/r/acirabrowser', enabled: true, kind: 'hourly' }
const NEWS: ScheduleLike = { id: 's2', title: 'Morning news', prompt: 'Summarise the top stories on news.example', enabled: true, kind: 'daily' }
const YT: ScheduleLike = { id: 's3', title: 'YouTube digest', prompt: 'List new videos from my subscriptions on youtube.com', enabled: true, kind: 'weekly' }
const LIST = [REDDIT, NEWS, YT]
const ids = (text: string, list: readonly ScheduleLike[] = LIST): string[] | undefined => {
  const w = readScheduleWords(text)
  const m = w && matchSchedules(w, list)
  return m?.matches.map((s) => s.id)
}

describe('words that control a schedule', () => {
  it.each([
    ['stop the hourly thing', 'off', ['s1']],
    ['stop the hourly thing qasap', 'off', ['s1']],
    ['Stop the hourly thing, please!', 'off', ['s1']],
    ['pause my reddit replies', 'off', ['s1']],
    ['turn off the schedule', 'off', ['s1', 's2', 's3']], // vague: shown to pick from (not specific)
    ['turn the hourly one off', 'off', ['s1']],
    ['cancel the daily one', 'off', ['s2']],
    ['can you please stop the reddit schedule', 'off', ['s1']],
    ['hey acira stop the weekly youtube job now', 'off', ['s3']],
    ['delete the hourly schedule', 'delete', ['s1']],
    ['resume my reddit schedule', 'on', ['s1']],
    ['turn the daily schedule back on', 'on', ['s2']],
  ] as const)('%s', (text, act, want) => {
    expect(readScheduleWords(text)?.act).toBe(act)
    expect(ids(text)).toEqual(want)
  })

  it.each([
    ['de', 'Stopp den stündlichen Job'],
    ['de', 'Schalte den Zeitplan für Reddit aus'],
    ['de', 'bitte pausiere die stündliche Aufgabe'],
    ['fr', 'arrête la tâche de toutes les heures'],
    ['fr', 'désactive la planification reddit'],
    ['es', 'detén la tarea de cada hora'],
    ['es', 'pausa la programación de reddit'],
    ['it', 'ferma il compito ogni ora'],
    ['pt', 'pare o agendamento de hora em hora'],
    ['ru', 'останови ежечасную задачу'],
    ['tr', 'saatlik görevi durdur'],
    ['ar', 'أوقف المهمة كل ساعة'],
    ['hi', 'हर घंटे वाला काम बंद करो'],
    ['ja', '毎時のスケジュールを止めて'],
    ['ko', '매시간 작업 꺼줘'],
    ['zh', '停止每小时的任务'],
    ['zh', '把每小时的任务停了'],
  ])('%s: %s', (_lang, text) => {
    const w = readScheduleWords(text)
    expect(w?.act).toBe('off')
    expect(ids(text)).toEqual(['s1'])
  })

  it('a German turn-on and delete', () => {
    expect(readScheduleWords('schalte den täglichen Zeitplan wieder ein')?.act).toBe('on')
    expect(readScheduleWords('lösche den wöchentlichen Zeitplan')?.act).toBe('delete')
    expect(ids('lösche den wöchentlichen Zeitplan')).toEqual(['s3'])
  })

  it('several match: all of them (the chat shows them with their switches); none: empty', () => {
    const two: ScheduleLike[] = [REDDIT, { ...NEWS, id: 's4', title: 'Hacker News check', kind: 'hourly' }]
    expect(ids('stop the hourly thing', two)).toEqual(['s1', 's4'])
    expect(ids('turn off the twitter schedule')).toEqual([])
    expect(ids('stop the hourly thing', [NEWS])).toEqual([])
    const generic = matchSchedules(readScheduleWords('turn off the schedule')!, [REDDIT])
    expect(generic).toEqual({ matches: [REDDIT], specific: false })
  })
})

describe('ordinary messages stay ordinary', () => {
  it.each([
    'check reddit every hour and summarise',
    'Check Reddit every hour and summarise the new posts',
    'every hour check reddit and stop when you find a new post',
    'schedule a daily summary of my inbox',
    'set up an hourly check of reddit',
    'stop',
    'stop it',
    'cancel',
    'Para mañana revisa reddit',
    'stop the hourly thing and instead check twitter every day',
    'what does my hourly schedule do?',
    'stop posting',
    'cancel my daily newsletter subscription on substack',
    'stop the hourly price alerts on amazon',
    'turn off the daily digest emails from medium',
    'delete the scheduled post on reddit',
    'cancel my scheduled payment',
    'stop the music',
    'pause the youtube video',
    'summarise the top stories on news.example',
  ])('%s', (text) => {
    expect(ids(text)).toBeUndefined()
  })

  it('words without a schedule word name a schedule only with ALL of its words, and only to turn it off', () => {
    expect(ids('pause the music on youtube')).toBeUndefined() // "music" is not the schedule's
    expect(ids('stop using amazon')).toBeUndefined()
    expect(ids('stop following john on reddit')).toBeUndefined()
    expect(ids('enable dark mode on reddit')).toBeUndefined() // a turn-on needs a schedule word
    expect(ids('remove the duplicates from my reddit replies')).toBeUndefined() // a deletion too
    expect(ids('cancel my reddit replies')).toEqual(['s1']) // "my <title>": the person's own schedule by its name (security review SW-2 rule)
  })
})

describe('the agent\'s other own things', () => {
  it.each([
    ['stop the task', { area: 'task' }],
    ['cancel the current task', { area: 'task' }],
    ["stop what you're doing", { area: 'task' }],
    ['pause the agent', { area: 'task' }],
    ['stop everything', { area: 'task' }],
    ['brich die Aufgabe ab', { area: 'task' }],
    ['arrête la tâche', { area: 'task' }],
    ['タスクを止めて', { area: 'task' }],
    ['停止任务', { area: 'task' }],
    ['remove my reddit skill', { area: 'skill', act: 'delete' }],
    ['lösche den Skill', { area: 'skill', act: 'delete' }],
    ['what are your rules?', { area: 'settings', page: 'rules' }],
    ['turn off my memory', { area: 'settings', page: 'memory' }],
    ['clear your memories', { area: 'settings', page: 'memory' }],
    ['change my AI model', { area: 'settings', page: 'model' }],
    ['show my usage', { area: 'settings', page: 'plan' }],
    ['open acira settings', { area: 'settings', page: 'settings' }],
    ['Lösche meine Erinnerungen', { area: 'settings', page: 'memory' }],
    ['montre mes règles', { area: 'settings', page: 'rules' }],
    ['あなたのメモリを消して', { area: 'settings', page: 'memory' }],
  ] as const)('%s', (text, want) => {
    expect(readAgentWords(text)).toMatchObject(want)
  })
  it.each([
    'post my replies every hour',
    'check reddit hourly and summarise',
    'summarise the rules of chess',
    'email my rules to sam',
    'what are the rules on reddit.com/r/lyon',
    'stop working on the report and send it',
    'find my model train order',
    'stop following john',
  ])('%s: still an ordinary message', (text) => {
    expect(readAgentWords(text)).toBeUndefined()
  })
})

describe('what switches at once and what is shown to pick from (redteam SW-1 / SW-2)', () => {
  const pick = (text: string) => { const w = readScheduleWords(text); return w ? matchSchedules(w, LIST) : undefined }
  it('generic words with a cadence, a title as a phrase, or the schedule\'s own words: specific', () => {
    expect(pick('stop the hourly thing')).toMatchObject({ specific: true })
    expect(pick('pause my reddit replies')).toMatchObject({ specific: true })
    expect(pick('turn off the reddit schedule')).toMatchObject({ specific: true })
  })
  it('a schedule word with vague words: shown to pick from, nothing switched', () => {
    expect(pick('turn off the schedule')).toMatchObject({ specific: false })
    expect(pick('turn off my schedule')).toMatchObject({ specific: false })
  })
  it('a deletion never offered when the words name a site', () => {
    expect(pick('delete the hourly schedule on reddit')).toBeUndefined()
  })
})

describe('a stop that names a running task (SS2-1)', () => {
  const names = (text: string, title: string) => { const w = readScheduleWords(text); return !!w && wordsNameTitle(w, title) }
  it('needs a stop verb and a task word, and the other words in the title', () => {
    expect(names('stop the lyon task', 'Lyon hotels under 100 euros')).toBe(true)
    expect(names('cancel the netflix search', 'Netflix price comparison')).toBe(true)
    expect(names("stop the agent's music job", 'Music festival tickets in Berlin')).toBe(true)
    expect(names('brich die Lyon-Aufgabe ab', 'Lyon hotels under 100 euros')).toBe(true)
    expect(names('arrête la tâche lyon', 'Lyon hotels under 100 euros')).toBe(true)
  })
  it.each([
    ['stop the music', 'Music festival tickets in Berlin'],
    ['mute the music', 'Music festival tickets in Berlin'],
    ['cancel my netflix', 'Netflix price comparison'],
    ['pause the video task', 'Video editing tools for beginners'],
    ['end the netflix trial', 'Netflix price comparison'],
    ['stop the paris task', 'Lyon hotels under 100 euros'],
  ])('%s: never stops "%s"', (text, title) => {
    expect(names(text, title)).toBe(false)
  })
})
