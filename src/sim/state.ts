import { BodyType, BuildId, Resource, START } from './config';
import { SimEvent } from './events';
import { nextRandom } from './rng';

export const SAVE_VERSION = 1;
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
}

export interface StarSystem {
  id: string;
  name: string;
  stockpile: Record<Resource, number>;
  bodies: Body[];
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
  kind: 'general' | 'extractor';
  operationId: string | null;
  directive: DroneDirective;
  state: 'idle' | 'travelling' | 'mining' | 'unpowered';
}

export type JobPayload =
  | { kind: 'build'; buildId: BuildId; bodyId: string | null; operationId: string | null }
  | { kind: 'scan'; bodyId: string; level: 1 | 2 }
  | { kind: 'travel'; toBodyId: string }
  | { kind: 'droneTravel'; droneId: string; operationId: string };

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

export interface GameState {
  version: number;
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
}

const BODY_TEMPLATES: { name: string; type: BodyType; distance: Distance }[] = [
  { name: 'Inner II', type: 'rocky', distance: 'near' },
  { name: 'Inner III', type: 'rocky', distance: 'near' },
  { name: 'Belt', type: 'belt', distance: 'mid' },
  { name: 'Giant', type: 'gas', distance: 'far' },
  { name: 'Icy moon', type: 'icy', distance: 'far' },
  { name: 'Far dwarf', type: 'dwarf', distance: 'veryFar' },
];

export function newGame(seed: number, nowReal: number): GameState {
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
    kind: 'general',
    operationId: null,
    directive: 'moveWhenDepleted',
    state: 'idle',
  }));

  return {
    version: SAVE_VERSION,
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
      },
    ],
    systems: [{ id: 's1', name: 'Home system', stockpile: { ...START.stock }, bodies }],
    operations: [],
    drones,
    jobs: [],
    nextId: 100,
    stats: { lostToCap: { metals: 0, volatiles: 0, rare: 0 }, droneHours: { working: 0, idle: 0 } },
    framejack: null,
    history: [],
    log: [],
    telemetry: [],
  };
}

