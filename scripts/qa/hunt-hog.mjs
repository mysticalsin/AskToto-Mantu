// Throwaway. One ordinary busy program: its first thread computes from `from` until `until` (ms since 1970).
const [from, until] = process.argv.slice(2).map(Number)
setTimeout(() => {
  while (Date.now() < until) {}
  process.exit(0)
}, Math.max(0, from - Date.now()))
