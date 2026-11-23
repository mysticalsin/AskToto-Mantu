import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export const ROOT = resolve(__dirname, '../../..')

export function read(rel: string): string {
  return readFileSync(`${ROOT}/${rel}`, 'utf8')
}

export function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start)
  if (i < 0) throw new Error(`start not found: ${start}`)
  const j = src.indexOf(end, i + start.length)
  if (j < 0) throw new Error(`end not found: ${end}`)
  return src.slice(i, j)
}

/** The send is legal only when meetingSendAgreed( runs before it. That call does not exist today. */
export function agreedBeforeSend(body: string, send: string): boolean {
  const at = body.indexOf(send)
  if (at < 0) return false
  return body.slice(0, at).includes('meetingSendAgreed(')
}
