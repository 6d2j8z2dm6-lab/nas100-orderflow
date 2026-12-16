// The recorder: listens to the same public Hyperliquid feed as the page and saves who was buying and who was selling.
// It runs on GitHub's computers on weekdays (see .github/workflows/recorder.yml) and writes to the "data" branch every
// 5 minutes, so the page shows the same order flow on every device, also for the hours when nobody had it open.
// Needs nothing but Node 22 or newer.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { COIN, MIN, HOUR, DAY, LOT, session, emptyHour, volume, encodeHour, decodeHour, mergeHour, tag, fiveMinute, coverage } from './lib.mjs';
import { loadEngine, score } from './score.mjs';

const WS = 'wss://api.hyperliquid.xyz/ws', API = 'https://api.hyperliquid.xyz/info';
const BRANCH = process.env.BRANCH || 'data', OUT = 'flow'; // where recordings go, and the folder that branch is checked out in
const ID = process.env.TAG || process.env.GITHUB_RUN_ID + '.' + process.env.GITHUB_RUN_ATTEMPT;
const BYHAND = +process.env.MINUTES || 0;                 // started by hand: record right now, for this many minutes
const FIRST = '2026-12-16';                               // the first session on record
const SAVE = 5 * MIN, LONGEST = 345 * MIN;                // GitHub stops any job after 6 hours
const ROOM = 60 * MIN;                                    // with less time left than this, somebody else has to take over
const START = Date.now(), LAG = 4000 + Math.random() * 15000;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a), pause = ms => new Promise(r => setTimeout(r, ms));
const info = async body => { const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
const candles = (interval, from) => info({ type: 'candleSnapshot', req: { coin: COIN, interval, startTime: from, endTime: Date.now() } });

// ---------- listening ----------
const hours = new Map(), seen = new Set(), queue = [], down = []; let heard = 0, live = 0, downFrom = 0, oiAt = 0;
function minuteOf(t) {
  const t0 = Math.floor(t / HOUR) * HOUR, i = Math.floor((t - t0) / MIN); let h = hours.get(t0); if (!h) hours.set(t0, h = emptyHour(t0));
  return h.min[i] || (h.min[i] = { ok: false, x: [], oi: [] });
}
function onTrades(list) {
  for (const r of list) {
    if (r.coin !== COIN || seen.has(r.tid)) continue;
    seen.add(r.tid); queue.push(r.tid); if (queue.length > 2e5) for (const id of queue.splice(0, 1e5)) seen.delete(id);
    const buy = r.side === 'B', id = /^0x0+$/.test(r.hash || '') ? r.tid : r.hash;
    minuteOf(r.time).x.push({ t: r.time, p: Math.round(r.px * 10), z: Math.round(r.sz * LOT) * (buy ? 1 : -1), k: id + (buy ? 'B' : 'A') });
    heard++;
  }
}
function onContext(c) { // open interest, every 15 seconds
  const t = Date.now(), v = Math.round(c.openInterest * LOT); if (!isFinite(v) || t - oiAt < 15000) return;
  oiAt = t; minuteOf(t).oi.push([Math.floor(t / 1000) * 1000, v]);
}
// Two connections hear the same trades, so when one drops nothing is lost
function connect(name) {
  let ws, up = false, last = 0, tries = 0;
  const state = v => {
    if (v === up) return; up = v;
    if (v) { if (!live++) down.push([downFrom, Date.now()]); } else if (!--live) { downFrom = last; log('both connections are down'); }
  };
  const drop = why => { const w = ws; w.onopen = w.onmessage = w.onclose = w.onerror = null; try { w.close(); } catch {} state(false); log('connection', name, why + ', reconnecting'); setTimeout(open, Math.min(15000, 500 * 2 ** tries++)); last = Infinity; };
  const open = () => {
    ws = new WebSocket(WS); last = Date.now();
    ws.onopen = () => { for (const type of ['trades', 'activeAssetCtx']) ws.send(JSON.stringify({ method: 'subscribe', subscription: { type, coin: COIN } })); };
    ws.onclose = () => drop('closed');
    ws.onmessage = e => {
      last = Date.now(); let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.channel === 'subscriptionResponse') { if (m.data?.subscription?.type === 'trades') { state(true); tries = 0; } }
      else if (m.channel === 'trades') onTrades(m.data);
      else if (m.channel === 'activeAssetCtx' && m.data.coin === COIN) onContext(m.data.ctx);
    };
  };
  open();
  setInterval(() => { if (ws.readyState === 1) ws.send('{"method":"ping"}'); }, 25000);
  setInterval(() => { if (Date.now() - last > 40000) drop('went silent'); }, 5000);
  return () => { if (up) drop('may have missed trades'); };
}
let renew = [];
// The order book and the big stocks (see extra.mjs), saved every 15 minutes. No fault in there may reach the recording of the trades.
let extra = null, extraAt = 0; const aside = f => { try { return f(); } catch (e) { log('order book and big stocks:', e.stack); } };

