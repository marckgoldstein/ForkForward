import { YEAR_MS } from '../src/sim/config';
import { advance } from '../src/sim/sim';
import { newGame } from '../src/sim/state';
const years = Number(process.argv[2] ?? 200);
for (const seed of process.argv.slice(3).map(Number)) {
  const s = newGame(seed, 0, 'poc5', { originalName: 'O', interests: ['chess', 'music', 'hiking'] });
  const lastDone: Record<string, number> = {};
  let worst = 0, worstWho = '';
  for (let y = 0; y < years; y++) {
    for (const e of advance(s, s.clock.simTimeMs + YEAR_MS)) if (e.type === 'ai.plan' && e.status === 'done') lastDone[e.replicantId] = y;
    for (const r of s.replicants) { if (r.id === s.pov || r.transit) { lastDone[r.id] = y; continue; } lastDone[r.id] ??= y; const gap = y - lastDone[r.id]!; if (gap > worst) { worst = gap; worstWho = `${r.id}@${y}`; } }
  }
  const stale = s.replicants.filter((r) => r.id !== s.pov && years - 1 - (lastDone[r.id] ?? 0) > 5).map((r) => r.id);
  console.log('seed', seed, 'copies', s.replicants.length, 'stars', new Set(s.replicants.map((r) => r.systemId)).size, 'worst gap yrs', worst, worstWho, 'stale now', stale.join(','));
}
