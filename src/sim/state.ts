import { BodyType, BuildId, COMPONENTS, POC2_START, Resource, START } from './config';
import { applyDueChanges, generateGalaxy, skySurvey, StarKnowledge, Derelict, GalaxyChange, StarType } from './galaxy';
import { SimEvent } from './events';
import { nextRandom } from './rng';

export const SAVE_VERSION = 2;
export const HISTORY_LIMIT = 300;

export type Distance = 'near' | 'mid' | 'far' | 'veryFar';
export type ScanLevel = 0 | 1 | 2;

export interface Body {
  id: string;
  name: string;
  type: BodyType;
  distance: Distance;
  deposits: Record<Resource, number>;
  scanLevel: ScanLevel;
  /** Sim time an unknown miner stripped this belt, if it happened. */
  strippedAt?: number;
  /** Sim time a stellar flare scorched this body, if it happened. */
  scorchedAt?: number;
}

export interface StarSystem {
  id: string;
  name: string;
  stockpile: Record<Resource, number>;
  bodies: Body[];
  /** Position in light-years; home is at 0,0. */
  x: number;
  y: number;
  starType: StarType;
  /** Stockpile cap while no replicant is here (the hold size of the last one to leave). */
  storageCap?: number;
}

export interface Components {
  reactor: number;
  droneBay: number;
  fabricator: number;
  sensors: number;
  cargo: number;
  computer: number;
  drive: number;
}

export interface Replicant {
  id: string;
  name: string;
  systemId: string;
  /** bodyId when orbiting, null while in transit. */
  location: string | null;
  components: Components;
  framejackCharge: number;
  /** Copy stages finished: 0 none, 1 hull, 2 systems, 3 imprint (POC 1 complete). */
  copyStage: number;
  /** Set while travelling between stars. */
  transit: { fromSystemId: string; toSystemId: string; departAt: number; arriveAt: number } | null;
  /** What the ship carries between stars. */
  hold: Record<Resource, number>;
}

export interface Operation {
  id: string;
  systemId: string;
  bodyId: string;
  slots: number;
  reactors: number;
}

/** keepMining: stay put. moveWhenDepleted: when this body runs out, move to the richest operation with room (needs directives on). */
export type DroneDirective = 'keepMining' | 'moveWhenDepleted';
export interface Drone {
  id: string;
  ownerId: string;
  /** System the drone is in (idle drones ride along on interstellar trips). */
  systemId: string;
  kind: 'general' | 'extractor';
  operationId: string | null;
  directive: DroneDirective;
  state: 'idle' | 'travelling' | 'mining' | 'unpowered';
}

export type JobPayload =
  | { kind: 'build'; buildId: BuildId; bodyId: string | null; operationId: string | null }
  | { kind: 'scan'; bodyId: string; level: 1 | 2 }
  | { kind: 'travel'; toBodyId: string }
  | { kind: 'droneTravel'; droneId: string; operationId: string }
  | { kind: 'survey' }
  | { kind: 'salvage'; derelictId: string }
  | { kind: 'jump'; fromSystemId: string; toSystemId: string };

export interface Job {
  id: string;
  ownerId: string;
  status: 'queued' | 'running';
  /** Real ms the job takes once running (builds are scaled by fabricator speed when they start). */
  durationMs: number;
  /** Sim time the job started and will end; -1 while queued. */
  startsAt: number;
  endsAt: number;
  payload: JobPayload;
}

export type StartKind = 'poc1' | 'poc2';

export interface GameState {
  version: number;
  start: StartKind;
  seed: number;
  rngState: number;
  clock: { startedAtReal: number; simTimeMs: number; lastSeenReal: number };
  settings: { directivesOn: boolean; framejackingOn: boolean };
  replicants: Replicant[];
  systems: StarSystem[];
  operations: Operation[];
  drones: Drone[];
  jobs: Job[];
  /** Counter for new ids (jobs, drones, operations). */
  nextId: number;
  stats: { lostToCap: Record<Resource, number>; droneHours: { working: number; idle: number } };
  /** Real-time window during which framejacking runs the local clock faster. */
  framejack: { startReal: number; endReal: number } | null;
  /** Recent simulation events, newest last, capped (see HISTORY_LIMIT). */
  history: SimEvent[];
  log: { time: number; entryId: number; text: string }[];
  /** Log bookkeeping: when each entry last fired, and how long conditions have held. */
  narrator?: { fired: Record<number, number>; since: Record<string, number> };
  telemetry: { time: number; kind: string; data: Record<string, unknown> }[];
  /** The changing galaxy: derelicts and each system's seeded timeline (applied up to `next`). */
  galaxy: { derelicts: Derelict[]; changes: GalaxyChange[]; next: number };
  /** What each replicant knows about each star, keyed by replicant id then system id. */
  knowledge: Record<string, Record<string, StarKnowledge>>;
}

