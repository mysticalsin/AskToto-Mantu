import { EventEmitter } from 'node:events'

/** Stands in for a program started with `spawn`. `end` gives what it prints before it ends well, or null when it is
 *  killed. Anything else a program can do is said with `child.emit`. */
export function fakeProgram() {
  const stdout = Object.assign(new EventEmitter(), { setEncoding: () => stdout })
  const child = Object.assign(new EventEmitter(), { stdout: stdout as EventEmitter | undefined })
  return {
    child,
    end: (output: string | null): void => {
      if (output !== null) stdout.emit('data', output)
      const code = output === null ? null : 0
      child.emit('exit', code)
      child.emit('close', code)
    }
  }
}
