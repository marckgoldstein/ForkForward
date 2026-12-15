import { BodyType, BuildId, COMPONENTS, POC2_START, POC3_START, Resource, START } from './config';
import { CopyMemory, DEFAULT_FAMILY, setupPoc4 } from './family';
import { bodyClass, defaultBodyNames } from './names';
import { applyDueChanges, generateGalaxy, skySurvey, StarKnowledge, Derelict, GalaxyChange, StarType } from './galaxy';
import { SimEvent } from './events';
import { nextRandom } from './rng';
import type { Branch, TechId } from './research';
import { Drives, rollOriginal, inheritDrives } from './ai/drives';

export const SAVE_VERSION = 7;
export const HISTORY_LIMIT = 300;

export type Distance = 'near' | 'mid' | 'far' | 'veryFar';
export type ScanLevel = 0 | 1 | 2;
export type BodyClass = 'Mercurian' | 'terrestrial' | 'super-Earth' | 'Neptunian ice giant' | 'Jovian gas giant' | 'icy moon' | 'ice world' | 'Plutoid dwarf planet' | 'asteroid belt';
/** A name a copy gave (or learned for) a star or body. */
export interface GivenName { name: string; by: string; at: number }

export interface Body {
  id: string;
  name: string;
  type: BodyType;
  distance: Distance;
  deposits: Record<Resource, number>;
  scanLevel: ScanLevel;
  /** Scientific class, from type and size (Jovian gas giant, super-Earth, ...). */
  cls: BodyClass;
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
  /** Copy stages finished: 0 none, 1 hull, 2 systems. */
  copyStage: number;
  /** Component levels chosen for the copy in progress (set when its systems stage is queued). */
  copySpec?: Components;
  /** Set while travelling between stars. */
  transit: { fromSystemId: string; toSystemId: string; departAt: number; arriveAt: number } | null;
  /** What the ship carries between stars. */
  hold: Record<Resource, number>;
  /** POC 3 identity: how the player tells copies apart. */
  color: string;
  quirk: string;
  parentId: string | null;
  generation: number;
  bornAt: number;
  /** Sim time the player last left this copy (for the "since you were last here" summary). */
  lastInhabitedAt: number;
  /** What this copy remembers of each other copy. */
  memory: Record<string, CopyMemory>;
  /** Names this copy uses for stars and bodies (its own, or learned through a Reconcile). */
  names: Record<string, GivenName>;
  /** The original's interest this copy's nickname came from (themes the names it gives). */
  interest: string;
  /** POC 4: techs this copy knows, and shared techs waiting for a Reconcile. */
  techs: TechId[];
  shared: TechId[];
  /** Which events this copy reports to the others automatically. */
  reportLevel: ReportLevel;
  lastReportAt?: number;
  /** POC 5: personality (hidden from other copies) and the AI that runs this copy while you are elsewhere. */
  drives: Drives;
  ai: AiState;
}

/** POC 5 goals a copy can pursue on its own. */
export type GoalKind =
  | 'survey' | 'scan' | 'operation' | 'reactor' | 'expand' | 'drone' | 'upgrade' | 'research'
  | 'reconcile' | 'travel' | 'copy' | 'answer';
export type StandingOrder = 'stay' | 'explore' | 'grow' | 'noCopies' | 'noTravel' | `research:${Branch}`;
export interface AiPlan { goal: GoalKind; target?: string; why: string; startedAt: number; waiting?: string; waitSince?: number; fails: number; viaRequest?: string; issued?: boolean; cleared?: boolean }
export interface AiDecision { at: number; chose: string; top: { goal: string; target?: string; score: number }[]; note?: string }
/** A big move announced to the family, waiting for replies until `until`. */
export interface CheckIn { goal: 'copy' | 'travel'; target?: string; sentAt: number; until: number; replies: { from: string; verdict: 'go' | 'no' }[] }
export interface AiState {
  plan: AiPlan | null;
  /** A second, smaller plan that runs alongside: a different kind of work that doesn't need the ship elsewhere. */
  side?: AiPlan | null;
  nextThinkAt: number;
  order: StandingOrder | null;
  lastBigAt: number;
  log: AiDecision[];
  checkIn: CheckIn | null;
  /** goal|target keys blocked until a sim time (after a failure, or a move the copy talked itself out of). */
  blocked: Record<string, number>;
  /** When this copy last surveyed the sky from each system. */
  surveyed: Record<string, number>;
  done: number;
  failed: number;
  lastThinkAt?: number;
  /** Copy plans dropped in a row for want of resources; at 8 the copy looks for a better star. */
  copyWaits?: number;
  /** Trips dropped in a row while gathering supplies to take along; at 3 the copy leaves with what there is. */
  kitWaits?: number;
}

