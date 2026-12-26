// SPDX-License-Identifier: AGPL-3.0-only
// QR code drawn as SVG elements from the module matrix (qrcode-generator, MIT). No innerHTML, no network, no image file.
import qrcode from 'qrcode-generator'
import { useMemo } from 'react'

export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    const count = qr.getModuleCount()
    let d = ''
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) if (qr.isDark(row, col)) d += `M${col} ${row}h1v1h-1z`
    }
    return { size: count, path: d }
  }, [text])
  const quiet = 4
  return (
    <svg className="ap-phone__qr" role="img" aria-label={label} viewBox={`${-quiet} ${-quiet} ${size + quiet * 2} ${size + quiet * 2}`} shapeRendering="crispEdges">
      <rect x={-quiet} y={-quiet} width={size + quiet * 2} height={size + quiet * 2} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}
