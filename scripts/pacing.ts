// Usage: npm run pacing
// Plays several seeds on a few check-in schedules and prints when milestones land.
import { playRun } from '../src/sim/bot';

const schedules: Record<string, number[]> = {
  '4 a day (8, 12, 17, 21)': [8, 12, 17, 21],
  '2 a day (8, 20)': [8, 20],
  'every 3h, awake 7-23': [7, 10, 13, 16, 19, 22],
};
const seeds = [1, 2, 3, 4471, 99];

for (const [name, hours] of Object.entries(schedules)) {
  console.log(`\n== ${name}`);
  const finished: number[] = [];
  for (const seed of seeds) {
    const r = playRun(seed, hours);
    const ms = r.milestones.map((m) => `${m.label} ${m.hours.toFixed(1)}h`).join(' | ');
    console.log(`seed ${seed}: ${r.finishedHours === null ? 'NOT FINISHED' : r.finishedHours.toFixed(1) + 'h'} (${r.checkIns} check-ins)  ${ms}`);
    if (r.finishedHours !== null) finished.push(r.finishedHours);
  }
  if (finished.length) console.log(`median first copy: ${finished.sort((a, b) => a - b)[Math.floor(finished.length / 2)]!.toFixed(1)}h`);
}
