// stand-in for vitest: waits for async tests, knows vi.fn with its calls and the hooks; vi.mock does nothing (use aliases)
const { isDeepStrictEqual: deep } = require('node:util')
class Asym { constructor(f) { this.asym = f } }
const has = (y) => y instanceof Asym || (y && typeof y === 'object' && Object.values(y).some(has))
const eq = (x, y) => { if (y instanceof Asym) return y.asym(x); if (!has(y)) return deep(x, y); if (!x || typeof x !== 'object' || Array.isArray(x) !== Array.isArray(y)) return false; const kx = Object.keys(x), ky = Object.keys(y); return kx.length === ky.length && ky.every((k) => k in x && eq(x[k], y[k])) }
const sub = (x, y) => (y && typeof y === 'object' && !(y instanceof Asym) ? !!x && typeof x === 'object' && Object.keys(y).every((k) => sub(x[k], y[k])) : eq(x, y))
const clean = (v) => (v instanceof Asym ? v : Array.isArray(v) ? v.map(clean) : v && Object.getPrototypeOf(v) === Object.prototype ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, clean(x)])) : v)
const E = (a, not) => {
  const t = (ok, m) => { if (ok === !!not) throw new Error((not ? 'not ' : '') + m + ' | got ' + String(JSON.stringify(a?.mock ? a.mock.calls : a))?.slice(0, 300)) }
  const o = {
    toBe: (b) => t(Object.is(a, b), 'toBe ' + b), toEqual: (b) => t(eq(clean(a), clean(b)), 'toEqual ' + JSON.stringify(b)?.slice(0, 200)),
    toMatchObject: (b) => t(sub(a, b), 'toMatchObject ' + JSON.stringify(b)), toContain: (b) => t(a.includes(b), 'toContain ' + b), toHaveProperty: (b) => t(!!a && b in a, 'toHaveProperty ' + b),
    toMatch: (b) => t(b instanceof RegExp ? b.test(a) : a.includes(b), 'toMatch ' + b), toStrictEqual: (b) => t(eq(a, b), 'toStrictEqual'), toBeInstanceOf: (b) => t(a instanceof b, 'instance'), toBeTypeOf: (b) => t(typeof a === b, 'typeof ' + b), toContainEqual: (b) => t([...a].some((x) => eq(clean(x), clean(b))), 'toContainEqual'), toBeCloseTo: (b, d = 2) => t(Math.abs(a - b) < 10 ** -d / 2, 'closeTo ' + b),
    toThrow: (b) => { let e; try { a() } catch (x) { e = x } t(!!e && (b === undefined || (typeof b === 'string' ? String(e.message).includes(b) : b instanceof RegExp ? b.test(e.message) : true)), 'throws ' + b) },
    toHaveBeenLastCalledWith: (...b) => t(eq(clean(a.mock.calls.at(-1)), clean(b)), 'last called with'), toHaveBeenNthCalledWith: (n, ...b) => t(eq(clean(a.mock.calls[n - 1]), clean(b)), 'nth called with'),
    toBeNull: () => t(a === null, 'null'), toBeUndefined: () => t(a === undefined, 'undefined'), toBeDefined: () => t(a !== undefined, 'defined'), toHaveLength: (b) => t(a.length === b, 'length ' + b),
    toBeLessThanOrEqual: (b) => t(a <= b, '<= ' + b), toBeGreaterThanOrEqual: (b) => t(a >= b, '>= ' + b), toBeLessThan: (b) => t(a < b, '< ' + b), toBeGreaterThan: (b) => t(a > b, '> ' + b), toBeTruthy: () => t(!!a, 'truthy'), toBeFalsy: () => t(!a, 'falsy'),
    toHaveBeenCalled: () => t(a.mock.calls.length > 0, 'called'), toHaveBeenCalledTimes: (n) => t(a.mock.calls.length === n, 'called times ' + n),
    toHaveBeenCalledWith: (...b) => t(a.mock.calls.some((c) => eq(clean(c), clean(b))), 'called with ' + JSON.stringify(b)), toHaveBeenCalledOnce: () => t(a.mock.calls.length === 1, 'called once'),
    toHaveBeenCalledExactlyOnceWith: (...b) => t(a.mock.calls.length === 1 && b.every((x, i) => x === a.mock.calls[0][i] || eq(a.mock.calls[0][i], x)), 'once with')
  }
  if (!not) { o.not = E(a, true); o.rejects = new Proxy({}, { get: (_, k) => async (...b) => { let e, ok = false; try { await (typeof a === 'function' ? a() : a); ok = true } catch (x) { e = x } if (ok) throw new Error('did not reject'); return k === 'toThrow' ? E(() => { throw e }).toThrow(...b) : E(e)[k](...b) } }); o.resolves = new Proxy({}, { get: (_, k) => async (...b) => E(await a)[k](...b) }) }
  return o
}
const fn = (impl) => { const f = function (...a) { f.mock.calls.push(a); const i = f.once.length ? f.once.shift() : f.impl; return i?.apply(this, a) }; f.once = []; f.impl = impl; f.mock = { calls: [] }; f.mockImplementationOnce = (i) => { f.once.push(i); return f }; f.mockReturnValueOnce = (v) => f.mockImplementationOnce(() => v); f.mockResolvedValueOnce = (v) => f.mockImplementationOnce(async () => v); f.mockRejectedValueOnce = (v) => f.mockImplementationOnce(async () => { throw v }); f.mockRejectedValue = (v) => { f.impl = async () => { throw v }; return f }; f.mockReset = () => { f.impl = undefined; f.once = []; return f.mockClear() }; f.mockClear = () => { f.mock.calls = []; return f }; f.mockImplementation = (i) => { f.impl = i; return f }; f.mockReturnValue = (v) => { f.impl = () => v; return f }; f.mockResolvedValue = (v) => { f.impl = async () => v; return f }; return f }
const tests = [], hooks = { beforeEach: [], afterEach: [] }, path = []
const it = (n, f) => tests.push([[...path, n].join(' > '), f, [...path]]); it.each = (rows) => (n, f) => rows.forEach((r) => it(n + ' ' + JSON.stringify(r)?.slice(0, 60), () => f(...(Array.isArray(r) ? r : [r])))); it.skipIf = () => it; it.runIf = () => it
const describe = (n, f) => { path.push(n); f(); path.pop() }; describe.each = (rows) => (n, f) => rows.forEach((r) => describe(n, () => f(...(Array.isArray(r) ? r : [r]))))
const expect = (a) => E(a); expect.any = (c) => new Asym((x) => x != null && (x instanceof c || typeof x === c.name.toLowerCase())); expect.objectContaining = (o) => new Asym((x) => !!x && Object.keys(o).every((k) => k in x && eq(clean(x[k]), clean(o[k])))); expect.arrayContaining = (o) => new Asym((x) => Array.isArray(x) && o.every((y) => x.some((z) => eq(clean(z), clean(y))))); expect.stringContaining = (o) => new Asym((x) => typeof x === 'string' && x.includes(o)); expect.stringMatching = (o) => new Asym((x) => new RegExp(o).test(x)); expect.anything = () => new Asym((x) => x != null)
// A small clock of my own for vi.useFakeTimers: timers run in the order they are due, with the waiting promises done in between.
const real = { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate, now: Date.now, perf: performance.now.bind(performance) }
const clock = { on: false, at: 0, start: 0, nr: 0, due: new Map() }
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => real.setImmediate(r)) }
const plan = (every) => (f, ms = 0, ...a) => { const id = ++clock.nr; const t = Math.max(1, +ms || 0); clock.due.set(id, { t: clock.at + (every ? t : Math.max(0, +ms || 0)), f, a, every: every ? t : 0, id }); const h = { id, unref: () => h, ref: () => h, hasRef: () => true, refresh: () => { const x = clock.due.get(id); if (x) x.t = clock.at + t; return h }, [Symbol.toPrimitive]: () => id }; return h }
const drop = (h) => { if (h != null) clock.due.delete(typeof h === 'object' ? h.id : h) }
const next = (until) => [...clock.due.values()].filter((x) => x.t <= until).sort((a, b) => a.t - b.t || a.id - b.id)[0]
const fire = (x) => { clock.at = Math.max(clock.at, x.t); if (x.every) x.t += x.every; else clock.due.delete(x.id); x.f(...x.a) }
const timers = {
  useFakeTimers: (o) => { clock.at = o?.now != null ? +new Date(o.now) : real.now(); clock.start = clock.at; clock.due.clear(); clock.on = true; globalThis.setTimeout = plan(false); globalThis.setInterval = plan(true); globalThis.setImmediate = (f, ...a) => plan(false)(f, 0, ...a); globalThis.clearTimeout = globalThis.clearInterval = globalThis.clearImmediate = drop; Date.now = () => clock.at; performance.now = () => clock.at - clock.start; return timers },
  useRealTimers: () => { clock.on = false; for (const k of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate']) globalThis[k] = real[k]; Date.now = real.now; performance.now = real.perf; return timers },
  isFakeTimers: () => clock.on, setSystemTime: (t) => { clock.at = +new Date(t) }, getTimerCount: () => clock.due.size, clearAllTimers: () => clock.due.clear(),
  advanceTimersByTime: (ms) => { const end = clock.at + ms; for (let x; (x = next(end)); ) fire(x); clock.at = end; return timers },
  advanceTimersByTimeAsync: async (ms) => { const end = clock.at + ms; await settle(); for (let x; (x = next(end)); ) { fire(x); await settle() } clock.at = end; await settle(); return timers },
  runAllTimers: () => { for (let x, n = 0; (x = next(Infinity)) && n < 1e4; n++) fire(x); return timers },
  runAllTimersAsync: async () => { await settle(); for (let x, n = 0; (x = next(Infinity)) && n < 1e4; n++) { fire(x); await settle() } return timers },
  runOnlyPendingTimers: () => { for (const x of [...clock.due.values()].sort((a, b) => a.t - b.t)) if (clock.due.has(x.id)) fire(x); return timers },
  runOnlyPendingTimersAsync: async () => { timers.runOnlyPendingTimers(); await settle(); return timers }
}
// Like vitest: with `toFake` only what it names is played, the rest stays real.
const playAll = timers.useFakeTimers
timers.useFakeTimers = (o) => { playAll(o); if (o?.toFake) { for (const k of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate']) if (!o.toFake.includes(k)) globalThis[k] = real[k]; if (!o.toFake.includes('Date')) Date.now = real.now; if (!o.toFake.includes('performance')) performance.now = real.perf } return timers }
module.exports = { it, test: it, describe, expect, beforeEach: (f) => hooks.beforeEach.push([[...path], f]), afterEach: (f) => hooks.afterEach.push([[...path], f]), beforeAll: (f) => tests.push(['', f, [...path]]), afterAll: () => {}, vi: { ...timers, fn, waitFor: async (f, o) => { const end = Date.now() + (o?.timeout ?? 1000); for (;;) { try { return await f() } catch (e) { if (Date.now() > end) throw e; await new Promise((r) => setTimeout(r, 10)) } } }, mock() {}, hoisted: (f) => f(), spyOn: (o, k) => { const old = o[k]; const f = fn(old?.bind(o)); f.mockRestore = () => { o[k] = old }; o[k] = f; return f }, mocked: (x) => x } }
// A group's hooks run for its own tests only.
const mine = (list, at) => list.filter(([group]) => group.every((name, i) => at[i] === name)).map(([, h]) => h)
setImmediate(async () => { let p = 0, bad = 0; for (const [n, f, at] of tests) { if (n) for (const h of mine(hooks.beforeEach, at)) await h(); try { await Promise.race([f(), new Promise((_, no) => real.setTimeout(() => no(new Error('over 5 s')), 5000).unref())]); if (n) p++ } catch (e) { bad++; console.log('FAIL', n, '\n    ', String(e.message).slice(0, 420)) } if (n) for (const h of mine(hooks.afterEach, at)) await h() } console.log(process.env.N, 'passed', p, 'failed', bad); process.exit(0) })
