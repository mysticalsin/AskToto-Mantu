import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileDurableSync, type DurableWriteFs } from './durable-write'

const fsControl = vi.hoisted(() => ({
  armed: false,
  events: [] as string[],
  opened: [] as { path: string; flag: string }[],
  flags: new Map<number, string>(),
  offsets: [] as number[],
  fileFsyncError: '',
  dirFsyncError: '',
  dirOpenError: '',
  renameError: '',
  closeFileError: '',
  dirCloseError: '',
  unlinkError: '',
  writeZero: false,
  writeLimit: 0,
  actual: null as null | typeof import('node:fs')
}))

function errno(code: string): NodeJS.ErrnoException {
  const error = new Error(code) as NodeJS.ErrnoException
  error.code = code
  return error
}

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  fsControl.actual = actual
  const openSync = ((path: fs.PathLike, flag: fs.OpenMode, mode?: fs.Mode | null) => {
    if (fsControl.armed && String(flag) === 'r' && fsControl.dirOpenError) throw errno(fsControl.dirOpenError)
    const fd = actual.openSync(path, flag, mode)
    if (fsControl.armed) {
      fsControl.flags.set(fd, String(flag))
      fsControl.opened.push({ path: String(path), flag: String(flag) })
      fsControl.events.push(`open:${String(flag)}`)
    }
    return fd
  }) as typeof actual.openSync
  const fsyncSync = (fd: number) => {
    const flag = fsControl.flags.get(fd)
    if (fsControl.armed) fsControl.events.push(`fsync:${flag ?? '?'}`)
    const code = flag === 'r' ? fsControl.dirFsyncError : flag === 'w' ? fsControl.fileFsyncError : ''
    if (fsControl.armed && code) throw errno(code)
    return actual.fsyncSync(fd)
  }
  const renameSync = (from: fs.PathLike, to: fs.PathLike) => {
    if (fsControl.armed) fsControl.events.push('rename')
    if (fsControl.armed && fsControl.renameError) throw errno(fsControl.renameError)
    return actual.renameSync(from, to)
  }
  const closeSync = (fd: number) => {
    const flag = fsControl.flags.get(fd)
    const code =
      fsControl.armed && flag === 'w'
        ? fsControl.closeFileError
        : fsControl.armed && flag === 'r'
          ? fsControl.dirCloseError
          : ''
    if (code) {
      actual.closeSync(fd)
      throw errno(code)
    }
    return actual.closeSync(fd)
  }
  const unlinkSync = (path: fs.PathLike) => {
    if (fsControl.armed && fsControl.unlinkError) throw errno(fsControl.unlinkError)
    return actual.unlinkSync(path)
  }
  const writeSync = ((fd: number, buffer: Buffer, offset?: number, length?: number, position?: number | null) => {
    if (!fsControl.armed) return actual.writeSync(fd, buffer, offset, length, position)
    if (fsControl.writeZero) return 0
    if (fsControl.writeLimit > 0 && typeof offset === 'number') {
      fsControl.offsets.push(offset)
      const asked = typeof length === 'number' ? length : buffer.length - offset
      return actual.writeSync(fd, buffer, offset, Math.min(fsControl.writeLimit, asked), position)
    }
    return actual.writeSync(fd, buffer, offset, length, position)
  }) as typeof actual.writeSync
  return { ...actual, openSync, fsyncSync, renameSync, closeSync, writeSync, unlinkSync }
})

function arm(): void {
  fsControl.armed = true
  fsControl.events = []
  fsControl.opened = []
  fsControl.flags = new Map()
  fsControl.offsets = []
}

function recordingIo(events: string[]): DurableWriteFs {
  const actual = fsControl.actual
  if (!actual) throw new Error('fs mock did not capture the real module')
  return {
    openSync: (path, flags, mode) => {
      events.push(`open:${flags}`)
      return actual.openSync(path, flags, mode)
    },
    writeSync: (fd, buffer, offset, length) => actual.writeSync(fd, buffer, offset, length),
    fsyncSync: (fd) => {
      events.push('fsync')
      actual.fsyncSync(fd)
    },
    closeSync: (fd) => actual.closeSync(fd),
    renameSync: (from, to) => {
      events.push('rename')
      actual.renameSync(from, to)
    },
    unlinkSync: (path) => actual.unlinkSync(path)
  }
}

