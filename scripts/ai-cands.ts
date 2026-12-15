import { YEAR_MS } from '../src/sim/config';
import { advance, system } from '../src/sim/sim';
import { newGame } from '../src/sim/state';
import { candidates } from '../src/sim/ai/goals';
const s = newGame(7, 0, 'poc5', { originalName: 'Orig', interests: ['chess', 'music', 'hiking'] });
for (const y of [1, 5, 15]) {
  advance(s, y * YEAR_MS);
  for (const r of s.replicants.slice(1)) {
    const st = r.transit ? r.hold : system(s, r.systemId).stockpile;
    console.log('Y', y, r.id, JSON.stringify(st).replace(/\.\d+/g, ''), 'cap', 'drones', s.drones.filter(d => d.ownerId === r.id).map(d => d.state).join(','));
    for (const c of candidates(s, r).sort((a, b) => b.score - a.score).slice(0, 8)) console.log('   ', c.goal, c.target, c.score, 'v', c.value.toFixed(2), 'f', c.feasible.toFixed(2));
  }
}
for (const r of s.replicants.slice(1)) { console.log(r.id, JSON.stringify(r.ai.plan), 'next', r.ai.nextThinkAt, 'now', s.clock.simTimeMs, 'loc', r.location); console.log(JSON.stringify(r.ai.log.slice(-4))); console.log(s.jobs.filter(j=>j.ownerId===r.id).map(j=>j.payload.kind+':'+j.status)); }
