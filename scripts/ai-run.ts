import { YEAR_MS } from '../src/sim/config';
import { advance } from '../src/sim/sim';
import { newGame } from '../src/sim/state';
import { describeDrives } from '../src/sim/ai/drives';
import { planLabel } from '../src/sim/ai/goals';

const years = Number(process.argv[2] ?? 100);
const seed = Number(process.argv[3] ?? 7);
const s = newGame(seed, 0, 'poc5', { originalName: 'Orig', interests: ['chess', 'music', 'hiking'] });
const counts: Record<string, number> = {};
const t0 = Date.now();
let lastLog = 0;
for (let y = 0; y < years; y += 1) {
  const ev = advance(s, s.clock.simTimeMs + YEAR_MS);
  for (const e of ev) {
    if (e.type === 'ai.plan') { counts[`${e.goal}.${e.status}`] = (counts[`${e.goal}.${e.status}`] ?? 0) + 1; if (e.status === 'failed' && lastLog < 40) { lastLog++; console.log('FAIL', y, e.replicantId, e.label, e.why); } }
    if (e.type === 'copy.finished' && [5,10,15,20,25,30].includes(s.replicants.length)) console.log('copies', s.replicants.length, 'at year', y);
  }
}
console.log('ms', Date.now() - t0, 'copies', s.replicants.length, 'msgs', s.messages.length);
for (const r of s.replicants) {
  const jobs = s.jobs.filter((j) => j.ownerId === r.id).map((j) => j.payload.kind).join(',');
  console.log(r.id, r.name, r.systemId, r.transit ? 'T' : '', JSON.stringify(r.components), 'techs', r.techs.length, 'done', r.ai.done, 'failed', r.ai.failed, '|', describeDrives(r.drives), '| plan:', r.ai.plan ? planLabel(s, r, r.ai.plan) : '-', '| jobs', jobs);
}
console.log(counts);
const sysIds = new Set(s.replicants.map((r) => r.systemId));
console.log('systems occupied', sysIds.size, 'ops', s.operations.length, 'drones', s.drones.length);
