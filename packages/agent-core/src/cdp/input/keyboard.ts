// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/input/keyboard.ts, AGPL-3.0-or-later; modified for Acira.
import { platform } from 'node:os'
import { CdpToolError, type WriteGate } from '../errors'
import type { ProtocolApi } from '../protocol'

// Meta (Cmd) on macOS, Control on everything else.
const PLATFORM_MODIFIER = platform() === 'darwin' ? 4 : 2

export interface KeyInfo {
  code: string
  keyCode: number | undefined
}

const KEY_MAP: Record<string, KeyInfo> = {
  Backspace: { code: 'Backspace', keyCode: 8 },
  Tab: { code: 'Tab', keyCode: 9 },
  Enter: { code: 'Enter', keyCode: 13 },
  Escape: { code: 'Escape', keyCode: 27 },
  Space: { code: 'Space', keyCode: 32 },
  ' ': { code: 'Space', keyCode: 32 },
  PageUp: { code: 'PageUp', keyCode: 33 },
  PageDown: { code: 'PageDown', keyCode: 34 },
  End: { code: 'End', keyCode: 35 },
  Home: { code: 'Home', keyCode: 36 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  Insert: { code: 'Insert', keyCode: 45 },
  Delete: { code: 'Delete', keyCode: 46 },
  Shift: { code: 'ShiftLeft', keyCode: 16 },
  Control: { code: 'ControlLeft', keyCode: 17 },
  Alt: { code: 'AltLeft', keyCode: 18 },
  Meta: { code: 'MetaLeft', keyCode: 91 },
  F1: { code: 'F1', keyCode: 112 },
  F2: { code: 'F2', keyCode: 113 },
  F3: { code: 'F3', keyCode: 114 },
  F4: { code: 'F4', keyCode: 115 },
  F5: { code: 'F5', keyCode: 116 },
  F6: { code: 'F6', keyCode: 117 },
  F7: { code: 'F7', keyCode: 118 },
  F8: { code: 'F8', keyCode: 119 },
  F9: { code: 'F9', keyCode: 120 },
  F10: { code: 'F10', keyCode: 121 },
  F11: { code: 'F11', keyCode: 122 },
  F12: { code: 'F12', keyCode: 123 },
}

const KEY_ALIASES: Record<string, string> = {
  Return: 'Enter',
  Esc: 'Escape',
  Del: 'Delete',
  Ctrl: 'Control',
  Cmd: 'Meta',
  Command: 'Meta',
  Option: 'Alt',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
}

const KEY_NORMALIZE = new Map<string, string>()
for (const key of Object.keys(KEY_MAP))
  KEY_NORMALIZE.set(key.toLowerCase(), key)
for (const [alias, canonical] of Object.entries(KEY_ALIASES)) {
  KEY_NORMALIZE.set(alias.toLowerCase(), canonical)
}

export function normalizeKey(key: string): string {
  if (KEY_MAP[key]) return key
  return KEY_NORMALIZE.get(key.toLowerCase()) ?? key
}

const VALID_NAMED_KEYS = Object.keys(KEY_MAP).filter((k) => k.length > 1)

function validateKey(key: string): void {
  if (KEY_MAP[key] || key.length === 1) return
  const aliases = Object.entries(KEY_ALIASES)
    .map(([alias, canonical]) => `${alias} → ${canonical}`)
    .join(', ')
  throw new Error(
    `Unknown key: "${key}". Valid keys: ${VALID_NAMED_KEYS.join(', ')}, ` +
      `single characters (a-z, A-Z, 0-9, symbols). Aliases: ${aliases}`,
  )
}

const KEY_TEXT: Record<string, string> = {
  Enter: '\r',
  Tab: '\t',
  Space: ' ',
  ' ': ' ',
}

function getCharText(key: string): string {
  if (KEY_TEXT[key]) return KEY_TEXT[key]
  return key.length === 1 ? key : ''
}

const MODIFIER_BIT: Record<string, number> = {
  Alt: 1,
  Control: 2,
  Meta: 4,
  Shift: 8,
}

export function getKeyInfo(key: string): KeyInfo {
  if (KEY_MAP[key]) return KEY_MAP[key]
  if (key.length === 1) {
    if (key >= 'a' && key <= 'z') {
      return {
        code: `Key${key.toUpperCase()}`,
        keyCode: key.toUpperCase().charCodeAt(0),
      }
    }
    if (key >= 'A' && key <= 'Z')
      return { code: `Key${key}`, keyCode: key.charCodeAt(0) }
    if (key >= '0' && key <= '9')
      return { code: `Digit${key}`, keyCode: key.charCodeAt(0) }
  }
  return { code: key, keyCode: undefined }
}

export function modifierBitmask(modifiers: string[]): number {
  let mask = 0
  for (const mod of modifiers) mask |= MODIFIER_BIT[mod] ?? 0
  return mask
}

/** Printable US-keyboard ASCII can be typed as real key events; anything else (including a line break) is inserted as text. */
function isKeyTypeable(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return code >= 0x20 && code <= 0x7e
}

/** True when the value carries a CR or LF. */
export function hasLineBreak(text: string): boolean {
  return /[\r\n]/.test(text)
}

/** CRLF and a lone CR become LF. */
export function normalizeLineBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

export const LINE_BREAK_REFUSAL =
  'A single-line field cannot take a line break: a newline would act as Enter and could submit the form or send a message. Type the text on one line, then use act kind "press" with key "Enter" to submit.'

export interface TypeTextOptions {
  /**
   * The target keeps line breaks as text (a textarea or an editable region). Without it a value containing CR/LF is refused
   * before anything is typed.
   */
  multiline?: boolean
}

/**
 * Types literal text character-by-character, emitting keydown/char/keyup so frameworks observe it.
 * Characters with no key on a US layout (accents, CJK, emoji) go through Input.insertText instead.
 * The write gate is consulted before every character so Stop takes effect mid-string.
 *
 * A line break is NEVER sent as an Enter key: Enter is what submits a form or sends a chat message (parity audit #1). A single-line
 * target refuses a value that contains one (invalid_args, nothing typed); a multi-line target gets it through Input.insertText
 * as text, which raises beforeinput/input but no keydown, so no page key handler can read it as "send".
 */
export async function typeText(
  session: ProtocolApi,
  text: string,
  gate?: WriteGate,
  opts: TypeTextOptions = {},
): Promise<void> {
  if (hasLineBreak(text)) {
    if (!opts.multiline) throw new CdpToolError('invalid_args', LINE_BREAK_REFUSAL)
    text = normalizeLineBreaks(text)
  }
  for (const char of text) {
    gate?.()
    if (char === '\n' || !isKeyTypeable(char)) {
      await session.Input.insertText({ text: char })
      continue
    }
    const info = getKeyInfo(char)
    await session.Input.dispatchKeyEvent({
      type: 'keyDown',
      key: char,
      code: info.code,
      windowsVirtualKeyCode: info.keyCode,
    })
    await session.Input.dispatchKeyEvent({
      type: 'char',
      text: char,
      key: char,
    })
    await session.Input.dispatchKeyEvent({
      type: 'keyUp',
      key: char,
      code: info.code,
      windowsVirtualKeyCode: info.keyCode,
    })
  }
}

/** Select-all + backspace, using the platform's primary modifier. */
export async function clearField(
  session: ProtocolApi,
  gate?: WriteGate,
): Promise<void> {
  gate?.()
  await session.Input.dispatchKeyEvent({
    type: 'keyDown',
    key: 'a',
    code: 'KeyA',
    modifiers: PLATFORM_MODIFIER,
    windowsVirtualKeyCode: 65,
    commands: ['selectAll'],
  })
  await session.Input.dispatchKeyEvent({
    type: 'keyUp',
    key: 'a',
    code: 'KeyA',
    modifiers: PLATFORM_MODIFIER,
    windowsVirtualKeyCode: 65,
  })
  await session.Input.dispatchKeyEvent({
    type: 'keyDown',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
  })
  await session.Input.dispatchKeyEvent({
    type: 'keyUp',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
  })
}

function parseKeyCombo(input: string): { key: string; modifiers: string[] } {
  const parts: string[] = []
  let current = ''
  for (const ch of input) {
    if (ch === '+' && current) {
      parts.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (current) parts.push(current)
  if (parts.length === 0) throw new Error('Empty key input')
  return { key: parts[parts.length - 1], modifiers: parts.slice(0, -1) }
}

/** Parses and validates a key/combo without sending anything; throws on unknown keys. */
export function assertValidKeyCombo(input: string): {
  key: string
  modifiers: string[]
} {
  const parsed = parseKeyCombo(input)
  const key = normalizeKey(parsed.key)
  const modifiers = parsed.modifiers.map(normalizeKey)
  validateKey(key)
  for (const mod of modifiers) validateKey(mod)
  return { key, modifiers }
}

/** Presses a key or combo like "Enter" / "Control+a" / "Meta+Shift+z". */
export async function pressCombo(
  session: ProtocolApi,
  key: string,
  gate?: WriteGate,
): Promise<void> {
  gate?.()
  const parsed = parseKeyCombo(key)
  const mainKey = normalizeKey(parsed.key)
  const modifiers = parsed.modifiers.map(normalizeKey)

  validateKey(mainKey)
  for (const mod of modifiers) validateKey(mod)

  const modBitmask = modifierBitmask(modifiers)
  for (const mod of modifiers) {
    const info = getKeyInfo(mod)
    await session.Input.dispatchKeyEvent({
      type: 'keyDown',
      key: mod,
      code: info.code,
      windowsVirtualKeyCode: info.keyCode,
    })
  }

  const mainInfo = getKeyInfo(mainKey)
  // Control/Alt/Meta suppress character generation; Shift does not.
  const suppressChar = modifiers.some(
    (m) => m === 'Control' || m === 'Alt' || m === 'Meta',
  )
  const text = suppressChar ? '' : getCharText(mainKey)
  // Agent review F11 (17 Dec 2026): the DOM key of the space bar is " ", not "Space" (Chromium's buttons and checkboxes, and pages, look for " "); "Space" pressed nothing
  const domKey = mainKey === 'Space' ? ' ' : mainKey

  await session.Input.dispatchKeyEvent({
    type: 'keyDown',
    key: domKey,
    code: mainInfo.code,
    modifiers: modBitmask,
    windowsVirtualKeyCode: mainInfo.keyCode,
    ...(text && { text }),
  })
  await session.Input.dispatchKeyEvent({
    type: 'keyUp',
    key: domKey,
    code: mainInfo.code,
    modifiers: modBitmask,
    windowsVirtualKeyCode: mainInfo.keyCode,
  })

  for (const mod of modifiers.reverse()) {
    const info = getKeyInfo(mod)
    await session.Input.dispatchKeyEvent({
      type: 'keyUp',
      key: mod,
      code: info.code,
      windowsVirtualKeyCode: info.keyCode,
    })
  }
}
