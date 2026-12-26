// SPDX-License-Identifier: AGPL-3.0-only
// MCP4: only the exact main user-data folder writes the real home's discovery file (no prefix match).
import { describe, expect, it } from 'vitest'
import { isMainUserData } from '../../src/compose'

const MAIN = 'C:\\Users\\p\\AppData\\Roaming\\AciraBrowser'
describe('isMainUserData', () => {
  it('windows: the exact folder, any case, trailing separator, forward slashes', () => {
    expect(isMainUserData(MAIN, MAIN, 'win32')).toBe(true)
    expect(isMainUserData('c:\\users\\p\\appdata\\roaming\\acirabrowser', MAIN, 'win32')).toBe(true)
    expect(isMainUserData(MAIN + '\\', MAIN, 'win32')).toBe(true)
    expect(isMainUserData('C:/Users/p/AppData/Roaming/AciraBrowser', MAIN, 'win32')).toBe(true)
  })
  it('windows: a sibling with the same prefix, a sub-folder, another folder, an unknown main are NOT main', () => {
    expect(isMainUserData(MAIN + '-Test', MAIN, 'win32')).toBe(false)
    expect(isMainUserData(MAIN + 'QA', MAIN, 'win32')).toBe(false)
    expect(isMainUserData(MAIN + '\\Profiles\\2', MAIN, 'win32')).toBe(false)
    expect(isMainUserData('D:\\work\\profile-2', MAIN, 'win32')).toBe(false)
    expect(isMainUserData(MAIN, undefined, 'win32')).toBe(false)
  })
  it('linux is case-sensitive', () => {
    expect(isMainUserData('/home/p/.config/Acira', '/home/p/.config/Acira', 'linux')).toBe(true)
    expect(isMainUserData('/home/p/.config/acira', '/home/p/.config/Acira', 'linux')).toBe(false)
    expect(isMainUserData('/home/p/.config/Acira2', '/home/p/.config/Acira', 'linux')).toBe(false)
  })
})
