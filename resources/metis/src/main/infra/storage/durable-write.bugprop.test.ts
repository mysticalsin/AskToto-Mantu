import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileDurableSync, type DurableWriteFs } from './durable-write'

const SEED = 20261129

type Op = { name: string; flags?: string; mode?: number; from?: string; to?: string; fd?: number }

function fake(options: { fileSync?: string; dirSync?: string; writeChunk?: number; openFails?: boolean }): {
  io: DurableWriteFs
  ops: Op[]
} {
  const ops: Op[] = []
  let next = 0
  let fileFd = -1
  let dirFd = -1
  const io: DurableWriteFs = {
    openSync: (path, flags, mode) => {
      if (options.openFails && flags === 'w') {
        ops.push({ name: 'open', flags, mode, from: path })
        throw new Error('open-failed')
      }
      const fd = ++next
      ops.push({ name: 'open', flags, mode, from: path, fd })
      if (flags === 'w') fileFd = fd
      if (flags === 'r') dirFd = fd
      return fd
    },
    writeSync: (fd, buffer, offset, length) => {
      const room = buffer.length - offset
      const chunk = options.writeChunk ?? length
      const written = Math.max(0, Math.min(chunk, length, room))
      ops.push({ name: 'write', mode: written, fd })
      return written
    },
    fsyncSync: (fd) => {
      ops.push({ name: 'fsync', mode: fd, fd })
      const code = fd === fileFd ? options.fileSync : fd === dirFd ? options.dirSync : undefined
      if (code) throw Object.assign(new Error(code), { code })
    },
    closeSync: (fd) => {
      ops.push({ name: 'close', mode: fd })
    },
    renameSync: (from, to) => {
      ops.push({ name: 'rename', from, to })
    },
    unlinkSync: (path) => {
      ops.push({ name: 'unlink', from: path })
    }
  }
  return { io, ops }
}

function names(ops: Op[]): string[] {
  return ops.map((op) => op.name)
}

function withPlatform(platform: string, run: () => void): void {
  const previous = process.platform
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    run()
  } finally {
    Object.defineProperty(process, 'platform', { value: previous, configurable: true })
  }
}

function expectFileSyncedAfterWrites(ops: Op[], byteLength: number): void {
  const renameAt = ops.findIndex((op) => op.name === 'rename')
  const writeFd = ops.find((op) => op.name === 'open' && op.flags === 'w')?.fd
  const fileSyncAt = ops.findIndex((op) => op.name === 'fsync' && op.fd === writeFd)
  expect(typeof writeFd).toBe('number')
  expect(fileSyncAt).toBeGreaterThan(-1)
  expect(renameAt).toBeGreaterThan(fileSyncAt)
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index]
    if (op?.name !== 'write') continue
    expect(op.fd).toBe(writeFd)
    expect(index).toBeLessThan(fileSyncAt)
  }
  if (process.platform === 'win32') {
    expect(ops.some((op) => op.name === 'open' && op.flags === 'r')).toBe(false)
  } else {
    const dirFd = ops.find((op) => op.name === 'open' && op.flags === 'r')?.fd
    const dirSyncAt = ops.findIndex((op) => op.name === 'fsync' && op.fd === dirFd)
    expect(typeof dirFd).toBe('number')
    expect(dirSyncAt).toBeGreaterThan(renameAt)
  }
  expect(names(ops).slice(0, renameAt)).not.toContain('unlink')
  const written = ops.filter((op) => op.name === 'write').reduce((sum, op) => sum + (op.mode ?? 0), 0)
  expect(written).toBe(byteLength)
}

