import { readFileSync } from 'node:fs'
import { endianness, homedir } from 'node:os'
import { connect } from 'node:net'
import { join } from 'node:path'

/** A screen point. The overlay watch uses this instead of a frozen Electron cursor on Linux. */
export interface CursorPoint {
  x: number
  y: number
}

/** Prefer a live display pointer. Electron's cursor on Linux stays at the first point it read. */
export function overlayCursorPoint(native: CursorPoint, live: CursorPoint | null): CursorPoint {
  return live ?? native
}

export function pad4(n: number): number {
  return (n + 3) & ~3
}

/** `:1` and `unix:1` are local sockets. A TCP display is left to Electron. */
export function displayUnixPath(display: string | undefined): { number: string; socketPath: string } | null {
  const match = /^(?:unix)?:(\d+)/.exec(display ?? '')
  if (!match) return null
  return { number: match[1], socketPath: `/tmp/.X11-unix/X${match[1]}` }
}

/**
 * The MIT-MAGIC-COOKIE-1 entry for this display number. An empty number matches any display.
 * The cookie is returned to the caller and never logged.
 */
export function xAuthorityCookie(
  file: Buffer,
  displayNumber: string
): { name: Buffer; data: Buffer } | null {
  let offset = 0
  let wildcard: { name: Buffer; data: Buffer } | null = null
  while (offset + 4 <= file.length) {
    offset += 2
    if (offset + 2 > file.length) return null
    const addressLength = file.readUInt16BE(offset)
    offset += 2 + addressLength
    if (offset + 2 > file.length) return null
    const numberLength = file.readUInt16BE(offset)
    offset += 2
    if (offset + numberLength > file.length) return null
    const number = file.slice(offset, offset + numberLength).toString()
    offset += numberLength
    if (offset + 2 > file.length) return null
    const nameLength = file.readUInt16BE(offset)
    offset += 2
    if (offset + nameLength > file.length) return null
    const name = file.slice(offset, offset + nameLength)
    offset += nameLength
    if (offset + 2 > file.length) return null
    const dataLength = file.readUInt16BE(offset)
    offset += 2
    if (offset + dataLength > file.length) return null
    const data = file.slice(offset, offset + dataLength)
    offset += dataLength
    if (name.toString() !== 'MIT-MAGIC-COOKIE-1') continue
    if (number === displayNumber) return { name, data }
    if (number === '') wildcard = { name, data }
  }
  return wildcard
}

/** The X11 connection setup request. `littleEndian` selects the byte the server must use. */
export function x11SetupRequest(name: Buffer, data: Buffer, littleEndian: boolean): Buffer {
  const namePad = Buffer.alloc(pad4(name.length))
  name.copy(namePad)
  const dataPad = Buffer.alloc(pad4(data.length))
  data.copy(dataPad)
  const setup = Buffer.alloc(12 + namePad.length + dataPad.length)
  setup.write(littleEndian ? 'l' : 'B', 0)
  setup.writeUInt16LE(11, 2)
  setup.writeUInt16LE(0, 4)
  if (!littleEndian) {
    setup.writeUInt16BE(11, 2)
    setup.writeUInt16BE(0, 4)
  }
  if (littleEndian) {
    setup.writeUInt16LE(name.length, 6)
    setup.writeUInt16LE(data.length, 8)
  } else {
    setup.writeUInt16BE(name.length, 6)
    setup.writeUInt16BE(data.length, 8)
  }
  namePad.copy(setup, 12)
  dataPad.copy(setup, 12 + namePad.length)
  return setup
}

function u16(buf: Buffer, offset: number, littleEndian: boolean): number {
  return littleEndian ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset)
}

function u32(buf: Buffer, offset: number, littleEndian: boolean): number {
  return littleEndian ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset)
}

function i16(buf: Buffer, offset: number, littleEndian: boolean): number {
  return littleEndian ? buf.readInt16LE(offset) : buf.readInt16BE(offset)
}

/** The first screen's root window from a successful setup reply, or null when the reply is short or refused. */
export function rootWindowFromSetup(buf: Buffer, littleEndian: boolean): { root: number; consumed: number } | null {
  if (buf.length < 8 || buf[0] !== 1) return null
  const extra = u16(buf, 6, littleEndian)
  const consumed = 8 + extra * 4
  if (buf.length < consumed) return null
  const body = buf.subarray(8, consumed)
  if (body.length < 32) return null
  const vendorLength = u16(body, 16, littleEndian)
  const formats = body[21]
  const screenAt = 32 + pad4(vendorLength) + formats * 8
  if (screenAt + 4 > body.length) return null
  return { root: u32(body, screenAt, littleEndian), consumed }
}

/** QueryPointer reply: root-x and root-y are signed 16-bit at bytes 16 and 18. */
export function cursorFromQueryPointerReply(buf: Buffer, littleEndian: boolean): CursorPoint | null {
  if (buf.length < 32 || buf[0] !== 1) return null
  return { x: i16(buf, 16, littleEndian), y: i16(buf, 18, littleEndian) }
}

