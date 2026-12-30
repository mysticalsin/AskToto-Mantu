// questions.mjs <port>: opens questions that the app attaches to its own window, over the bar and over an open page,
// and says whether a person can see and answer them and whether the app goes on meanwhile.
import { execFileSync } from 'node:child_process'
import { connect, overlayTarget } from '../scripts/qa/lib/cdp.mjs'
const { APP_PID: pid, WIN, OUT } = process.env
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const say = (text) => console.log(`[${new Date().toISOString().slice(11, 19)}]    ${text}`)
const run = (file, args) => {
  try {
    return execFileSync(file, args, { encoding: 'utf8', timeout: 9000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (e) {
    return `failed: ${String(e.stderr || e.message).slice(0, 160)}`
  }
}
const every = (inner, last) => `with timeout of 6 seconds
tell application "System Events" to tell (first process whose unix id is ${pid})
set r to ""
repeat with w in windows
${inner('w')}
try
repeat with s in sheets of w
${inner('s')}
end repeat
end try
end repeat
end tell
end timeout
return ${last}`
const look = () =>
  run('osascript', [
    '-e',
    every((x) => `set r to r & "[${x === 'w' ? 'window' : 'sheet'}: " & (name of every button of ${x} as text) & "]"`, 'r')
  ])
const press = (name) =>
  run('osascript', [
    '-e',
    every(
      (x) => `if (name of every button of ${x}) contains "${name}" then
click button "${name}" of ${x}
return "pressed ${name} on a ${x === 'w' ? 'window' : 'sheet'}"
end if`,
      `"no button ${name} found"`
    )
  ])
const page = await connect(await overlayTarget(process.argv[2]))
await page.until('Boolean(window.toto)')
await sleep(6000)
const text = () => page.evaluate('document.body.innerText.replace(/\\s+/g, " ").slice(0, 160)')
say(`the page says: ${await text()}`)
async function ask(name, expression, button) {
  await page.evaluate(
    `window.__answer = undefined; void (${expression}).then((a) => { window.__answer = a ?? null }, (e) => { window.__answer = String(e) }); 0`
  )
  await sleep(2500)
  say(`-- ${name}`)
  say(`on screen: ${run(WIN, [pid]).replaceAll('\n', '; ')}`)
  say(`seen by System Events: ${look()}`)
  const meanwhile = await page
    .evaluate(
      'Promise.race([window.toto.getSettings().then(() => "answers"), new Promise((r) => setTimeout(() => r("STANDS STILL"), 3000))])'
    )
    .catch((e) => e.message)
  say(`the app meanwhile: ${meanwhile}`)
  run('screencapture', ['-x', `${OUT}/${name}.png`])
  say(press(button))
  await sleep(1500)
  const answer = await page
    .evaluate('window.__answer === undefined ? "NOT ANSWERED" : window.__answer')
    .catch((e) => e.message)
  say(`the answer: ${JSON.stringify(answer)}`)
}
const FILE = "'2026-12-29 10-00 Example.md', 'Example'"
await ask('bar-delete-a-meeting', `window.toto.recallDelete(${FILE})`, 'Cancel')
await ask(
  'bar-publish',
  'window.toto.setSettings({ publishBrainPages: true }).then((s) => s.publishBrainPages)',
  'Cancel'
)
const opened = await page.evaluate(
  `(() => { const b = [...document.querySelectorAll('button')].find((e) => /settings/i.test(e.getAttribute('aria-label') || e.title || e.innerText || '')); b?.click(); return b ? (b.getAttribute('aria-label') || b.innerText) : 'no Settings button' })()`
)
await sleep(2500)
say(`pressed: ${opened}; the page says: ${await text()}`)
await ask('page-delete-a-meeting', `window.toto.recallDelete(${FILE})`, 'Cancel')
await ask('page-delete-everything', 'window.toto.recallDeleteAll()', 'Cancel')
run('open', ['-a', 'Finder'])
run('osascript', ['-e', 'tell application "Finder" to activate'])
await sleep(800)
await ask('another-app-in-front', `window.toto.recallDelete(${FILE})`, 'Cancel')
page.close()
