// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from BrowserOS apps/claw-app/screens/replay/PlaybackTransport.tsx and TaskPlayer.tsx @ a7e536e (Copyright 2025 BrowserOS, AGPL-3.0-or-later): the player's shape
// (one transport row under the picture: play, scrubber with the step markers, time, speed, full screen).
// Modified for Acira (round 101, J4, spec 105 §2.18): ONE row on a fixed grid, the markers carry the run's own moments (Ask accent, Block danger, Done green, you took over in ink), and every
// control is a 28px target. R101 W-REC (founder W4): the speed is ONE drop-down (0.25x to 4x, opening at 1x, SpeedMenu.tsx) instead of three buttons side by side.
import { Maximize2, Pause, Play, RotateCcw } from '@/ui/icons'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { clusterLabel, clusterMarks, type ReplayMark } from './marks'
import { MARK_ICON } from './markIcons'
import { describeMarker, formatTime, type ReplayMarker } from './plan'
import { SpeedMenu } from './SpeedMenu'
import type { Playback } from './use-playback'

import { tr } from '../../ui/tr'
interface Props {
  playback: Playback
  /** Display clock length in ms. */
  totalDisplayMs: number
  /** Real (wall clock of the run) time at the playhead and the run's real length, for the labels. */
  realNowMs: number
  realTotalMs: number
  markers: ReadonlyArray<{ marker: ReplayMarker; displayMs: number }>
  /** R101 REPM: the marked moments (vault, a question to you, the safety check, a rule): a position on the rail with its words on hover and focus; pressing it only moves the playhead */
  marks?: ReadonlyArray<{ mark: ReplayMark; displayMs: number }>
  onSeek: (displayMs: number) => void
  /** REPLAY1: pressing a marker (not dragging the scrubber) goes here when given: the player also follows the agent's tab again */
  onJump?: (displayMs: number) => void
  onFullscreen?: () => void
  disabled?: boolean
}

/** What a marker is on the rail: Ask (the plan or an approval asked), Block, Done, or you took over. The tone comes from describeMarker; the rest stay quiet. */
const markKind = (marker: ReplayMarker, tone: string): 'ask' | 'block' | 'done' | 'takeover' | 'quiet' =>
  marker.kind === 'takeover' ? 'takeover' : tone === 'coral' ? 'block' : tone === 'green' ? 'done' : marker.kind === 'approval' || tone === 'amber' || tone === 'blue' ? 'ask' : 'quiet'

/** Play / pause, scrubber with the markers, time, speed and full screen, in one row. */
export function PlaybackTransport({ playback, totalDisplayMs, realNowMs, realTotalMs, markers, marks = [], onSeek, onJump, onFullscreen, disabled = false }: Props) {
  const jump = onJump ?? onSeek
  const { time, isPlaying, speed, setSpeed, togglePlay } = playback
  const [held, setHeld] = useState(false)
  const finished = totalDisplayMs > 0 && time >= totalDisplayMs
  const label = finished ? tr("pn.replay.PlaybackTransport.restartPlayback") : isPlaying ? 'Pause' : 'Play'
  // R101 REPM: each mark is its icon just above the rail at its time; marks closer than an icon merge into one with a count (the width is measured; 400 where nothing can be)
  const marksRef = useRef<HTMLDivElement>(null)
  const [railW, setRailW] = useState(400)
  useEffect(() => {
    const node = marksRef.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setRailW(node.clientWidth || 400))
    ro.observe(node)
    setRailW(node.clientWidth || 400)
    return () => ro.disconnect()
  }, [])
  const clusters = useMemo(() => clusterMarks(marks.map(({ mark, displayMs }) => ({ mark, x: totalDisplayMs === 0 ? 0 : (displayMs / totalDisplayMs) * railW, displayMs })), 22), [marks, totalDisplayMs, railW])
  const max = Math.max(totalDisplayMs, 1)
  const pos = Math.min(1, Math.max(0, Math.min(time, max) / max))
  return (
    <div className="rp-transport" data-marked={marks.length > 0 || undefined} data-scrub={held || undefined} data-playing={isPlaying || undefined}>
      <button type="button" className="rp-play" onClick={togglePlay} disabled={disabled} aria-label={label} title={`${label} (Space)`}>
        {finished ? <RotateCcw size={16} /> : isPlaying ? <Pause size={16} /> : <Play size={16} />}
      </button>
      <div className="rp-scrub" style={{ '--rp-pos': pos } as CSSProperties}>
        <span className="rp-rail" aria-hidden="true"><span className="rp-fill" /></span>
        <span className="rp-knob" aria-hidden="true" />
        <input
          type="range" className="rp-range" aria-label={tr("pn.replay.PlaybackTransport.playbackPosition")} min={0} max={max} step={1} value={Math.min(time, max)}
          aria-valuetext={`${formatTime(realNowMs)} of ${formatTime(realTotalMs)}`} disabled={disabled} onChange={(e) => onSeek(Number(e.currentTarget.value))}
          onPointerDown={() => setHeld(true)} onPointerUp={() => setHeld(false)} onPointerCancel={() => setHeld(false)} onBlur={() => setHeld(false)}
        />
        <div className="rp-marks" ref={marksRef}>
          {markers.map(({ marker, displayMs }) => {
            if (marker.kind === 'step') return null
            const { tone, label: text } = describeMarker(marker)
            const pct = totalDisplayMs === 0 ? 0 : (displayMs / totalDisplayMs) * 100
            return (
              <button type="button" key={marker.id} className="rp-mark" data-tone={tone} data-kind={marker.kind} data-mark={markKind(marker, tone)} style={{ left: `${pct}%` }} title={text} aria-label={tr("pn.replay.PlaybackTransport.jumpTo", { text: text })} onClick={() => jump(displayMs)} />
            )
          })}
          {clusters.map((cl) => {
            const Icon = MARK_ICON[cl.first.kind]
            // REPLAY1: it says what it is on hover and focus (a group says what the marks are and how many, never a bare number on the icon)
            const label = clusterLabel(cl.marks)
            const at = marks.find((m) => m.mark.key === cl.first.key)?.displayMs ?? 0
            return (
              <button type="button" key={cl.first.key} className="rp-markicon" data-tone={cl.first.tone} data-mark-kind={cl.first.kind} data-grouped={cl.marks.length > 1 ? '' : undefined} style={{ left: `${cl.x}px` }} title={label} aria-label={tr("pn.replay.PlaybackTransport.jumpTo", { text: label })} onClick={() => jump(at)}>
                <Icon size={14} aria-hidden="true" />
              </button>
            )
          })}
        </div>
      </div>
      {/* one text "0:41 / 1:29" for assistive tech and the eye alike */}
      <span className="rp-clock"><span className="rp-time">{formatTime(realNowMs)}</span><span className="rp-clock__sep"> / </span><span className="rp-time rp-time-r">{formatTime(realTotalMs)}</span></span>
      <SpeedMenu speed={speed} onChange={setSpeed} disabled={disabled} />
      <button type="button" className="rp-full" onClick={onFullscreen} disabled={disabled} aria-label={tr("pn.replay.PlaybackTransport.fullSize")} title={tr("pn.replay.PlaybackTransport.fullSizeF")}><Maximize2 size={16} /></button>
    </div>
  )
}
