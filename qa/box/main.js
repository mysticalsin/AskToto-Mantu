// One native question of an app without a Dock icon, over an always-on-top window like the one of this app:
// with no window of its own, attached to that window, or attached to a small window made for it.
// electron . <parent> <answer|quit|focus>   env BOX_KIND: box, save or open
const { app, BaseWindow, BrowserWindow, dialog, screen } = require('electron')
const { appendFileSync } = require('node:fs')
const [parent, how] = process.argv.slice(-2)
const say = (o) => appendFileSync(process.env.BOX_LOG, `${JSON.stringify({ parent, how, ...o })}\n`)
app.setPath('userData', process.env.BOX_PROFILE)
app.setActivationPolicy('accessory')
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
function overlay(width, height, through) {
  const { workArea: a } = screen.getPrimaryDisplay()
  const w = new BrowserWindow({ width, height, x: a.x + Math.round((a.width - width) / 2), y: a.y, frame: false, transparent: true, hasShadow: false, resizable: false, skipTaskbar: true, fullscreenable: false, maximizable: false, minimizable: false, show: true, backgroundColor: '#00000000' })
  w.setAlwaysOnTop(true, 'screen-saver')
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  w.setContentProtection(process.env.BOX_PROTECT === '1')
  if (through) w.setIgnoreMouseEvents(true, { forward: true })
  w.loadURL('data:text/html,<body style="margin:0;background:rgba(70,0,130,.75);color:white;font:20px sans-serif">the window of the app</body>')
  return w
}
function host(width, show) {
  const { workArea: a } = screen.getPrimaryDisplay()
  const w = new BaseWindow({ width, height: 1, x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round(a.height / 5), frame: false, transparent: true, hasShadow: false, resizable: false, skipTaskbar: true, fullscreenable: false, maximizable: false, minimizable: false, show })
  w.setAlwaysOnTop(true, 'screen-saver', 1)
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  return w
}
app.on('before-quit', () => say({ event: 'before-quit' }))
app.on('will-quit', () => say({ event: 'will-quit' }))
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const front = parent === 'overlay-bar' ? overlay(640, 60, false) : overlay(1000, 700, parent === 'overlay-through')
  await pause(1500)
  let owner = null
  if (parent.startsWith('overlay')) owner = front
  if (parent === 'host-hidden') owner = host(260, false)
  if (parent === 'host-1') owner = host(1, true)
  if (parent === 'host') owner = host(1, false)
  if (process.env.BOX_FOCUS === '1') { app.focus({ steal: true }); front.focus(); await pause(500); say({ event: 'focused first', front: BrowserWindow.getFocusedWindow() === front }) }
  let ticks = 0
  const timer = setInterval(() => ticks++, 100)
  const stop = new AbortController()
  if (how === 'abort') setTimeout(() => stop.abort(), 9000)
  const t0 = Date.now(); say({ event: 'opened' })
  const box = { type: 'info', message: 'Export your data?', detail: 'This is a test.', buttons: ['Export', 'Cancel'], defaultId: 0, cancelId: 1, signal: stop.signal }
  const kind = process.env.BOX_KIND
  const show = { box: dialog.showMessageBox, save: dialog.showSaveDialog, open: dialog.showOpenDialog }[kind]
  const options = { box, save: { title: 'Export', defaultPath: 'example.json' }, open: { title: 'Import', properties: ['openFile'] } }[kind]
  const answer = owner ? await show.call(dialog, owner, options) : await show.call(dialog, options)
  const response = answer.response ?? (answer.canceled ? 'cancelled' : 'chosen')
  clearInterval(timer)
  say({ event: 'answered', response, ms: Date.now() - t0, ticks })
  const focusedAt = () => BrowserWindow.getFocusedWindow() === front
  const atOnce = focusedAt()
  if (owner && owner !== front) owner.destroy()
  await pause(400)
  say({ event: 'focus', beforeTheHostWent: atOnce, after: focusedAt() })
  await pause(300)
  app.quit()
}).catch((e) => { say({ event: 'error', text: String(e) }); app.exit(1) })
