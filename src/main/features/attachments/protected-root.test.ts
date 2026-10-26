import { describe, expect, it } from 'vitest'
import { createProtectedRootCheck } from './protected-root'

describe('createProtectedRootCheck (S-20)', () => {
  const mac = '/Users/me/Library/Application Support/Métis'
  const win = 'C:\\Users\\me\\AppData\\Roaming\\Métis'
  const nfd = (s: string): string => s.normalize('NFD')

  it('refuses the root, children, and case variants on darwin', () => {
    const check = createProtectedRootCheck(mac, 'darwin')
    expect(check(mac)).toBe(true)
    expect(check(`${mac}/brain/x.md`)).toBe(true)
    expect(check('/users/ME/library/APPLICATION SUPPORT/MÉTIS/x.md')).toBe(true)
  })

  it('refuses NFD variants on darwin', () => {
    const check = createProtectedRootCheck(mac, 'darwin')
    expect(check(nfd(`${mac}/x.md`))).toBe(true)
    expect(createProtectedRootCheck(nfd(mac), 'darwin')(`${mac}/x.md`)).toBe(true)
  })

  it('refuses case, NFD and slash variants on win32', () => {
    const check = createProtectedRootCheck(win, 'win32')
    expect(check(`${win}\\store.json`)).toBe(true)
    expect(check('c:\\USERS\\me\\appdata\\roaming\\MÉTIS\\x.json')).toBe(true)
    expect(check(nfd('C:/Users/me/AppData/Roaming/Métis/x.json'))).toBe(true)
  })

  it('does not refuse a Linux case variant', () => {
    const check = createProtectedRootCheck('/home/me/.config/Metis', 'linux')
    expect(check('/home/me/.config/Metis/x.txt')).toBe(true)
    expect(check('/home/me/.config/metis/x.txt')).toBe(false)
  })

  it('does not refuse siblings or paths that only contain the root string', () => {
    for (const [root, platform, sibling, elsewhere] of [
      [mac, 'darwin', `${mac}-dev/x.txt`, `/tmp${mac}/x.txt`],
      [win, 'win32', `${win}-dev\\x.txt`, `D:\\backup${win.slice(2)}\\x.txt`]
    ] as const) {
      const check = createProtectedRootCheck(root, platform)
      expect(check(sibling)).toBe(false)
      expect(check(elsewhere)).toBe(false)
    }
  })
})
