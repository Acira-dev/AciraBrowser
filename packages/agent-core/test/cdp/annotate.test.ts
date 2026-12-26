import { describe, expect, test } from 'vitest'
import { decodePng, encodePng, type RgbaImage } from '../../src/cdp/png'
import { drawText, fillRect, MASK_COLOR, paintOverlay, strokeRect, textSize } from '../../src/cdp/overlay-paint'

const blank = (width: number, height: number, rgb: [number, number, number] = [255, 255, 255]): RgbaImage => {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgb[0]
    data[i * 4 + 1] = rgb[1]
    data[i * 4 + 2] = rgb[2]
    data[i * 4 + 3] = 255
  }
  return { width, height, data }
}
const px = (img: RgbaImage, x: number, y: number): number[] => {
  const i = (y * img.width + x) * 4
  return [img.data[i] as number, img.data[i + 1] as number, img.data[i + 2] as number]
}

describe('png codec', () => {
  test('round-trips an RGBA image exactly, including varied rows (Sub filter path)', () => {
    const img = blank(37, 23)
    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const i = (y * img.width + x) * 4
        img.data[i] = (x * 7 + y * 3) & 255
        img.data[i + 1] = (x * 13) & 255
        img.data[i + 2] = (y * 29) & 255
        img.data[i + 3] = x % 5 === 0 ? 128 : 255
      }
    }
    const back = decodePng(encodePng(img))
    expect(back.width).toBe(37)
    expect(back.height).toBe(23)
    expect(Buffer.from(back.data).equals(Buffer.from(img.data))).toBe(true)
  })

  test('output is a valid PNG signature', () => {
    const png = encodePng(blank(4, 4))
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  })

  test('rejects non-PNG and unsupported variants', () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toThrow(/not a PNG/)
    const png = Buffer.from(encodePng(blank(2, 2)))
    png[8 + 8 + 9] = 3 // IHDR color type 3 (palette)
    expect(() => decodePng(png)).toThrow(/unsupported PNG/)
  })
})

describe('overlay painting (pixels only)', () => {
  test('fillRect clips to the image', () => {
    const img = blank(10, 10)
    fillRect(img, { x: -5, y: -5, width: 8, height: 8 }, [1, 2, 3])
    expect(px(img, 0, 0)).toEqual([1, 2, 3])
    expect(px(img, 2, 2)).toEqual([1, 2, 3])
    expect(px(img, 3, 3)).toEqual([255, 255, 255])
  })

  test('strokeRect draws an outline, not a fill', () => {
    const img = blank(20, 20)
    strokeRect(img, { x: 2, y: 2, width: 10, height: 10 }, [9, 9, 9], 2)
    expect(px(img, 2, 5)).toEqual([9, 9, 9])
    expect(px(img, 11, 5)).toEqual([9, 9, 9])
    expect(px(img, 6, 6)).toEqual([255, 255, 255])
  })

  test('drawText renders glyph pixels for refs ("e12")', () => {
    const img = blank(60, 20)
    drawText(img, 'e12', 1, 1, 2, [0, 0, 0])
    const size = textSize('e12', 2)
    expect(size).toEqual({ width: 3 * 12 - 2, height: 14 })
    let ink = 0
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) if (px(img, x, y)[0] === 0) ink++
    expect(ink).toBeGreaterThan(40)
  })

  test('masks are painted FIRST and opaque; labels stay readable on top of them', () => {
    const img = blank(120, 60, [200, 10, 10]) // "secret" red content everywhere
    paintOverlay(img, {
      masks: [{ x: 10, y: 20, width: 80, height: 30 }],
      labels: [{ text: 'e7', rect: { x: 12, y: 24, width: 60, height: 20 }, color: [26, 115, 232] }],
      fontScale: 2,
    })
    // every pixel of the mask area is either the mask colour or the overlay's own colours; none is the original content
    for (let y = 20; y < 50; y++) {
      for (let x = 10; x < 90; x++) {
        expect(px(img, x, y), `${x},${y}`).not.toEqual([200, 10, 10])
      }
    }
    expect(px(img, 80, 45)).toEqual([...MASK_COLOR])
    // outside the mask the page is untouched
    expect(px(img, 100, 5)).toEqual([200, 10, 10])
    // the tag for e7 was drawn inside the box (no room above y=24? there is, so above): some pixel carries the box colour
    let blue = 0
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) if (px(img, x, y).join() === '26,115,232') blue++
    expect(blue).toBeGreaterThan(50)
  })

  test('a tag that would leave the image is clamped inside it', () => {
    const img = blank(40, 30)
    paintOverlay(img, { masks: [], labels: [{ text: 'e123', rect: { x: 35, y: 0, width: 4, height: 6 }, color: [1, 1, 1] }], fontScale: 2 })
    // no throw, and the clamped tag starts at the image edge instead of at x=35
    expect(px(img, 0, 0)).toEqual([1, 1, 1])
  })
})