export function queryPointerRequest(root: number, littleEndian: boolean): Buffer {
  const request = Buffer.alloc(8)
  request.writeUInt8(38, 0)
  if (littleEndian) {
    request.writeUInt16LE(2, 2)
    request.writeUInt32LE(root, 4)
  } else {
    request.writeUInt16BE(2, 2)
    request.writeUInt32BE(root, 4)
  }
  return request
}

const REFUSE_MS = 5_000

/** The slice of a socket the pointer reader uses. A test can stand in for a display. */
export interface X11CursorSocket {
  write(buf: Buffer): void
  destroy(): void
  on(event: 'data', listener: (chunk: Buffer) => void): void
  on(event: 'error', listener: (err: Error) => void): void
  on(event: 'close', listener: () => void): void
}

export interface X11CursorDeps {
  now: () => number
  display: () => string | undefined
  authority: () => Buffer | null
  littleEndian: boolean
  connect: (socketPath: string) => X11CursorSocket
}

/**
 * One X11 connection that answers QueryPointer. A failed open waits before trying again.
 * `latest` is the last reply; `poke` asks for a new one without blocking the caller.
 */
export function createX11CursorReader(deps: X11CursorDeps): {
  latest: () => CursorPoint | null
  poke: () => void
  close: () => void
} {
  let socket: X11CursorSocket | null = null
  let buffer = Buffer.alloc(0)
  let phase: 'setup' | 'ready' = 'setup'
  let root = 0
  let pending = false
  let want = false
  let point: CursorPoint | null = null
  let refuseUntil = 0

  const fail = (): void => {
    refuseUntil = deps.now() + REFUSE_MS
    close()
  }

  const close = (): void => {
    const current = socket
    socket = null
    buffer = Buffer.alloc(0)
    phase = 'setup'
    pending = false
    want = false
    try {
      current?.destroy()
    } catch {
      /* already closed */
    }
  }

  const flush = (): void => {
    if (!want || phase !== 'ready' || pending || !socket) return
    try {
      socket.write(queryPointerRequest(root, deps.littleEndian))
      pending = true
      want = false
    } catch {
      fail()
    }
  }

  const consume = (): void => {
    while (buffer.length > 0) {
      if (phase === 'setup') {
        if (buffer.length < 8) return
        if (buffer[0] !== 1) {
          fail()
          return
        }
        const extra = u16(buffer, 6, deps.littleEndian)
        const consumed = 8 + extra * 4
        if (buffer.length < consumed) return
        const parsed = rootWindowFromSetup(buffer, deps.littleEndian)
        if (!parsed) {
          fail()
          return
        }
        root = parsed.root
        buffer = buffer.subarray(parsed.consumed)
        phase = 'ready'
        flush()
        continue
      }
      if (buffer.length < 32) return
      const next = cursorFromQueryPointerReply(buffer, deps.littleEndian)
      buffer = buffer.subarray(32)
      pending = false
      if (!next) {
        fail()
        return
      }
      point = next
      flush()
    }
  }

  const ensure = (): void => {
    if (socket || deps.now() < refuseUntil) return
    const spec = displayUnixPath(deps.display())
    if (!spec) {
      refuseUntil = deps.now() + REFUSE_MS
      return
    }
    const authority = deps.authority()
    const cookie = authority ? xAuthorityCookie(authority, spec.number) : null
    if (!cookie) {
      refuseUntil = deps.now() + REFUSE_MS
      return
    }
    try {
      socket = deps.connect(spec.socketPath)
    } catch {
      fail()
      return
    }
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      consume()
    })
    socket.on('error', () => fail())
    socket.on('close', () => {
      if (socket) fail()
    })
    try {
      socket.write(x11SetupRequest(cookie.name, cookie.data, deps.littleEndian))
    } catch {
      fail()
    }
  }

  return {
    latest: () => point,
    poke: () => {
      want = true
      ensure()
      flush()
    },
    close
  }
}

let shared: ReturnType<typeof createX11CursorReader> | null = null

function sharedReader(): ReturnType<typeof createX11CursorReader> | null {
  if (process.platform !== 'linux') return null
  if (shared) return shared
  shared = createX11CursorReader({
    now: () => Date.now(),
    display: () => process.env.DISPLAY,
    authority: () => {
      try {
        return readFileSync(process.env.XAUTHORITY || join(homedir(), '.Xauthority'))
      } catch {
        return null
      }
    },
    littleEndian: endianness() === 'LE',
    connect: (socketPath) => connect(socketPath)
  })
  return shared
}

/** The last X11 pointer, or null when this is not Linux or the display has not answered yet. */
export function linuxCursorLatest(): CursorPoint | null {
  return sharedReader()?.latest() ?? null
}

/** Ask the display for a fresh pointer. Safe to call on every watch tick; it does not wait. */
export function linuxCursorPoke(): void {
  sharedReader()?.poke()
}
