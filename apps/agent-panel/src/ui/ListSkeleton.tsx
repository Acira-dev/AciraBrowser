// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 P14 (Bencho "Skeleton morph" / "Load cards", in the panel's own words: quiet bars in the ink, breathing in their colour, no shimmer sweep, no gradient): what a list shows while its first read is under way.
// The shape of the list it waits for (a day's heading, rows of an icon, two lines and a time), so the list does not jump when it arrives. The words "Loading" stay for a screen reader.
import { tr } from './tr'

const LINES: Array<[number, number]> = [[62, 34], [48, 28], [70, 40], [55, 30], [64, 36], [44, 26]]

export function ListSkeleton({ rows = 5, testId = 'list-skeleton' }: { rows?: number; testId?: string }) {
  return (
    <div className="ap-skel" role="status" aria-busy="true" data-testid={testId}>
      <span className="ap-sr-only">{tr('webApps.loading')}</span>
      <div className="ap-skel__head" aria-hidden="true"><span className="ap-skel__bar" style={{ width: 72 }} /></div>
      {Array.from({ length: rows }, (_, i) => {
        const [a, b] = LINES[i % LINES.length]!
        return (
          <div key={i} className="ap-skel__row" aria-hidden="true" style={{ ['--i' as string]: i }}>
            <span className="ap-skel__bar ap-skel__icon" />
            <span className="ap-skel__lines"><span className="ap-skel__bar" style={{ width: `${a}%` }} /><span className="ap-skel__bar ap-skel__bar--sub" style={{ width: `${b}%` }} /></span>
            <span className="ap-skel__bar ap-skel__time" />
          </div>
        )
      })}
    </div>
  )
}