describe('writeFileDurableSync', () => {
  let dir = ''
  const originalPlatform = process.platform

  beforeEach(() => {
    fsControl.armed = false
    fsControl.fileFsyncError = ''
    fsControl.dirFsyncError = ''
    fsControl.dirOpenError = ''
    fsControl.renameError = ''
    fsControl.closeFileError = ''
    fsControl.dirCloseError = ''
    fsControl.unlinkError = ''
    fsControl.writeZero = false
    fsControl.writeLimit = 0
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  function tempDir(): string {
    dir = mkdtempSync(join(tmpdir(), 'durable-write-'))
    return dir
  }

  function asPlatform(platform: string): void {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  }

  it('fsyncs the temp file descriptor before rename', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous', { mode: 0o600 })
    arm()

    writeFileDurableSync(dest, 'replaced', 0o600)

    const renameAt = fsControl.events.indexOf('rename')
    const fileFsync = fsControl.events.indexOf('fsync:w')
    expect(fileFsync).toBeGreaterThanOrEqual(0)
    expect(fileFsync).toBeLessThan(renameAt)
    expect(fs.readFileSync(dest, 'utf8')).toBe('replaced')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
    if (process.platform !== 'win32') expect(fs.statSync(dest).mode & 0o777).toBe(0o600)
    expect(fsControl.opened.some((entry) => entry.path === `${dest}.tmp` && entry.flag === 'w')).toBe(true)
    expect(fsControl.opened.some((entry) => entry.path === dest)).toBe(false)
    if (process.platform !== 'win32') {
      expect(fsControl.events.indexOf('fsync:r')).toBeGreaterThan(renameAt)
    }
  })

  it('uses caller-supplied calls and fsyncs before rename', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous')
    const events: string[] = []
    writeFileDurableSync(dest, Buffer.from('replaced'), 0o600, recordingIo(events))
    expect(events.indexOf('open:w')).toBeLessThan(events.indexOf('fsync'))
    expect(events.indexOf('fsync')).toBeLessThan(events.indexOf('rename'))
    if (process.platform !== 'win32') expect(events.indexOf('rename')).toBeLessThan(events.indexOf('open:r'))
    expect(fs.readFileSync(dest, 'utf8')).toBe('replaced')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('a throw before rename leaves the previous file intact and removes the temp file', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous')
    arm()
    fsControl.fileFsyncError = 'EIO'

    expect(() => writeFileDurableSync(dest, 'next', 0o600)).toThrow(/EIO/)
    expect(fsControl.events).not.toContain('rename')
    expect(fs.readFileSync(dest, 'utf8')).toBe('previous')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('a rename failure leaves the previous file intact and removes the temp file', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous')
    arm()
    fsControl.renameError = 'EPERM'

    expect(() => writeFileDurableSync(dest, 'next', 0o600)).toThrow(/EPERM/)
    expect(fs.readFileSync(dest, 'utf8')).toBe('previous')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('a write that makes no progress leaves the previous file intact and removes the temp file', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous')
    arm()
    fsControl.writeZero = true

    expect(() => writeFileDurableSync(dest, 'next', 0o600)).toThrow(/no progress/)
    expect(fs.readFileSync(dest, 'utf8')).toBe('previous')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('a close failure before rename leaves the previous file intact and removes the temp file', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous')
    arm()
    fsControl.closeFileError = 'EBUSY'

    expect(() => writeFileDurableSync(dest, 'next', 0o600)).toThrow(/EBUSY/)
    expect(fs.readFileSync(dest, 'utf8')).toBe('previous')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it.each(['EINVAL', 'EPERM'])('ignores %s on the directory fsync and keeps the replaced file', (code) => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous')
    asPlatform('linux')
    arm()
    fsControl.dirFsyncError = code

    writeFileDurableSync(dest, 'replaced', 0o600)
    expect(fs.readFileSync(dest, 'utf8')).toBe('replaced')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('ignores EPERM when the directory cannot be opened for fsync', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    asPlatform('linux')
    arm()
    fsControl.dirOpenError = 'EPERM'

    writeFileDurableSync(dest, 'replaced', 0o600)
    expect(fs.readFileSync(dest, 'utf8')).toBe('replaced')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('keeps the replaced file when directory fsync fails with EIO', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous')
    asPlatform('linux')
    arm()
    fsControl.dirFsyncError = 'EIO'

    expect(() => writeFileDurableSync(dest, 'replaced', 0o600)).toThrow(/EIO/)
    expect(fs.readFileSync(dest, 'utf8')).toBe('replaced')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('keeps the replaced file when closing the directory descriptor throws', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous')
    asPlatform('linux')
    arm()
    fsControl.dirCloseError = 'EBUSY'

    writeFileDurableSync(dest, 'replaced', 0o600)
    expect(fs.readFileSync(dest, 'utf8')).toBe('replaced')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('reports the original failure when removing the temp file also fails', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous')
    arm()
    fsControl.fileFsyncError = 'EIO'
    fsControl.unlinkError = 'EBUSY'

    expect(() => writeFileDurableSync(dest, 'next', 0o600)).toThrow(/EIO/)
    expect(fs.readFileSync(dest, 'utf8')).toBe('previous')
  })

  it('writes a string payload as utf8 before rename', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    const events: string[] = []
    writeFileDurableSync(dest, 'caf\u00e9', 0o600, recordingIo(events))
    expect(events.indexOf('fsync')).toBeLessThan(events.indexOf('rename'))
    expect(fs.readFileSync(dest, 'utf8')).toBe('caf\u00e9')
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('does not fsync the directory on Windows', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    arm()

    writeFileDurableSync(dest, 'replaced', 0o600)
    expect(fsControl.events.filter((event) => event.startsWith('open:'))).toEqual(['open:w'])
    expect(fs.readFileSync(dest, 'utf8')).toBe('replaced')
  })

  it('fsyncs an empty payload before rename and replaces the previous file', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    fs.writeFileSync(dest, 'previous')
    const events: string[] = []
    writeFileDurableSync(dest, Buffer.alloc(0), 0o600, recordingIo(events))
    expect(events.indexOf('fsync')).toBeLessThan(events.indexOf('rename'))
    expect(fs.readFileSync(dest)).toEqual(Buffer.alloc(0))
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('retries a short write until every byte is durable', () => {
    const root = tempDir()
    const dest = join(root, 'settings.json')
    const payload = Buffer.from('abcdef')
    arm()
    fsControl.writeLimit = 1

    writeFileDurableSync(dest, payload, 0o600)
    expect(fsControl.offsets).toEqual([0, 1, 2, 3, 4, 5])
    expect(fs.readFileSync(dest)).toEqual(payload)
  })

  it('throws when the parent directory is missing and leaves no temp file beside it', () => {
    const root = tempDir()
    const dest = join(root, 'missing', 'settings.json')
    arm()
    expect(() => writeFileDurableSync(dest, 'next', 0o600)).toThrow()
    expect(fs.existsSync(join(root, 'missing'))).toBe(false)
  })
})
