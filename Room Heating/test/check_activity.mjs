// Runs updateActivity() from room_heating.js over a made-up day:
//   node check_activity.mjs ../room_heating.js
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const src = readFileSync(process.argv[2], 'utf8');
const constants = src.match(/^const ACTIVITY_\w+ = .*$/gm).join('\n');
const fn = src.match(/^function updateActivity[\s\S]*?^}/m)[0];
const updateActivity = new Function(`${constants}\n${fn}\nreturn updateActivity;`)();

const T0 = Date.UTC(2026, 11, 15) / 60000;
/** runs: [minute of the run, zone active, minute it last changed]; spans come back as minutes of the day. */
function play(runs, start = null) {
    let a = start;
    for (const [at, active, changed] of runs) {
        const zone = { active, activeLastUpdated: changed === null ? null : new Date((T0 + changed) * 60000).toISOString() };
        a = JSON.parse(JSON.stringify(updateActivity(a, zone, (T0 + at) * 60000)));
    }
    return { since: a.since - T0, active: a.active, spans: a.spans.map((s) => s.map((m) => m - T0)) };
}
const check = (name, got, want) => { assert.deepEqual(got, want, name); console.log(`ok  ${name}`); };

check('first run, empty room: known from when it became empty', play([[600, false, 480]]), { since: 480, active: false, spans: [] });
check('first run, in use', play([[600, true, 590]]), { since: 590, active: true, spans: [[590, 600]] });
check('in use over several runs, then empty', play([[600, true, 590], [605, true, 590], [610, false, 607], [615, false, 607]]),
    { since: 590, active: false, spans: [[590, 607]] });
check('runs missing while it is in use', play([[600, true, 590], [700, true, 590]]).spans, [[590, 700]]);
check('short pause joined', play([[600, true, 600], [605, false, 603], [611, true, 611], [615, true, 611]]).spans, [[600, 615]]);
check('long pause kept', play([[600, true, 600], [605, false, 603], [620, true, 620], [625, true, 620]]).spans, [[600, 603], [620, 625]]);
check('came and went between two runs', play([[600, false, 480], [605, false, 603], [610, false, 603]]).spans, [[602, 603]]);
check('no timestamp', play([[600, false, null], [605, true, null], [610, true, null]]), { since: 600, active: true, spans: [[605, 610]] });
check('old periods dropped', play([[0, true, 0], [5, false, 5], [1440, false, 5], [1506, false, 5]]).spans, []);
check('the whole day kept', play([[0, true, 0], [5, false, 5], [1440, false, 5]]).spans, [[0, 5]]);
