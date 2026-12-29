type Listener = (value: unknown) => void

/** Stands in for a program started with `spawn`. `end` gives what it prints before it ends well, or null when it is killed. */
export function fakeProgram(): { child: unknown; end: (output: string | null) => void } {
  const heard: Record<string, Listener | undefined> = {}
  const child = {
    setEncoding: () => child,
    on: (event: string, listener: Listener) => {
      heard[event] = listener
      return child
    }
  }
  return {
    child: Object.assign(child, { stdout: child }),
    end: (output) => {
      if (output !== null) heard.data?.(output)
      heard.close?.(output === null ? null : 0)
    }
  }
}