// ---------- files on the data branch ----------
const at = p => join(OUT, p), read = p => existsSync(at(p)) ? JSON.parse(readFileSync(at(p), 'utf8')) : null;
const write = (p, j) => { mkdirSync(dirname(at(p)), { recursive: true }); writeFileSync(at(p), JSON.stringify(j) + '\n'); };
const index = () => read('index.json') || { v: 1, coin: COIN, updated: 0, last: 0, hours: {}, cov: {}, runs: {} };
const run = promisify(execFile), who = { NAME: 'NAS100 recorder', EMAIL: '41898282+github-actions[bot]@users.noreply.github.com' };
const git = async (...a) => (await run('git', ['-C', OUT, ...a], { timeout: 90000, env: { ...process.env, GIT_AUTHOR_NAME: who.NAME, GIT_AUTHOR_EMAIL: who.EMAIL, GIT_COMMITTER_NAME: who.NAME, GIT_COMMITTER_EMAIL: who.EMAIL } })).stdout.trim();
// Make a change on top of the newest version. If another run saved in between, start again from what it saved.
async function publish(message, change) {
  for (let k = 0; k < 6; k++) {
    try {
      await git('fetch', '-q', '--depth=1', 'origin', BRANCH); await git('reset', '-q', '--hard', 'FETCH_HEAD'); await git('clean', '-fdq');
      change(); await git('add', '-A');
      if (await git('status', '--porcelain')) { await git('commit', '-q', '-m', message); await git('push', '-q', 'origin', 'HEAD:' + BRANCH); }
      return true;
    } catch (e) { log('save attempt', k + 1, 'did not work:', String(e.stderr || e.stack || e).trim().split('\n').slice(0, 3).join(' | ')); await pause(1500 + Math.random() * 4000 * (k + 1)); }
  }
  return false;
}

