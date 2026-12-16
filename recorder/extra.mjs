// What the page's gauge also looks at but nobody keeps a history of: how the order book leans, and who is pushing in the
// seven biggest Nasdaq stocks. Saved minute by minute, so that both can be tested later. It listens on connections of its
// own, and record.mjs only calls it inside try/catch: whatever goes wrong in here, the recording of the trades goes on.
import { COIN, MIN, HOUR, session } from './lib.mjs';

const WS = 'wss://api.hyperliquid.xyz/ws', LOT = 100, PARTS = ['near', 'far', 'flow']; // book sizes are stored in units of 0.01 contracts
export const STOCKS = ['NVDA', 'MSFT', 'AAPL', 'AMZN', 'GOOGL', 'META', 'TSLA'];       // the page's heavyweights
export const NEAR = [5, 10, 20], FAR = [50, 100, 190]; // points from the middle: the full book shows 20 each way, the one in rows of 10 points 190

// ---------- the order book ----------
// The quick feed (l2) sends the whole book once and after that only what changed, about twice a second. The older feed
// (l2Book) sends the whole book, but only every 18 seconds: it repairs the book if a change got lost or could not be read.
const whole = b => b.levels.map(side => side.map(l => [+l.px, +l.sz])); // [bids, asks], each [price, size], best first
export const change = (book, d) => book.map((side, i) => { // r: positions to take away, l: levels to add or replace
  const m = new Map(side.filter((_, k) => !d.r[i].includes(k))); for (const x of d.l[i]) m.set(+x.p, +x.s);
  return [...m].sort((a, b) => i ? a[0] - b[0] : b[0] - a[0]);
});
const unpack = async s => JSON.parse(await new Response(new Blob([Uint8Array.from(atob(s), c => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
export const bookSubs = digits => [{ type: 'l2', c: COIN, ...(digits && { s: digits }) }, { type: 'l2Book', coin: COIN, ...(digits && { nSigFigs: digits }) }];
export function bookReader(on) { // returns what to do with each message; calls on(book, time) after every change
  let book = null, at = 0, line = Promise.resolve();
  const read = async m => {
    const d = m.data, s = m.channel === 'l2Book' ? d : d.s;
    if (s) { if (s.time >= at) { book = whole(s); at = s.time; on(book, at); } return; }
    const u = d.u || await unpack(d.c); if (u.t <= at) return; at = u.t; if (book) on(book = change(book, u), at);
  };
  return m => { if (m.channel === 'l2' || m.channel === 'l2Book') line = line.then(() => read(m)).catch(() => { book = null; }); }; // one after the other, in order
}
// What rests within each distance of the middle of the book: [bid, ask, bid, ask, …] in contracts
export function resting([b, a], bands) {
  if (!b.length || !a.length) return null;
  const mid = (b[0][0] + a[0][0]) / 2, sum = (side, w) => side.reduce((s, [p, z]) => Math.abs(p - mid) <= w ? s + z : s, 0);
  return bands.flatMap(w => [sum(b, w), sum(a, w)]);
}

// ---------- files ----------
// Two recordings of the same hour: minute by minute, keep the one that listened longer (seconds come first in every row)
export function merge(a, b) {
  const j = { ...a }; for (const k of PARTS) j[k] = a[k].map((x, i) => (b[k][i] ? b[k][i][0] : 0) > (x ? x[0] : 0) ? b[k][i] : x);
  return j;
}

// ---------- listening ----------
// always: also outside New York hours (for trials)
export function start(always) {
  const hours = new Map(), seen = new Set(), queue = [], zero = (list, n) => new Array(list.length * n).fill(0); let trades = 0, drops = 0;
  const minute = t => {
    const t0 = Math.floor(t / HOUR) * HOUR, i = Math.floor((t - t0) / MIN); let h = hours.get(t0); if (!h) hours.set(t0, h = new Array(60).fill(null));
    return h[i] || (h[i] = { near: { n: 0, sum: zero(NEAR, 2), end: null }, far: { n: 0, sum: zero(FAR, 2) }, flow: { n: 0, x: zero(STOCKS, 3), at: zero(STOCKS, 1) } });
  };
  // A connection that comes back by itself, at most every 15 seconds: the main recording needs its connections more
  function listen(subs, on) {
    let ws, opened = 0, last = 0, tries = 0;
    const open = () => {
      opened = last = Date.now(); ws = new WebSocket(WS);
      ws.onopen = () => { for (const s of subs) ws.send(JSON.stringify({ method: 'subscribe', subscription: s })); };
      ws.onmessage = e => { last = Date.now(); let m; try { m = JSON.parse(e.data); } catch { return; } on(m); };
      ws.onclose = again;
    };
    const again = () => {
      const w = ws; w.onopen = w.onmessage = w.onclose = w.onerror = null; try { w.close(); } catch {}
      if (Date.now() - opened > 2 * MIN) tries = 0; drops++; last = 0; opened = Infinity; setTimeout(open, Math.min(2 * MIN, 15000 * 2 ** tries++));
    };
    open(); setInterval(() => { if (ws.readyState === 1) ws.send('{"method":"ping"}'); if (last && Date.now() - last > 45000) again(); }, 15000);
    return () => ws.readyState === 1 && Date.now() - last < 20000; // is it listening right now?
  }
  const books = [[NEAR, 'near'], [FAR, 'far', 4]].map(([bands, part, digits]) => {
    const b = { part, t: 0, r: null }; listen(bookSubs(digits), bookReader(book => { b.r = resting(book, bands); b.t = Date.now(); })); return b;
  });
  const hearing = listen(STOCKS.map(s => ({ type: 'trades', coin: 'xyz:' + s })), m => {
    if (m.channel === 'trades') for (const r of m.data) {
      const i = STOCKS.indexOf(r.coin.slice(4)), id = r.coin + r.tid; if (i < 0 || seen.has(id)) continue;
      seen.add(id); queue.push(id); if (queue.length > 2e5) for (const x of queue.splice(0, 1e5)) seen.delete(x);
      const f = minute(r.time).flow; if (r.time >= f.at[i]) { f.at[i] = r.time; f.x[i * 3] = r.px * 100; } // the last price, in cents
      f.x[i * 3 + (r.side === 'B' ? 1 : 2)] += r.px * r.sz; trades++; // dollars bought and sold
    }
  });
  setInterval(() => { // once a second: note what rests in the book, averaged over the minute when it is saved
    const now = Date.now(), m = minute(now); if (hearing()) m.flow.n++;
    for (const b of books) if (b.r && now - b.t < 5000) { const p = m[b.part]; p.n++; b.r.forEach((v, i) => { p.sum[i] += v; }); p.end = b.r; }
  }, 1000);

  const wanted = t => { const s = session(t); return always || s && t >= s.o - 30 * MIN && t < s.c; }, lots = v => Math.round(v * LOT);
  function hour(t0, to) { // whole minutes up to "to", as they are stored (see README.md on the data branch)
    const h = hours.get(t0).map((m, i) => { const t = t0 + i * MIN; return m && t + MIN <= to && wanted(t) ? m : null; }), avg = p => p.sum.map(v => lots(v / p.n));
    return { v: 1, coin: COIN, t0, lot: 1 / LOT, stocks: STOCKS,
      near: h.map(m => m && m.near.n ? [m.near.n, ...avg(m.near), ...m.near.end.slice(-2).map(lots)] : 0),
      far: h.map(m => m && m.far.n ? [m.far.n, ...avg(m.far)] : 0),
      flow: h.map(m => m && m.flow.n ? [m.flow.n, ...m.flow.x.map(Math.round)] : 0) };
  }
  return {
    hour, hours, books,
    save(from, to, read, write) { // may run more than once for the same minutes
      for (const t0 of hours.keys()) {
        if (t0 + HOUR <= from - 3 * MIN) continue; const j = hour(t0, to); if (!PARTS.some(k => j[k].some(Boolean))) continue;
        const iso = new Date(t0).toISOString(), f = `extra/${iso.slice(0, 10)}/${iso.slice(11, 13)}.json`; let old = null; try { old = read(f); } catch {}
        write(f, old ? merge(old, j) : j);
      }
    },
    note: () => `${trades} trades in the big stocks, ${drops} reconnects`,
  };
}
