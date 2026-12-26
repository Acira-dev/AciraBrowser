// SPDX-License-Identifier: AGPL-3.0-only
// Draws annotation boxes + ref labels and opaque masks straight into screenshot pixels. Pure functions over an RGBA
// buffer: nothing here touches the page, so a screenshot with labels leaves the DOM exactly as it was (BrowserOS' version
// injected an overlay element into the page for the duration of the capture; Acira never does).

import type { RgbaImage } from './png'

export interface PaintRect {
  x: number
  y: number
  width: number
  height: number
}

export interface PaintLabel {
  /** e.g. "e12" */
  text: string
  rect: PaintRect
  color: readonly [number, number, number]
}

// 5x7 glyphs for the characters a ref can contain ("e" + digits). Rows top to bottom, 1 = ink.
const GLYPHS: Record<string, readonly string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  e: ['00000', '00000', '01110', '10001', '11111', '10000', '01110'],
}

export const MASK_COLOR: readonly [number, number, number] = [32, 33, 36]

function setPixel(image: RgbaImage, x: number, y: number, color: readonly [number, number, number]): void {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return
  const i = (y * image.width + x) * 4
  image.data[i] = color[0]
  image.data[i + 1] = color[1]
  image.data[i + 2] = color[2]
  image.data[i + 3] = 255
}

export function fillRect(image: RgbaImage, rect: PaintRect, color: readonly [number, number, number]): void {
  const x0 = Math.max(0, Math.floor(rect.x))
  const y0 = Math.max(0, Math.floor(rect.y))
  const x1 = Math.min(image.width, Math.ceil(rect.x + rect.width))
  const y1 = Math.min(image.height, Math.ceil(rect.y + rect.height))
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) setPixel(image, x, y, color)
  }
}

export function strokeRect(image: RgbaImage, rect: PaintRect, color: readonly [number, number, number], thickness = 2): void {
  const { x, y, width, height } = rect
  fillRect(image, { x, y, width, height: thickness }, color)
  fillRect(image, { x, y: y + height - thickness, width, height: thickness }, color)
  fillRect(image, { x, y, width: thickness, height }, color)
  fillRect(image, { x: x + width - thickness, y, width: thickness, height }, color)
}

/** Size in pixels of `text` drawn at integer `scale`. */
export function textSize(text: string, scale: number): { width: number; height: number } {
  return { width: text.length * 6 * scale - scale, height: 7 * scale }
}

export function drawText(
  image: RgbaImage,
  text: string,
  x: number,
  y: number,
  scale: number,
  color: readonly [number, number, number],
): void {
  let cursor = x
  for (const ch of text) {
    const glyph = GLYPHS[ch]
    if (glyph) {
      for (let row = 0; row < 7; row++) {
        const bits = glyph[row] as string
        for (let col = 0; col < 5; col++) {
          if (bits[col] === '1') fillRect(image, { x: cursor + col * scale, y: y + row * scale, width: scale, height: scale }, color)
        }
      }
    }
    cursor += 6 * scale
  }
}

export interface OverlayInput {
  /** Rectangles to black out FIRST (password / card / one-time-code fields, unscannable frames), in image pixels. */
  masks: PaintRect[]
  /** Boxes with labels, in image pixels, drawn after the masks so labels stay readable on top of them. */
  labels: PaintLabel[]
  /** Pixel scale of the label font (2 is readable on 1x screens; 3 on 2x). */
  fontScale: number
}

/** Paints masks, then each label's box outline and a filled tag with its ref text. Mutates `image`. */
export function paintOverlay(image: RgbaImage, input: OverlayInput): void {
  for (const mask of input.masks) fillRect(image, mask, MASK_COLOR)
  const scale = Math.max(1, Math.floor(input.fontScale))
  for (const label of input.labels) {
    const { rect, color, text } = label
    strokeRect(image, rect, color, Math.max(1, Math.min(2, scale)))
    const size = textSize(text, scale)
    const padX = scale + 1
    const padY = scale
    const tagWidth = size.width + padX * 2
    const tagHeight = size.height + padY * 2
    // Tag above the box's top-left corner when there is room, otherwise inside it.
    const tagY = rect.y - tagHeight >= 0 ? rect.y - tagHeight : rect.y
    const tagX = Math.min(Math.max(0, rect.x), Math.max(0, image.width - tagWidth))
    fillRect(image, { x: tagX, y: tagY, width: tagWidth, height: tagHeight }, color)
    drawText(image, text, tagX + padX, tagY + padY, scale, [255, 255, 255])
  }
}
