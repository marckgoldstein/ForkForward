import type { Body, BodyClass, GameState } from './state';

// Default names for stars and bodies, body classes, and per-copy name overrides.

const GREEK = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu', 'Nu', 'Xi', 'Omicron', 'Pi', 'Rho', 'Sigma', 'Tau', 'Upsilon', 'Phi', 'Chi', 'Psi', 'Omega'];
const CONSTELLATIONS = ['Andromedae', 'Aquilae', 'Arietis', 'Aurigae', 'Bootis', 'Cancri', 'Capricorni', 'Carinae', 'Cassiopeiae', 'Centauri', 'Ceti', 'Columbae', 'Cygni', 'Doradus', 'Draconis', 'Eridani', 'Fornacis', 'Geminorum', 'Gruis', 'Herculis', 'Hydri', 'Indi', 'Leonis', 'Librae', 'Lyrae', 'Ophiuchi', 'Orionis', 'Pavonis', 'Pegasi', 'Persei', 'Phoenicis', 'Piscium', 'Reticuli', 'Sagittarii', 'Scorpii', 'Serpentis', 'Tauri', 'Tucanae', 'Ursae Majoris', 'Velorum', 'Virginis'];
const CATALOGS: [string, (r: () => number) => string][] = [
  ['Gliese', (r) => `${100 + Math.floor(r() * 1200)}`],
  ['GJ', (r) => `${1000 + Math.floor(r() * 300)}`],
  ['HD', (r) => `${1000 + Math.floor(r() * 220000)}`],
  ['HIP', (r) => `${1000 + Math.floor(r() * 118000)}`],
  ['LHS', (r) => `${100 + Math.floor(r() * 3500)}`],
  ['Ross', (r) => `${1 + Math.floor(r() * 990)}`],
  ['Wolf', (r) => `${1 + Math.floor(r() * 1490)}`],
  ['LP', (r) => `${100 + Math.floor(r() * 900)}-${10 + Math.floor(r() * 90)}`],
];

/** A real-style designation: Bayer (Tau Ceti), Flamsteed (61 Cygni) or a catalog number (Gliese 581). */
export function starDesignation(r: () => number, binary: boolean): string {
  const x = r();
  let name: string;
  if (x < 0.25) name = `${GREEK[Math.floor(r() * GREEK.length)]} ${CONSTELLATIONS[Math.floor(r() * CONSTELLATIONS.length)]}`;
  else if (x < 0.45) name = `${1 + Math.floor(r() * 89)} ${CONSTELLATIONS[Math.floor(r() * CONSTELLATIONS.length)]}`;
  else {
    const [cat, num] = CATALOGS[Math.floor(r() * CATALOGS.length)]!;
    name = `${cat} ${num(r)}`;
  }
  return binary ? `${name} AB` : name;
}

/**
 * Default body names, ordered by distance from the star: Star-1, Star-2, ... for planets and
 * dwarf planets; belts are "Star Belt" (numbered if there is more than one). `bodies` must be in distance order.
 */
export function defaultBodyNames(star: string, bodies: Pick<Body, 'type'>[]): string[] {
  let n = 0;
  const belts = bodies.filter((b) => b.type === 'belt').length;
  let beltNo = 0;
  return bodies.map((b) => {
    if (b.type === 'belt') { beltNo++; return belts > 1 ? `${star} Belt ${beltNo}` : `${star} Belt`; }
    n++;
    return `${star}-${n}`;
  });
}

/** Scientific-ish class from type and size (size = deposits relative to an average body, about 0.6 to 1.4). */
export function bodyClass(type: Body['type'], size: number): BodyClass {
  switch (type) {
    case 'rocky': return size < 0.85 ? 'Mercurian' : size < 1.15 ? 'terrestrial' : 'super-Earth';
    case 'gas': return size < 0.95 ? 'Neptunian ice giant' : 'Jovian gas giant';
    case 'icy': return size < 1 ? 'icy moon' : 'ice world';
    case 'dwarf': return 'Plutoid dwarf planet';
    case 'belt': return 'asteroid belt';
  }
}

export const CLASS_NOTES: Record<BodyClass, string> = {
  Mercurian: 'small, airless rocky planet',
  terrestrial: 'Earth-sized rocky planet',
  'super-Earth': 'rocky planet larger than Earth',
  'Neptunian ice giant': 'giant of water, ammonia and methane ices under hydrogen',
  'Jovian gas giant': 'hydrogen and helium giant, like Jupiter',
  'icy moon': 'frozen moon with volatile ices',
  'ice world': 'large frozen body rich in volatile ices',
  'Plutoid dwarf planet': 'distant dwarf planet (IAU: a trans-Neptunian dwarf planet)',
  'asteroid belt': 'band of rocky and metallic asteroids',
};

/** The name replicant `rid` uses for a star or body: its own or learned name, else the default. */
export function nameOf(state: GameState, id: string, rid: string = state.pov): string {
  const custom = state.replicants.find((r) => r.id === rid)?.names?.[id]?.name;
  if (custom) return custom;
  const sys = state.systems.find((s) => s.id === id);
  if (sys) return sys.name;
  for (const s of state.systems) {
    const b = s.bodies.find((x) => x.id === id);
    if (b) return b.name;
  }
  return id;
}

/** The default designation, for showing next to a custom name. */
export function defaultName(state: GameState, id: string): string {
  const sys = state.systems.find((s) => s.id === id);
  if (sys) return sys.name;
  for (const s of state.systems) {
    const b = s.bodies.find((x) => x.id === id);
    if (b) return b.name;
  }
  return id;
}

/** Names copies give things, by the interest their nickname came from. */
export const NAME_POOLS: Record<string, string[]> = {
  astronomy: ['Little Hubble', 'Parallax', 'Syzygy', 'Lagrange Rest', 'Apoapsis'],
  cooking: ['Mise en Place', 'Sourdough', 'Gravy Boat', 'Umami', 'Simmer'],
  music: ['Crescendo', 'Adagio', 'Bass Drop', 'Encore', 'B-Side'],
  woodworking: ['Sawdust', 'Mitre', 'Plumb', 'Heartwood', 'Tenon'],
  gardening: ['Compost Heap', 'Seedling', 'Topiary', 'Hardy Annual', 'Greenhouse'],
  chess: ['Fianchetto', 'En Passant', 'Stalemate', 'Endgame', 'Sicilian'],
  hiking: ['False Summit', 'Base Camp', 'Scramble', 'Waypoint', 'Ridgeline'],
  movies: ['Director\'s Cut', 'Post-Credits', 'Establishing Shot', 'Sequel', 'Final Reel'],
  history: ['Antiquity', 'Primary Source', 'Ruin', 'Chronicle', 'Errata'],
  photography: ['Long Exposure', 'Golden Hour', 'Overexposed', 'Contact Sheet', 'Vignette'],
  tinkering: ['Duct Tape', 'Spare Parts', 'Prototype', 'Jury Rig', 'Torque'],
  birdwatching: ['Lifer', 'Nesting Site', 'Murmuration', 'Field Mark', 'Roost'],
};