export function freshAi(now = 0): AiState {
  return { plan: null, nextThinkAt: now, order: null, lastBigAt: -Infinity, log: [], checkIn: null, blocked: {}, surveyed: {}, done: 0, failed: 0 };
}

export type ReportLevel = 'all' | 'important' | 'off';
export type MessageType = 'report' | 'request' | 'research' | 'warning' | 'chatter';
export type RequestKind = 'come' | 'research' | 'sendTech' | 'note' | 'checkin' | 'reply';
export interface Message {
  id: string;
  from: string;
  to: string;
  type: MessageType;
  sentAt: number;
  /** Where the light left from (the sender's position when it was sent). */
  origin: { x: number; y: number };
  /** When the light front reaches the recipient (re-solved while the recipient moves). */
  arriveAt: number;
  deliveredAt?: number;
  read?: boolean;
  /** The recipient's whereabouts the arrival time was solved for (re-solved only when that changes). */
  solvedFor?: string;
  /** A copy's AI has acted on this request or reply. */
  handled?: boolean;
  subject: string;
  text: string;
  /** Report contents, request details, shared techs, warning star. */
  report?: { systemId: string; bodyId: string | null; doing: string; techs: TechId[]; knowledge: Record<string, StarKnowledge>; names: Record<string, GivenName> };
  request?: { kind: RequestKind; systemId?: string; techId?: TechId; goal?: 'copy' | 'travel'; replyTo?: string; verdict?: 'go' | 'no'; answered?: 'go' | 'no' };
  /** An announced trip: shown on the star map once the news reaches you. */
  trip?: { fromSystemId: string; toSystemId: string; arriveAt: number };
  techs?: TechId[];
  systemId?: string;
}

export interface Operation {
  id: string;
  systemId: string;
  bodyId: string;
  slots: number;
  reactors: number;
  /** Mined but not yet collected: a ship orbiting the body collects it, or a drone delivers it when full. */
  store: Record<Resource, number>;
  /** Store full with no ship in the system to deliver to (so the event fires once). */
  waiting?: boolean;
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
  /** null: hand-steered (counts against the Drone bay and mines only with a ship at its body). */
  directive: DroneDirective | null;
  /** awaiting: hand-steered with no ship at its body. delivering: flying the operation's store to a ship. */
  state: 'idle' | 'travelling' | 'mining' | 'unpowered' | 'awaiting' | 'delivering';
}

export type JobPayload =
  | { kind: 'build'; buildId: BuildId; bodyId: string | null; operationId: string | null }
  | { kind: 'scan'; bodyId: string; level: 1 | 2 }
  | { kind: 'travel'; toBodyId: string }
  | { kind: 'droneTravel'; droneId: string; operationId: string }
  | { kind: 'survey' }
  | { kind: 'salvage'; derelictId: string }
  | { kind: 'jump'; fromSystemId: string; toSystemId: string }
  | { kind: 'reconcile'; withId: string }
  | { kind: 'research'; techId: TechId }
  | { kind: 'reconcileTech'; techId: TechId }
  | { kind: 'deliver'; droneId: string; operationId: string; leg: 'out' | 'back'; cargo: Record<Resource, number> };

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

export type StartKind = 'poc1' | 'poc2' | 'poc3' | 'poc4' | 'poc5';
export interface Family { originalName: string; interests: string[] }

