// Shared pieces of the recorder. Nothing here touches the network or the disk, so it can be tested in a browser too.
export const COIN = 'xyz:XYZ100', MIN = 6e4, HOUR = 36e5, DAY = 864e5, LOT = 1e4; // sizes are stored in units of 0.0001 contracts

// ---------- New York calendar: NYSE holidays and early closes (same rules as the page) ----------
export function nyOff(t) { // hours New York is behind UTC
  const y = new Date(t).getUTCFullYear(), mar8 = new Date(Date.UTC(y, 2, 8)).getUTCDay(), nov1 = new Date(Date.UTC(y, 10, 1)).getUTCDay();
  const start = Date.UTC(y, 2, 8 + (7 - mar8) % 7, 7), end = Date.UTC(y, 10, 1 + (7 - nov1) % 7, 6);
  return t >= start && t < end ? 4 : 5;
}
const years = {};
function calendar(y) {
  if (years[y]) return years[y];
  const closed = new Set(), early = new Set(), D = (m, d) => Date.UTC(y, m - 1, d), wd = t => new Date(t).getUTCDay();
  const nth = (m, w, n) => { const f = D(m, 1); return f + ((w - wd(f) + 7) % 7 + 7 * (n - 1)) * DAY; };
  const observed = t => wd(t) === 6 ? t - DAY : wd(t) === 0 ? t + DAY : t;
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, h = (19 * a + b - (b >> 2) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * (c >> 2) - h - c % 4) % 7, q = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114; // Easter
  const jan1 = D(1, 1); if (wd(jan1) !== 6) closed.add(wd(jan1) === 0 ? jan1 + DAY : jan1);
  closed.add(nth(1, 1, 3)); closed.add(nth(2, 1, 3)); closed.add(D(Math.floor(q / 31), q % 31 + 1) - 2 * DAY); // MLK, Presidents, Good Friday
  let memorial = D(5, 31); while (wd(memorial) !== 1) memorial -= DAY; closed.add(memorial);
  closed.add(observed(D(6, 19))); closed.add(observed(D(7, 4))); closed.add(nth(9, 1, 1));
  const thanks = nth(11, 4, 4); closed.add(thanks); closed.add(observed(D(12, 25))); early.add(thanks + DAY);
  for (const x of [D(7, 3), D(12, 24)]) if (wd(x) % 6 && !closed.has(x)) early.add(x);
  return years[y] = { closed, early };
}
// The New York session on the day that contains t: {day, o: open, c: close, len: minutes}, or null when the market is closed that day
export function session(t) {
  const d = Math.floor((t - nyOff(t) * HOUR) / DAY) * DAY, w = new Date(d).getUTCDay();
  if (w === 0 || w === 6) return null;
  const cal = calendar(new Date(d).getUTCFullYear()); if (cal.closed.has(d)) return null;
  const o = d + (nyOff(d + 15 * HOUR) + 9.5) * HOUR, len = cal.early.has(d) ? 210 : 390;
  return { day: new Date(d).toISOString().slice(0, 10), o, c: o + len * MIN, len };
}
// Should a recorder be at work now? From 4½ hours before the open until just before the close. The alarm in wake.mjs goes off
// every 4 hours, so at least one of them falls into the time before the open.
export const due = t => { const s = session(t); return !!s && t >= s.o - 270 * MIN && t < s.c - 10 * MIN; };

// ---------- one hour of trades ----------
// In memory: {t0, min: 60 × (null | {ok, x: [{t, p, z, k}], oi: [[t, lots]]})}
//   ok  every trade of that minute was recorded (checked against the exchange's own volume)
//   t   time in ms        p  price in tenths of a point
//   z   size in lots, positive when the buyer was the aggressor, negative when the seller was
//   k   which order the fill belongs to (one large order often fills in several pieces)
export const emptyHour = t0 => ({ t0, min: new Array(60).fill(null) });
export const volume = m => { let v = 0; if (m) for (const r of m.x) v += Math.abs(r.z); return v; };

