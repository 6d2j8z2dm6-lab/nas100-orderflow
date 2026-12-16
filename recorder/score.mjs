// Keeps score: runs the page's own setup rules (taken straight from index.html) on a finished session,
// so the record here is exactly what the page would have signalled, whether or not anyone had it open.
import { session, LOT } from './lib.mjs';

// index.html is one script that expects a browser. Give it stand-ins that do nothing and keep only its calculations.
export function loadEngine(html) {
  const a = html.lastIndexOf('<script>'), b = html.lastIndexOf('</script>');
  if (a < 0 || b < a) throw new Error('no script found in index.html');
  const any = new Proxy(function () {}, {
    get: (_, k) => k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? function* () {} : k === 'length' ? 0 : any,
    set: () => true, has: () => true, apply: () => any, construct: () => any });
  const none = () => 0, win = {}, env = {
    window: win, document: any, navigator: any, location: any, Notification: any, matchMedia: none, getComputedStyle: () => any,
    localStorage: { getItem: () => null, setItem: none, removeItem: none }, indexedDB: null,
    fetch: () => new Promise(() => {}), WebSocket: class { close() {} send() {} }, ResizeObserver: class { observe() {} },
    setInterval: none, setTimeout: none, clearInterval: none, clearTimeout: none, requestAnimationFrame: none, cancelAnimationFrame: none,
    addEventListener: none, performance: { now: none }, devicePixelRatio: 1, innerWidth: 1200, innerHeight: 800 };
  new Function(...Object.keys(env), html.slice(a + 8, b))(...Object.values(env));
  if (!win.__of || !win.__of.runEngine) throw new Error('the page no longer exposes its setup rules');
  return win.__of;
}

const bar = k => ({ t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v, d: 0, fv: 0, n: k.n || 0, lt: 0, fp: null, est: true, ver: 0 });
// five: {day: 5-minute summary}, c5 and c15: candles from the exchange. Returns the day's direction and its finished trades.
// Each trade: [setup, side, bar time, entry, stop, target, trailing, points before costs, how it ended, order flow on the entry bar in %]
export function score(of, { day, five, c5, c15, now }) {
  const B = c5.map(bar), at = new Map(B.map(b => [b.t, b]));
  for (const d in five) {
    const s = session(Date.parse(d + 'T17:00Z')); if (!s) continue;
    five[d].forEach((r, i) => {
      const b = r && at.get(s.o + i * 3e5); if (!b) return; b.fp = new Map();
      for (let j = 1; j < r.length; j += 2) if (r[j] || r[j + 1]) { b.fp.set((r[0] + (j - 1) / 2) * 5, [r[j] / LOT, r[j + 1] / LOT]); b.d += (r[j + 1] - r[j]) / LOT; b.fv += (r[j + 1] + r[j]) / LOT; }
      b.ver++;
    });
  }
  of.setDays(c15.map(bar), now);
  const E = of.runEngine(B, now), o = session(Date.parse(day + 'T17:00Z')).o, S = E.S.find(s => s.o === o), r2 = x => Math.round(x * 100) / 100;
  if (!S) throw new Error('no candles for ' + day);
  return { dir: S.tr, T: E.T.filter(t => t.s.o === o && t.pts != null).map(t =>
    [t.k, t.dir, t.t, t.e, r2(t.sl), t.tp == null ? null : r2(t.tp), t.trail ? 1 : 0, r2(t.pts + of.costAt(t.e)), t.how, t.fl == null ? null : Math.round(t.fl * 100)]) };
}