const BODY_TEMPLATES: { name: string; type: BodyType; distance: Distance }[] = [
  { name: 'Inner II', type: 'rocky', distance: 'near' },
  { name: 'Inner III', type: 'rocky', distance: 'near' },
  { name: 'Belt', type: 'belt', distance: 'mid' },
  { name: 'Giant', type: 'gas', distance: 'far' },
  { name: 'Icy moon', type: 'icy', distance: 'far' },
  { name: 'Far dwarf', type: 'dwarf', distance: 'veryFar' },
];

export function newGame(seed: number, nowReal: number, start: StartKind = 'poc1'): GameState {
  let rng = seed >>> 0;
  const roll = (): number => {
    const [v, n] = nextRandom(rng);
    rng = n;
    return v;
  };

  const bodies: Body[] = BODY_TEMPLATES.map((t, i) => ({
    id: `b${i + 1}`,
    name: t.name,
    type: t.type,
    distance: t.distance,
    scanLevel: 0,
    // Deposit sizes vary +/-25% by seed; tuned later by the pacing script.
    deposits: {
      metals: Math.round(5000 * (0.75 + roll() * 0.5)),
      volatiles: Math.round(4000 * (0.75 + roll() * 0.5)),
      rare: Math.round(300 * (0.75 + roll() * 0.5)),
    },
  }));

  const drones: Drone[] = Array.from({ length: START.generalDrones }, (_, i) => ({
    id: `d${i + 1}`,
    ownerId: 'r1',
    systemId: 's1',
    kind: 'general',
    operationId: null,
    directive: 'moveWhenDepleted',
    state: 'idle',
  }));

  const home: StarSystem = { id: 's1', name: 'Home system', stockpile: { ...START.stock }, bodies, x: 0, y: 0, starType: 'yellow' };
  const galaxy = generateGalaxy(seed);

  const state: GameState = {
    version: SAVE_VERSION,
    start,
    seed,
    rngState: rng,
    clock: { startedAtReal: nowReal, simTimeMs: 0, lastSeenReal: nowReal },
    settings: { directivesOn: true, framejackingOn: true },
    replicants: [
      {
        id: 'r1',
        name: 'Replicant-1',
        systemId: 's1',
        location: 'b1',
        components: { reactor: 1, droneBay: 1, fabricator: 1, sensors: 1, cargo: 1, computer: 1, drive: 1 },
        framejackCharge: START.framejackCharge,
        copyStage: 0,
        transit: null,
        hold: { metals: 0, volatiles: 0, rare: 0 },
      },
    ],
    systems: [home, ...galaxy.systems],
    operations: [],
    drones,
    jobs: [],
    nextId: 100,
    stats: { lostToCap: { metals: 0, volatiles: 0, rare: 0 }, droneHours: { working: 0, idle: 0 } },
    framejack: null,
    history: [],
    log: [],
    telemetry: [],
    galaxy: { derelicts: galaxy.derelicts, changes: galaxy.changes, next: 0 },
    knowledge: { r1: {} },
  };
  // History before the game starts: apply every change dated at or before time 0.
  applyDueChanges(state);
  if (start === 'poc2') developHome(state);
  return state;
}

/**
 * POC 2 start: the home system is already developed, so testing begins at its edge.
 * Three operations with reactors, Fabricator 2, Sensors 2, Cargo 2, four drones and a stockpile.
 */
function developHome(state: GameState): void {
  const r = state.replicants[0]!;
  const home = state.systems[0]!;
  r.components = { ...r.components, fabricator: 2, sensors: 2, cargo: 2, droneBay: 2 };
  r.framejackCharge = COMPONENTS.computer.framejackCap[0];
  home.stockpile = { ...POC2_START.stock };
  for (const b of home.bodies) b.scanLevel = b.type === 'belt' || b.type === 'dwarf' ? 2 : 1;
  const sites = ['b1', 'b5', 'b3']; // Inner II (metals), Icy moon (volatiles), Belt (metals, rare)
  state.operations = sites.map((bodyId, i) => ({ id: `op${i + 1}`, systemId: 's1', bodyId, slots: 2, reactors: 1 }));
  state.drones = ['op1', 'op2', 'op3', 'op3'].map((operationId, i) => ({
    id: `d${i + 1}`, ownerId: r.id, systemId: 's1', kind: 'general', operationId, directive: 'moveWhenDepleted', state: 'mining',
  }));
  // Old observations: a sky survey from home, finished just as the game begins.
  skySurvey(state, r);
}

