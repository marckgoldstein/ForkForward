import { formatGameDate } from './sim/clock';
import { newGame } from './sim/state';

// Placeholder UI: proves the build works. Screens arrive in milestone 4.
const state = newGame(4471, Date.now());
const r = state.replicants[0]!;
const sys = state.systems[0]!;
const here = sys.bodies.find((b) => b.id === r.location);
const s = sys.stockpile;
document.getElementById('app')!.textContent =
  `${r.name.toUpperCase()} · orbiting ${here?.name} · ${formatGameDate(state.clock.simTimeMs)}\n` +
  `Metals ${s.metals}  Volatiles ${s.volatiles}  Rare ${s.rare}\n\n` +
  `Systems online. Body: none. Mind: mostly. Paperwork: somehow already overdue.`;
