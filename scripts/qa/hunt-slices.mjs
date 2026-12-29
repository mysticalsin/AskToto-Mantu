// Throwaway. Two busy programs on one processor: how long is one of them held while the other computes?
const until = Date.now() + 3000
const gaps = []
let last = performance.now()
while (Date.now() < until) {
  const now = performance.now()
  if (now - last > 3) gaps.push(now - last)
  last = now
}
gaps.sort((a, b) => a - b)
const at = (p) => Math.round(gaps[Math.floor((gaps.length - 1) * p)] ?? 0)
console.log(JSON.stringify({ held: gaps.length, p10: at(0.1), middle: at(0.5), p90: at(0.9) }))
