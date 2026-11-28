import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import {
  createX11CursorReader,
  cursorFromQueryPointerReply,
  displayUnixPath,
  overlayCursorPoint,
  rootWindowFromSetup,
  x11SetupRequest,
  xAuthorityCookie,
  type X11CursorSocket
} from './x11-cursor'

function cookieFile(number: string, data: Buffer): Buffer {
  const name = Buffer.from('MIT-MAGIC-COOKIE-1')
  const address = Buffer.alloc(0)
  const num = Buffer.from(number)
  const parts = [address, num, name, data]
  const chunks: Buffer[] = []
  const family = Buffer.alloc(2)
  family.writeUInt16BE(256, 0)
  chunks.push(family)
  for (const part of parts) {
    const len = Buffer.alloc(2)
    len.writeUInt16BE(part.length, 0)
    chunks.push(len, part)
  }
  return Buffer.concat(chunks)
}

function setupReply(root: number): Buffer {
  const body = Buffer.alloc(36)
  body.writeUInt16LE(0, 16)
  body[21] = 0
  body.writeUInt32LE(root, 32)
  const header = Buffer.alloc(8)
  header[0] = 1
  header.writeUInt16LE(11, 2)
  header.writeUInt16LE(9, 6)
  return Buffer.concat([header, body])
}

function pointerReply(x: number, y: number): Buffer {
  const reply = Buffer.alloc(32)
  reply[0] = 1
  reply.writeInt16LE(x, 16)
  reply.writeInt16LE(y, 18)
  return reply
}

class FakeSocket extends EventEmitter implements X11CursorSocket {
  writes: Buffer[] = []
  write(buf: Buffer): void {
    this.writes.push(Buffer.from(buf))
  }
  destroy(): void {
    this.emit('close')
  }
}

describe('X11 pointer', () => {
  it('prefers the live display pointer and keeps the native point when the display has not answered', () => {
    expect(overlayCursorPoint({ x: 1, y: 2 }, { x: 9, y: 8 })).toEqual({ x: 9, y: 8 })
    expect(overlayCursorPoint({ x: 1, y: 2 }, null)).toEqual({ x: 1, y: 2 })
  })

  it('reads a local display socket and the cookie for that display number', () => {
    expect(displayUnixPath(':1')).toEqual({ number: '1', socketPath: '/tmp/.X11-unix/X1' })
    expect(displayUnixPath('unix:0.0')?.number).toBe('0')
    expect(displayUnixPath('localhost:1')).toBeNull()
    const data = Buffer.from([1, 2, 3, 4])
    const file = Buffer.concat([cookieFile('0', Buffer.from([9])), cookieFile('1', data)])
    expect(xAuthorityCookie(file, '1')?.data).toEqual(data)
    expect(xAuthorityCookie(file, '2')).toBeNull()
  })

  it('builds a setup request and reads the root window and the pointer reply', () => {
    const name = Buffer.from('MIT-MAGIC-COOKIE-1')
    const data = Buffer.alloc(16, 7)
    const setup = x11SetupRequest(name, data, true)
    expect(setup[0]).toBe('l'.charCodeAt(0))
    expect(setup.readUInt16LE(6)).toBe(name.length)
    expect(setup.readUInt16LE(8)).toBe(data.length)
    expect(setup.length % 4).toBe(0)
    expect(rootWindowFromSetup(setupReply(42), true)?.root).toBe(42)
    expect(rootWindowFromSetup(Buffer.from([0, 0, 0, 0]), true)).toBeNull()
    expect(cursorFromQueryPointerReply(pointerReply(960, 2), true)).toEqual({ x: 960, y: 2 })
    expect(cursorFromQueryPointerReply(Buffer.alloc(8), true)).toBeNull()
  })

  it('updates the point when the display answers, and asks again on the next poke', () => {
    const sockets: FakeSocket[] = []
    let now = 0
    const reader = createX11CursorReader({
      now: () => now,
      display: () => ':1',
      authority: () => cookieFile('1', Buffer.from([1, 2, 3, 4])),
      littleEndian: true,
      connect: () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      }
    })
    expect(reader.latest()).toBeNull()
    reader.poke()
    const socket = sockets[0]
    expect(socket.writes).toHaveLength(1)
    socket.emit('data', setupReply(7).subarray(0, 8))
    expect(reader.latest()).toBeNull()
    socket.emit('data', setupReply(7).subarray(8))
    expect(socket.writes).toHaveLength(2)
    expect(socket.writes[1][0]).toBe(38)
    socket.emit('data', pointerReply(400, 700))
    expect(reader.latest()).toEqual({ x: 400, y: 700 })
    reader.poke()
    expect(socket.writes).toHaveLength(3)
    socket.emit('data', pointerReply(960, 2))
    expect(reader.latest()).toEqual({ x: 960, y: 2 })
    socket.emit('error', new Error('closed'))
    now = 1000
    reader.poke()
    expect(sockets).toHaveLength(1)
    now = 6000
    reader.poke()
    expect(sockets).toHaveLength(2)
    reader.close()
  })
})
