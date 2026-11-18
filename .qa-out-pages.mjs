import { attach } from './scripts/qa/lib/app-driver.mjs'
const b = await attach('http://127.0.0.1:9341')
const pages = b.contexts().flatMap(c => c.pages())
console.log(JSON.stringify(pages.map(p => p.url().replace(/^.*Metis-wt\//, ''))))
const main = pages.find(p => p.url().includes('out/renderer/index.html'))
if (main) console.log(JSON.stringify(await main.evaluate(async () => { const s = await window.toto.getSettings(); return { onboardingDone: s.onboardingDone, meetingNotifications: s.meetingNotifications, meetingAutoRecord: s.meetingAutoRecord } })))
await b.close(); process.exit(0)