// ---------- saving ----------
let saved = 0, until = 0;
// A minute is complete when we heard as much volume as the exchange itself reports for it
async function verify(lim) {
  const todo = []; for (const h of hours.values()) h.min.forEach((m, i) => { const t = h.t0 + i * MIN; if (m && t >= saved - 3 * MIN && t + MIN <= lim) todo.push([t, m]); });
  if (!todo.length) return null; let own = 0, all = 0;
  const c = await candles('1m', Math.min(...todo.map(x => x[0]))).catch(e => (log('could not check the volume:', e.message), [])), v = new Map(c.map(k => [k.t, Math.round(k.v * LOT)]));
  for (const [t, m] of todo) {
    const a = volume(m), b = v.get(t), up = !(live === 0 && downFrom < t + MIN) && !down.some(([x, y]) => x < t + MIN && y > t);
    m.ok = b == null ? up : a >= b * .999; if (b != null && up) { own += a; all += b; } // the share only counts minutes we were connected
    if (b != null && a > b * 1.001) log('heard more than the exchange reports at', new Date(t).toISOString().slice(11, 16), a, b);
  }
  return all ? own / all : null;
}
async function save(last) {
  const lim = Math.floor((Date.now() - 2000) / MIN) * MIN, share = await verify(lim); // whole minutes only
  const mine = [...hours.values()].filter(h => h.t0 + HOUR > saved - 3 * MIN).map(h => ({ t0: h.t0, min: h.min.map((m, i) => h.t0 + (i + 1) * MIN <= lim ? m : null) })).filter(h => h.min.some(Boolean));
  let more = extra && (last || lim - extraAt >= 15 * MIN);
  const ok = await publish('Order flow up to ' + new Date(lim).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET', () => {
    const ix = index(), now = Date.now(), days = new Set();
    for (const h of mine) {
      const iso = new Date(h.t0).toISOString(), d = iso.slice(0, 10), hh = iso.slice(11, 13), f = `trades/${d}/${hh}.json`, old = read(f), j = encodeHour(old ? mergeHour(decodeHour(old), h) : h);
      write(f, j); (ix.hours[d] ??= {})[hh] = tag(j); days.add(d);
    }
    for (const d of days) { const s = session(Date.parse(d + 'T17:00Z')); if (s) { const n = coverage(Object.keys(ix.hours[d]).map(h => decodeHour(read(`trades/${d}/${h}.json`))), s); if (n) ix.cov[d] = [n, s.len]; } }
    for (const d of Object.keys(ix.hours).sort().slice(0, -30)) delete ix.hours[d]; // the files stay, the index only lists the last 30 days
    for (const r in ix.runs) if (now - ix.runs[r][2] > 12 * HOUR) delete ix.runs[r];
    if (last) delete ix.runs[ID]; else ix.runs[ID] = [START, until, now];
    if (mine.length) ix.last = Math.max(ix.last, lim); ix.updated = now; write('index.json', ix);
    if (more) more = aside(() => { extra.save(extraAt, lim, read, write); return extra.note(); });
  });
  if (ok) saved = lim; if (ok && more) { extraAt = lim; log('order book and big stocks saved ·', more); }
  if (share != null && share < .98) renew.forEach((f, i) => setTimeout(f, i * 10000)); // one after the other, so one of them is always listening
  log(ok ? 'saved' : 'NOT saved', 'up to', new Date(lim).toISOString().slice(11, 16), '·', heard, 'trades heard' + (share == null ? '' : ' · ' + (share * 100).toFixed(2) + '% of the exchange’s volume while connected'));
  return ok;
}
// GitHub starts scheduled jobs late or not at all, so there are many starts a day and only one recorder is needed.
// A new one stops at once when a recorder that saved in the last minutes will last until the close or for another hour.
const healthy = () => { const now = Date.now(), runs = index().runs; return Object.keys(runs).filter(id => id !== ID && now - runs[id][2] < 11 * MIN).map(id => [id, ...runs[id]]); };
const onDuty = () => healthy().find(([, , to]) => to >= until || to - Date.now() > ROOM)?.[0];
// Shifts overlap. The one that can stay longest keeps going, the others stop once it has been saving for a while.
function relief() {
  const now = Date.now(), u = Math.floor(until / SAVE);
  for (const [id, from, to] of healthy()) { const v = Math.floor(to / SAVE); if (now - from > 9 * MIN && (v > u || v === u && (from < START || from === START && id < ID))) return id; }
  return null;
}
// A shift that ends before New York closes starts the next one itself, because that does not depend on GitHub's schedule.
let called = 0;
async function callRelief() {
  const now = Date.now(); if (BYHAND || !today || until >= today.c || until - now > ROOM || now - called < 12 * MIN || healthy().some(([, , to]) => to > until)) return;
  try {
    const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/recorder.yml/dispatches`, { method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json' }, body: JSON.stringify({ ref: process.env.GITHUB_REF_NAME }) });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200)); called = now; log('asked the next shift to start');
  } catch (e) { log('could not start the next shift:', e.message); }
}

// ---------- after the close ----------
async function finish(s) { // a 5-minute summary of the session, the day's candles, and the score of every setup
  const now = Date.now(), [c5, c15] = await Promise.all([candles('5m', now - 17.3 * DAY), candles('15m', now - 52 * DAY)]);
  let p = s.o - DAY; while (!session(p)) p -= DAY; const from = session(p).c;
  return publish(`Session ${s.day}: summary and score`, () => {
    const ix = index(), five = read('five.json') || { v: 1, coin: COIN, row: 5, lot: 1 / LOT, days: {} }, res = read('results.json') || { v: 1, coin: COIN, since: FIRST, days: {} };
    if (res.days[s.day]) return; const list = Object.keys(ix.hours[s.day] || {}).map(h => decodeHour(read(`trades/${s.day}/${h}.json`)));
    if (list.length) { five.days[s.day] = fiveMinute(list, s); for (const d of Object.keys(five.days).sort().slice(0, -16)) delete five.days[d]; write('five.json', five); }
    write(`candles/${s.day}.json`, { v: 1, coin: COIN, interval: '5m', columns: ['time', 'open', 'high', 'low', 'close', 'volume', 'trades'], x: c5.filter(k => k.t >= from && k.t < s.c).map(k => [k.t, +k.o, +k.h, +k.l, +k.c, +k.v, k.n]) });
    try { // the recording is safe even if the page's rules can't be run; a later run tries again
      res.days[s.day] = { ...score(loadEngine(readFileSync('index.html', 'utf8')), { day: s.day, five: five.days, c5, c15, now }), min: coverage(list, s), len: s.len, page: (process.env.GITHUB_SHA || '').slice(0, 7) };
      write('results.json', res); ix.scored = s.day; ix.updated = now; write('index.json', ix); log('scored', s.day + ':', JSON.stringify(res.days[s.day]));
    } catch (e) { log('could not score', s.day + ':', e.stack); }
  });
}
async function catchUp() { // every finished session since the first one that has no score yet
  for (let t = Math.max(Date.parse(FIRST + 'T17:00Z'), Math.floor(Date.now() / DAY) * DAY + 17 * HOUR - 15 * DAY); t < Date.now() + DAY; t += DAY) {
    const s = session(t), done = (read('results.json') || { days: {} }).days; if (!s || Date.now() < s.c + 2 * MIN || done[s.day]) continue;
    try { await finish(s); } catch (e) { log('could not finish', s.day + ':', e.message); }
  }
}

// ---------- run ----------
let stop = false, wake = () => {}; const rest = ms => new Promise(r => { wake = r; setTimeout(r, Math.max(0, ms)); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { log('asked to stop'); stop = true; wake(); });
process.on('uncaughtException', e => log('unexpected:', e.stack)); process.on('unhandledRejection', e => log('unexpected:', e && e.stack || e));

const today = session(START); until = BYHAND ? START + Math.min(BYHAND * MIN, LONGEST) : today ? Math.min(START + LONGEST, today.c + 3 * MIN) : 0;
let failed = false;
if (until <= START) { log('New York is closed, nothing to record'); await catchUp(); }
else if (onDuty()) log('run', onDuty(), 'is recording, nothing to do');
else {
  log('recording', COIN, 'until', new Date(until).toISOString().slice(11, 16), 'UTC, started by', process.env.WHY || 'hand'); renew = [connect('A'), connect('B')];
  import('./extra.mjs').then(m => { extra = m.start(BYHAND > 0); }).catch(e => log('no order book and big stocks this time:', e.stack)); // nothing waits for it
  await catchUp();
  for (;;) {
    const next = Math.ceil((Date.now() + 20000) / SAVE) * SAVE + LAG; if (!stop) await rest(Math.min(next, until) - Date.now());
    const end = stop || Date.now() >= until - 1000, ok = await save(end);
    if (end) { failed = !ok || !heard; break; }
    await callRelief(); const r = ok && relief(); if (r) { log('run', r, 'has taken over'); failed = !await save(true); break; }
  }
  if (!failed) await catchUp();
}
process.exit(failed ? 1 : 0);