// in time order, the fills of one order together, and several fills at one price as one
function tidy(x) {
  const first = new Map(); x.forEach((r, i) => { const id = r.t + '|' + r.k; if (!first.has(id)) first.set(id, i); });
  const s = x.map((r, i) => [r, first.get(r.t + '|' + r.k), i]).sort((a, b) => a[0].t - b[0].t || a[1] - b[1] || a[2] - b[2]), out = [];
  for (const [r] of s) {
    const q = out[out.length - 1];
    if (q && q.t === r.t && q.k === r.k && q.p === r.p && q.z > 0 === r.z > 0) q.z += r.z; else out.push({ t: r.t, p: r.p, z: r.z, k: r.k });
  }
  return out;
}

// On disk (see README.md on the data branch):
//   x = [time step, price step, size, …]  time step 0 = same order as the trade before, −1 = another order in the same millisecond
//   m = one character per minute: 1 complete, 0 partly recorded, - nothing
export function encodeHour(h) {
  const all = []; for (const m of h.min) if (m) for (const r of tidy(m.x)) all.push(r);
  const whole = all.every(r => r.p % 10 === 0), u = whole ? 10 : 1, x = [], oi = []; let t = h.t0, p = 0, k = null;
  all.forEach((r, i) => { const q = r.p / u; x.push(!i || r.t > t ? r.t - t : r.k === k ? 0 : -1, q - p, r.z); t = r.t; p = q; k = r.k; });
  let s0 = h.t0 / 1000, v0 = 0;
  for (const m of h.min) if (m) for (const [s, v] of m.oi) { const q = Math.floor(s / 1000); oi.push(q - s0, v - v0); s0 = q; v0 = v; }
  return { v: 1, coin: COIN, t0: h.t0, tick: whole ? 1 : .1, lot: 1 / LOT, m: h.min.map(m => !m ? '-' : m.ok ? '1' : '0').join(''), x, oi };
}
export function decodeHour(j) {
  const h = emptyHour(j.t0), u = j.tick === 1 ? 10 : 1; let t = j.t0, p = 0, k = 0;
  [...j.m].forEach((c, i) => { if (c !== '-') h.min[i] = { ok: c === '1', x: [], oi: [] }; });
  for (let i = 0; i < j.x.length; i += 3) {
    const d = j.x[i]; if (d > 0) t += d; if (d || !i) k++; p += j.x[i + 1];
    h.min[Math.floor((t - j.t0) / MIN)].x.push({ t, p: p * u, z: j.x[i + 2], k });
  }
  let s = j.t0 / 1000, v = 0;
  for (let i = 0; i < j.oi.length; i += 2) { s += j.oi[i]; v += j.oi[i + 1]; h.min[Math.floor((s * 1000 - j.t0) / MIN)].oi.push([s * 1000, v]); }
  return h;
}
// Two recordings of the same hour: minute by minute, keep the one that heard more. Saving the same thing twice changes nothing.
export function mergeHour(a, b) {
  const h = emptyHour(a.t0);
  for (let i = 0; i < 60; i++) {
    const p = a.min[i], q = b.min[i], vp = volume(p), vq = volume(q);
    h.min[i] = !p ? q : !q ? p : vq > vp || vq === vp && q.ok && !p.ok ? q : p;
  }
  return h;
}
// a short fingerprint of an hour file, so the page knows when its copy is out of date
export const tag = j => [j.x.length / 3, (j.m.match(/1/g) || []).length];

// ---------- 5-minute summary of a session ----------
// For every 5-minute bar: [lowest row, sold, bought, sold, bought, …] in rows of 5 points (row × 5 = price), or 0 when nothing was recorded
export function fiveMinute(hours, s) {
  const n = s.len / 5, B = Array.from({ length: n }, () => new Map());
  for (const h of hours) for (const m of h.min) if (m) for (const r of m.x) {
    const i = Math.floor((r.t - s.o) / (5 * MIN)); if (i < 0 || i >= n) continue;
    const q = Math.floor(r.p / 50), e = B[i].get(q) || [0, 0]; e[r.z > 0 ? 1 : 0] += Math.abs(r.z); B[i].set(q, e);
  }
  return B.map(M => {
    if (!M.size) return 0; const k = [...M.keys()], lo = Math.min(...k), hi = Math.max(...k), o = [lo];
    for (let q = lo; q <= hi; q++) o.push(...(M.get(q) || [0, 0])); return o;
  });
}
// how many minutes of the session were recorded completely
export function coverage(hours, s) {
  let n = 0; for (const h of hours) h.min.forEach((m, i) => { const t = h.t0 + i * MIN; if (m && m.ok && t >= s.o && t < s.c) n++; }); return n;
}
