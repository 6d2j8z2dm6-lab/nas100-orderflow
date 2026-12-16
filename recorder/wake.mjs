// The recorder's alarm clock (see .github/workflows/wake.yml). GitHub holds every run for 4 hours before it gets here.
// Then it sets the next alarm and, when New York is open or opens within 4½ hours, starts the recorder. A recorder that
// finds another one at work stops by itself, so starting one too many does no harm.
import { MIN, due } from './lib.mjs';

const ME = +process.env.GITHUB_RUN_ID, REF = process.env.GITHUB_REF_NAME, APART = 115 * MIN;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a), pause = ms => new Promise(r => setTimeout(r, ms));
async function github(path, body) {
  const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json' }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return r.status === 204 ? null : r.json();
}
// Keeps trying for about an hour, because an alarm that is not set can mean no recording tomorrow
async function insist(what, f, tries = 65) {
  for (let k = 1; ; k++) try { return await f(); } catch (e) { log(what, 'did not work:', e.message); if (k >= tries) throw e; await pause(Math.min(60000, 1000 * 2 ** k)); }
}
const start = file => github(`actions/workflows/${file}/dispatches`, { ref: REF });
const others = () => insist('counting the alarms', async () => (await github(`actions/workflows/wake.yml/runs?branch=${encodeURIComponent(REF)}&per_page=50`)).workflow_runs.filter(r => r.status !== 'completed' && r.id !== ME));

const [run, place] = await insist('reading the timer', () => Promise.all([github('actions/runs/' + ME), github('environments/recorder-alarm')]));
const timer = place.protection_rules.find(r => r.type === 'wait_timer')?.wait_timer || 0, held = (Date.now() - Date.parse(run.created_at)) / MIN;
log('held for', held.toFixed(1), 'minutes, the timer is set to', timer);

// Without a working timer, every run would start the next one at once and go round in circles
const works = timer > 0 && held >= timer / 2;
if (!works) log('that is too short, so no new alarm is set');
else if ((await others()).filter(r => r.status !== 'in_progress').length >= 2) log('two other alarms are set already');
else { await insist('setting the next alarm', () => start('wake.yml')); log('set the next alarm'); }

if (due(Date.now())) await insist('starting the recorder', () => start('recorder.yml'), 8).then(() => log('started the recorder'), () => log('could not start the recorder, it may be paused'));
else log('New York does not open soon, so no recorder is needed');

// There are always two alarms, about 2 hours apart, so that one may fail
if (works) {
  await pause(30000); // until the new alarm shows up in the list
  if ((await others()).length < 2) {
    log('only one alarm is set, adding a second one in', Math.round(APART / MIN), 'minutes'); await pause(APART);
    if ((await others()).length < 2) { await insist('adding the second alarm', () => start('wake.yml')); log('added the second alarm'); }
  }
}
process.exit(works ? 0 : 1);
