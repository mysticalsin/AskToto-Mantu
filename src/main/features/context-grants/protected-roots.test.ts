import { describe, expect, it } from 'vitest'
import { isUnderProtectedRoot } from './protected-roots'

describe('isUnderProtectedRoot (S-20)', () => {
  const roots = ['/Users/me/Library/Application Support/asktoto', 'C:\\Users\\me\\AppData\\Roaming\\asktoto']

  it('matches the root itself and anything under it', () => {
    expect(isUnderProtectedRoot('/Users/me/Library/Application Support/asktoto', roots)).toBe(true)
    expect(isUnderProtectedRoot('/Users/me/Library/Application Support/asktoto/brain/x.md', roots)).toBe(true)
    expect(isUnderProtectedRoot('C:\\Users\\me\\AppData\\Roaming\\asktoto\\store.json', roots)).toBe(true)
  })

  it('is case-folded: a different case of the same folder is still protected', () => {
    expect(isUnderProtectedRoot('/users/ME/library/APPLICATION SUPPORT/AskToto/x.md', roots)).toBe(true)
    expect(isUnderProtectedRoot('c:\\USERS\\me\\appdata\\roaming\\ASKTOTO\\x.json', roots)).toBe(true)
  })

  it('does not match a sibling that merely shares the prefix, and ignores an empty root', () => {
    expect(isUnderProtectedRoot('/Users/me/Library/Application Support/asktoto-notes/x.md', roots)).toBe(false)
    expect(isUnderProtectedRoot('/anything', [''])).toBe(false)
  })

  it('does not match a path that only contains the root string elsewhere, and tolerates repeated or trailing separators', () => {
    expect(isUnderProtectedRoot('/tmp/Users/me/Library/Application Support/asktoto/x.md', roots)).toBe(false)
    expect(isUnderProtectedRoot('/Users/me/Library/Application Support/asktoto-dev', roots)).toBe(false)
    expect(isUnderProtectedRoot('/Users/me//Library/Application Support//asktoto///x.md', roots)).toBe(true)
    expect(isUnderProtectedRoot('/Users/me/Library/Application Support/asktoto/', roots)).toBe(true)
  })
})