describe('a settings write is fsynced before it is renamed (ebb05e51)', () => {
  it('bytes hit disk before rename, including a one-byte write and an empty file', () => {
    const empty = fake({})
    writeFileDurableSync('dir/notes.bin', Buffer.alloc(0), 0o600, empty.io)
    expectFileSyncedAfterWrites(empty.ops, 0)
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 0, maxLength: 24 }),
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 0, max: 0o777 }),
        (bytes, chunk, mode) => {
          const data = Buffer.from(bytes)
          const { io, ops } = fake({ writeChunk: chunk })
          writeFileDurableSync('dir/notes.bin', data, mode, io)
          expectFileSyncedAfterWrites(ops, data.length)
          expect(ops.find((op) => op.name === 'open' && op.flags === 'w')).toMatchObject({
            mode,
            from: 'dir/notes.bin.tmp'
          })
          expect(ops.find((op) => op.name === 'rename')).toEqual({
            name: 'rename',
            from: 'dir/notes.bin.tmp',
            to: 'dir/notes.bin'
          })
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a crash before rename leaves the destination untouched and removes the temp', () => {
    const crashed = fake({ fileSync: 'EIO' })
    expect(() => writeFileDurableSync('dir/notes.bin', Buffer.from('synthetic'), 0o600, crashed.io)).toThrow('EIO')
    expect(names(crashed.ops)).not.toContain('rename')
    expect(crashed.ops.some((op) => op.name === 'unlink' && op.from === 'dir/notes.bin.tmp')).toBe(true)
    const stuck = fake({ writeChunk: 0 })
    expect(() => writeFileDurableSync('dir/notes.bin', Buffer.from('ab'), 0o600, stuck.io)).toThrow(/no progress/)
    expect(names(stuck.ops)).not.toContain('rename')
    const closed = fake({ openFails: true })
    expect(() => writeFileDurableSync('dir/notes.bin', 'synthetic', 0o600, closed.io)).toThrow('open-failed')
    expect(names(closed.ops)).not.toContain('rename')
  })

  it('a directory fsync that the platform refuses is ignored; other directory errors surface', () => {
    if (process.platform === 'win32') {
      const failed = fake({ dirSync: 'EIO' })
      const write = (): void => {
        writeFileDurableSync('dir/notes.bin', Buffer.from('synthetic'), 0o600, failed.io)
      }
      expect(write).not.toThrow()
      expect(names(failed.ops)).toContain('rename')
      expect(failed.ops.some((op) => op.name === 'open' && op.flags === 'r')).toBe(false)
      return
    }
    for (const code of ['EINVAL', 'EPERM']) {
      const { io, ops } = fake({ dirSync: code })
      expect(() => writeFileDurableSync('dir/notes.bin', Buffer.from('synthetic'), 0o600, io)).not.toThrow()
      expect(names(ops)).toContain('rename')
    }
    const failed = fake({ dirSync: 'EIO' })
    expect(() => writeFileDurableSync('dir/notes.bin', Buffer.from('synthetic'), 0o600, failed.io)).toThrow('EIO')
    expect(names(failed.ops)).toContain('rename')
    expect(names(failed.ops)).not.toContain('unlink')
  })

  it('windows never opens the directory and other platforms fsync it after rename', () => {
    withPlatform('win32', () => {
      const failed = fake({ dirSync: 'EIO' })
      const write = (): void => {
        writeFileDurableSync('dir/notes.bin', Buffer.from('synthetic'), 0o600, failed.io)
      }
      expect(write).not.toThrow()
      expectFileSyncedAfterWrites(failed.ops, Buffer.from('synthetic').length)
    })
    withPlatform('linux', () => {
      const ok = fake({})
      writeFileDurableSync('dir/notes.bin', Buffer.from('synthetic'), 0o600, ok.io)
      expectFileSyncedAfterWrites(ok.ops, Buffer.from('synthetic').length)
      for (const code of ['EINVAL', 'EPERM']) {
        const ignored = fake({ dirSync: code })
        const write = (): void => {
          writeFileDurableSync('dir/notes.bin', Buffer.from('synthetic'), 0o600, ignored.io)
        }
        expect(write).not.toThrow()
        expect(names(ignored.ops)).toContain('rename')
      }
      const failed = fake({ dirSync: 'EIO' })
      const write = (): void => {
        writeFileDurableSync('dir/notes.bin', Buffer.from('synthetic'), 0o600, failed.io)
      }
      expect(write).toThrow('EIO')
      expect(names(failed.ops)).toContain('rename')
      expect(names(failed.ops)).not.toContain('unlink')
    })
  })

  it('a real temp file round-trips the bytes and a string', () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-write-'))
    try {
      const path = join(dir, 'notes.bin')
      writeFileDurableSync(path, Buffer.from('synthetic-bytes'), 0o600)
      expect(readFileSync(path).toString()).toBe('synthetic-bytes')
      writeFileDurableSync(path, 'synthetic-text', 0o600)
      expect(readFileSync(path, 'utf8')).toBe('synthetic-text')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
