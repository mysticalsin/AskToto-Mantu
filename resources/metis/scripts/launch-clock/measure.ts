/**
 * Replay a cold-start sample or a launch-fast run (load on loadStart.load5).
 * Exit 1 when the first window or ready is over 2 s.
 * Exit 0 on a pass, and on a skip when load5 is over 20.
 * Live launch of the owner demo app is refused by refuseMeasuredApp.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { cliFromSample, sampleFromLaunchFastRun } from './judge'

export function replayText(text: string): { code: number; line: string } {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { code: 1, line: 'fail: sample unread' }
    }
    return cliFromSample(sampleFromLaunchFastRun(parsed))
  } catch {
    return { code: 1, line: 'fail: sample unread' }
  }
}

function main(): void {
  const replay = process.argv.indexOf('--replay')
  const file = replay >= 0 ? process.argv[replay + 1] : undefined
  if (!file) {
    console.log('skip: pass --replay with a sample that has load5, windowMs, and readyMs')
    return
  }
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    console.log('fail: sample unread')
    process.exitCode = 1
    return
  }
  const result = replayText(text)
  console.log(result.line)
  process.exitCode = result.code
}

const invoked = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false
if (invoked) main()
