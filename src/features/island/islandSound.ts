/** The end of a timer (15.1): two soft notes, once. Made here and let go again: no file, no player that stays. Not while this computer or the person keeps quiet: with reduced motion it still sounds, with
 * the system muted it does not, and a page that may not play yet simply stays silent. */
const NOTES = [[0, 659.25], [.16, 987.77]] as const, LOUD = .11;
export function softChime(): void {
  try {
    const audio = new AudioContext({ latencyHint: 'interactive' }), out = audio.createGain(); out.gain.value = LOUD; out.connect(audio.destination);
    for (const [at, pitch] of NOTES) for (const [times, loud] of [[1, 1], [2, .18]] as const) {
      const tone = audio.createOscillator(), shape = audio.createGain(), from = audio.currentTime + .03 + at;
      tone.type = 'sine'; tone.frequency.value = pitch * times;
      shape.gain.setValueAtTime(0, from); shape.gain.linearRampToValueAtTime(loud, from + .012); shape.gain.exponentialRampToValueAtTime(.0008, from + 1.1);
      tone.connect(shape).connect(out); tone.start(from); tone.stop(from + 1.15);
    }
    window.setTimeout(() => { void audio.close().catch(() => {}); }, 1700);
  } catch { /* no sound here: the card says it */ }
}
