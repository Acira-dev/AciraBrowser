// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity, PHASE 3 C4 (A11): does the person's message ask for something to happen AGAIN AND AGAIN ("every weekday at 8, sum up the news", "each morning", "daily", "every 2 hours")?
// Other AI chats answer such a message with ONE card, the schedule (ChatGPT's "Monitoring task", Claude's "Schedule"); under Ask first Acira showed a plan card ("Here's how I'd do it ... Run")
// before it. For such a message the plan card is no longer shown up front: the AI proposes the schedule and its card is the approval. Nothing is loosened by it: if the AI starts a step on a
// page instead, the same plan card comes before that first step (runtime/dispatcher.ts), and a step whose card was not run is not sent.
// Only words of REPETITION count, never a one-off time ("tomorrow at 8" stays a task to do now). Pure, synchronous, never throws.
const UNITS_EN = 'day|days|morning|mornings|evening|evenings|night|nights|week|weeks|weekday|weekdays|weekend|weekends|month|months|hour|hours|minute|minutes|monday|tuesday|wednesday|thursday|friday|saturday|sunday'
/** a whole word (or phrase) in any script: JavaScript's \b does not see accented letters as letters ("lunedì") */
const W = (src: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${src})(?![\\p{L}\\p{N}])`, 'iu')
const REPEAT: readonly RegExp[] = [
  // English
  W(`(every|each)\\s+(other\\s+|single\\s+)?(\\d+\\s+)?(${UNITS_EN})`),
  W('daily|weekly|hourly|monthly|nightly|weekdays at|on weekdays|on weekends'),
  W('once\\s+an?\\s+(day|week|hour|month)'),
  // German
  W('(jeden|jede|jedes|alle)\\s+(\\d+\\s+)?(tag|tage|morgen|abend|nacht|woche|wochen|stunde|stunden|minuten|monat|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|werktag)'),
  W('täglich|wöchentlich|stündlich|monatlich|werktags'),
  // French
  W('(chaque|tous les|toutes les)\\s+(\\d+\\s+)?(jour|jours|matin|matins|soir|soirs|nuit|semaine|semaines|heure|heures|minutes|mois|lundi|lundis|mardi|mardis|mercredi|mercredis|jeudi|jeudis|vendredi|vendredis|samedi|samedis|dimanche|dimanches)'),
  W('quotidiennement|hebdomadairement'),
  // Spanish / Portuguese
  W('(cada|todos los|todas las|todo|toda|todos os|todas as)\\s+(\\d+\\s+)?(día|días|dia|dias|mañana|mañanas|manhã|manhãs|noche|noches|noite|noites|semana|semanas|hora|horas|minutos|mes|meses|mês|lunes|martes|miércoles|jueves|viernes|sábado|sábados|domingo|domingos|segunda|terça|quarta|quinta|sexta)'),
  W('diariamente|semanalmente|mensualmente|mensalmente'),
  // Italian
  W('(ogni|tutti i|tutte le)\\s+(\\d+\\s+)?(giorno|giorni|mattina|mattine|sera|sere|notte|settimana|settimane|ora|ore|minuti|mese|mesi|lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica)'),
  W('quotidianamente|settimanalmente'),
]

/** True when the message asks for a repeating task (a schedule), in the languages the intent reader knows. */
export function asksForRepeat(message: string): boolean {
  try {
    const text = String(message ?? '').slice(0, 4000)
    return REPEAT.some((re) => re.test(text))
  } catch {
    return false
  }
}
