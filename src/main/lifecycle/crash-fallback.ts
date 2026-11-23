export function decideCrashRestart(input: { crashesInWindow: number }): 'restart' | 'fallback' {
  return input.crashesInWindow <= 1 ? 'restart' : 'fallback'
}

export function buildCrashPayload(input: {
  version: string
  os: string
  errorName: string
  stack: string
  intakeOk: boolean
}): { version: string; os: string; errorName: string; stack: string; delivered: boolean } {
  return {
    version: input.version,
    os: input.os,
    errorName: input.errorName,
    stack: input.stack,
    delivered: input.intakeOk === true,
  }
}
