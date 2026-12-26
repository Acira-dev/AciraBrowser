// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS apps/claw-app/screens/replay/use-playback.ts @ a7e536e (Copyright 2025 BrowserOS, AGPL-3.0-or-later).
// Modified for Acira: milliseconds instead of seconds.
import { useCallback, useEffect, useRef, useState } from 'react'
import { PLAYBACK_SPEEDS } from './plan'
import { readSpeed, writeSpeed } from './speedPref'

export interface Playback {
  /** Milliseconds elapsed on the player's display clock. */
  time: number
  isPlaying: boolean
  speed: number
  setSpeed: (next: number) => void
  /** Starts playback, restarting from zero once the end was reached. */
  play: () => void
  pause: () => void
  togglePlay: () => void
  /** Jumps the playhead, keeping the play state: only the pause button stops playback. Returns the applied value. */
  seek: (ms: number) => number
}

interface Anchor { wallMs: number; time: number }

/**
 * The player's single clock. Time advances from animation-frame timestamps, so pauses, speed changes and seeks re-anchor exactly instead of
 * accumulating drift. A replay opens paused: nothing moves until the person asks. The speed it opens at is the one this browser profile last chose (speedPref.ts), 1x the first time;
 * every frame advances the clock by (wall time x speed), so the playhead, the step list and the picture all follow the chosen speed together.
 */
export function usePlayback(totalMs: number, profileId?: string): Playback {
  const [time, setTime] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeedState] = useState<number>(() => readSpeed(profileId))
  const timeRef = useRef(0)
  const anchorRef = useRef<Anchor | null>(null)

  const apply = useCallback((next: number) => { timeRef.current = next; setTime(next) }, [])

  useEffect(() => {
    if (!isPlaying || totalMs <= 0) return
    let active = true
    let frame = 0
    const tick = (wallMs: number) => {
      if (!active) return
      const anchor = anchorRef.current
      if (anchor === null) {
        anchorRef.current = { wallMs, time: timeRef.current }
      } else {
        const next = anchor.time + (wallMs - anchor.wallMs) * speed
        if (next >= totalMs) { anchorRef.current = null; apply(totalMs); setIsPlaying(false); return }
        apply(next)
      }
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => { active = false; window.cancelAnimationFrame(frame); anchorRef.current = null }
  }, [apply, isPlaying, speed, totalMs])

  useEffect(() => { if (timeRef.current > totalMs) { anchorRef.current = null; apply(totalMs) } }, [apply, totalMs])

  const setSpeed = useCallback((next: number) => { if ((PLAYBACK_SPEEDS as readonly number[]).includes(next)) { setSpeedState(next); writeSpeed(profileId, next) } }, [profileId])
  const play = useCallback(() => { anchorRef.current = null; if (totalMs > 0 && timeRef.current >= totalMs) apply(0); setIsPlaying(true) }, [apply, totalMs])
  const pause = useCallback(() => { anchorRef.current = null; setIsPlaying(false) }, [])
  const togglePlay = useCallback(() => { if (isPlaying) pause(); else play() }, [isPlaying, pause, play])
  const seek = useCallback((ms: number) => { const clamped = Math.max(0, Math.min(totalMs, ms)); anchorRef.current = null; apply(clamped); return clamped }, [apply, totalMs])

  return { time, isPlaying, speed, setSpeed, play, pause, togglePlay, seek }
}