export interface GameState {
  version: number;
  start: StartKind;
  /** The copy the player is inhabiting. */
  pov: string;
  /** Every copy the player has inhabited at least once. */
  inhabited?: string[];
  family: Family;
  seed: number;
  rngState: number;
  clock: { startedAtReal: number; simTimeMs: number; lastSeenReal: number };
  settings: { directivesOn: boolean; framejackingOn: boolean; needsFlagsOn?: boolean; animations?: boolean; instantMessages?: boolean; adminTools?: boolean; copyAi?: boolean };
  /** POC 4: every message sent, in flight or delivered (delivered ones are pruned). */
  messages: Message[];
  /** Set once the admin resource cheat sheet was used (to tell test runs from pacing runs). */
  cheatsUsed?: boolean;
  /** POC 4 goal steps reached. */
  goals?: { researched?: boolean; sharedAbroad?: boolean; reconciledShared?: boolean; actedOnMessage?: boolean };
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
  /** Each copy's journal; rid says whose line it is. */
  log: { time: number; entryId: number; text: string; rid: string }[];
  /** Log bookkeeping per copy: when each entry last fired, and how long conditions have held. */
  narrators?: Record<string, { fired: Record<number, number>; since: Record<string, number> }>;
  telemetry: { time: number; kind: string; data: Record<string, unknown> }[];
  /** The changing galaxy: derelicts and each system's seeded timeline (applied up to `next`). */
  galaxy: { derelicts: Derelict[]; changes: GalaxyChange[]; next: number };
  /** What each replicant knows about each star, keyed by replicant id then system id. */
  knowledge: Record<string, Record<string, StarKnowledge>>;
}

const BODY_TEMPLATES: { type: BodyType; distance: Distance }[] = [
  { type: 'rocky', distance: 'near' },
  { type: 'rocky', distance: 'near' },
  { type: 'belt', distance: 'mid' },
  { type: 'gas', distance: 'far' },
  { type: 'icy', distance: 'far' },
  { type: 'dwarf', distance: 'veryFar' },
];
/** The home star's default name (the player can rename it while there). */
export const HOME_STAR = 'Home';

export function newGame(seed: number, nowReal: number, start: StartKind = 'poc1', family: Family = DEFAULT_FAMILY): GameState {
  let rng = seed >>> 0;
  const roll = (): number => {
    const [v, n] = nextRandom(rng);
    rng = n;
    return v;
  };

  const homeNames = defaultBodyNames(HOME_STAR, BODY_TEMPLATES);
  const bodies: Body[] = BODY_TEMPLATES.map((t, i) => ({
    id: `b${i + 1}`,
    name: homeNames[i]!,
    cls: 'terrestrial' as BodyClass,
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

  for (const b of bodies) b.cls = bodyClass(b.type, b.type === 'gas' || b.type === 'icy' ? b.deposits.volatiles / 4000 : b.deposits.metals / 5000);
  const home: StarSystem = { id: 's1', name: HOME_STAR, stockpile: { ...START.stock }, bodies, x: 0, y: 0, starType: 'yellow' };
  const galaxy = generateGalaxy(seed);

  const state: GameState = {
    version: SAVE_VERSION,
    start,
    pov: 'r1',
    inhabited: ['r1'],
    family: { originalName: family.originalName, interests: [...family.interests] },
    seed,
    rngState: rng,
    clock: { startedAtReal: nowReal, simTimeMs: 0, lastSeenReal: nowReal },
    // POC 5: copies act on their own only in the POC 5 start (older starts keep their tested behaviour).
    settings: { directivesOn: true, framejackingOn: true, needsFlagsOn: true, copyAi: start === 'poc5' },
    replicants: [
      {
        id: 'r1',
        name: family.originalName,
        systemId: 's1',
        location: 'b1',
        components: { reactor: 1, droneBay: 1, fabricator: 1, sensors: 1, cargo: 1, computer: 1, drive: 1 },
        framejackCharge: START.framejackCharge,
        copyStage: 0,
        transit: null,
        hold: { metals: 0, volatiles: 0, rare: 0 },
        color: '#58a6ff',
        quirk: 'the original; still reads the manual',
        parentId: null,
        generation: 0,
        bornAt: 0,
        lastInhabitedAt: 0,
        memory: {},
        names: {},
        interest: family.interests[0] ?? 'astronomy',
        techs: [],
        shared: [],
        reportLevel: 'important',
        drives: rollOriginal(roll, family.interests[0] ?? 'astronomy'),
        ai: freshAi(),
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
    messages: [],
    galaxy: { derelicts: galaxy.derelicts, changes: galaxy.changes, next: 0 },
    knowledge: { r1: {} },
  };
  // History before the game starts: apply every change dated at or before time 0.
  applyDueChanges(state);
  if (start === 'poc2' || start === 'poc3' || start === 'poc4' || start === 'poc5') developHome(state);
  if (start === 'poc3' || start === 'poc4' || start === 'poc5') {
    // POC 3: ready to copy right away, and able to send the copy somewhere.
    state.systems[0]!.stockpile = { ...POC3_START.stock };
    state.replicants[0]!.components.drive = 2;
  }
  if (start === 'poc4' || start === 'poc5') {
    setupPoc4(state, { metals: 600, volatiles: 400, rare: 60 });
    state.settings.needsFlagsOn = false; // messages carry that news now (decision 8)
    if (start === 'poc4') state.goals = {};
  }
  return state;
}

/** Bring an older save up to the current version, or return null if it can't be. */
export function migrate(s: GameState): GameState | null {
  if (s.version === 2) {
    const old = s as GameState & { narrator?: { fired: Record<number, number>; since: Record<string, number> } };
    s.pov = 'r1';
    s.inhabited = ['r1'];
    s.settings.needsFlagsOn = true;
    s.family = { ...DEFAULT_FAMILY, originalName: s.replicants[0]!.name };
    for (const r of s.replicants) Object.assign(r, { color: '#58a6ff', quirk: 'the original; still reads the manual', parentId: null, generation: 0, bornAt: 0, lastInhabitedAt: s.clock.simTimeMs, memory: {} });
    for (const l of s.log) l.rid = 'r1';
    s.narrators = { r1: old.narrator ?? { fired: {}, since: {} } };
    delete old.narrator;
    s.version = 3;
  }
  if (s.version === 3) {
    // Names and body classes arrived after this save; keep its old names.
    for (const r of s.replicants) { r.names ??= {}; r.interest ??= s.family.interests[0] ?? 'astronomy'; }
    for (const sys of s.systems) for (const b of sys.bodies) b.cls ??= bodyClass(b.type, 1);
    s.version = 4;
  }
  if (s.version === 4) {
    // Operations now hold what they mine until it is collected.
    for (const op of s.operations) op.store ??= { metals: 0, volatiles: 0, rare: 0 };
    s.version = 5;
  }
  if (s.version === 5) {
    // POC 4: messages and per-copy research.
    s.messages ??= [];
    for (const r of s.replicants) { r.techs ??= []; r.shared ??= []; r.reportLevel ??= 'important'; }
    s.version = 6;
  }
  if (s.version === 6) {
    // POC 5: drives and the copy AI. Existing copies roll drives from their nickname interest.
    let seed = (s.rngState ^ 0x5bd1e995) >>> 0;
    const roll = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
    for (const r of s.replicants) {
      const parent = s.replicants.find((x) => x.id === r.parentId);
      r.drives ??= parent?.drives ? inheritDrives(parent.drives, roll, r.interest) : rollOriginal(roll, r.interest);
      r.ai ??= freshAi(s.clock.simTimeMs);
    }
    s.settings.copyAi ??= false; // an older game keeps passive copies until the setting is switched on
    s.version = 7;
  }
  return s.version === SAVE_VERSION ? s : null;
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
  state.operations = sites.map((bodyId, i) => ({ id: `op${i + 1}`, systemId: 's1', bodyId, slots: 2, reactors: 1, store: { metals: 0, volatiles: 0, rare: 0 } }));
  state.drones = ['op1', 'op2', 'op3', 'op3'].map((operationId, i) => ({
    id: `d${i + 1}`, ownerId: r.id, systemId: 's1', kind: 'general', operationId, directive: 'moveWhenDepleted', state: 'mining',
  }));
  // Old observations: a sky survey from home, finished just as the game begins.
  skySurvey(state, r);
}

