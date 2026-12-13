import { BUILDS, BuildId, MIN, Resource } from './config';
import { apply } from './commands';
import { SimEvent } from './events';
import { RESOURCES, advance, cargoCap, maxDrones, system } from './sim';
import { Body, GameState, newGame } from './state';

/**
 * A simple player for pacing checks: it checks in on a schedule, spends a few minutes
 * making sensible choices, then leaves. It is not optimal; it is meant to resemble a
 * casual player who reads the bridge and buys the most useful thing they can afford.
 */

const R = 'r1';
const HOUR = 60 * MIN;
const COPY: BuildId[] = ['copyHull', 'copySystems', 'copyImprint'];

/** Builds the bot wants, in priority order. Each is tried until one is affordable and valid. */
const WISHLIST: BuildId[] = [
  'operation', 'standaloneReactor', 'fabricator2', 'generalDrone', 'cargo2', 'sensors2',
  'droneBay2', 'extractorDrone', 'reactor2',
];

export interface Milestone { label: string; hours: number }
export interface BotResult { milestones: Milestone[]; finishedHours: number | null; checkIns: number; lost: Record<Resource, number> }

const PRODUCES: Record<Body['type'], Resource[]> = {
  rocky: ['metals'], belt: ['metals', 'rare'], gas: ['volatiles'], icy: ['volatiles'], dwarf: ['rare', 'metals', 'volatiles'],
};

/** What the bot still needs for its next big goal (the copy stages and fabricator 2). */
function shortfall(s: GameState): Record<Resource, number> {
  const r = s.replicants[0]!;
  const stock = system(s, r.systemId).stockpile;
  const goals: BuildId[] = [];
  if (r.components.fabricator < 2) goals.push('fabricator2');
  goals.push(...COPY.slice(r.copyStage));
  const need: Record<Resource, number> = { metals: 0, volatiles: 0, rare: 0 };
  for (const g of goals.slice(0, 2)) for (const res of RESOURCES) need[res] += BUILDS[g].cost[res as keyof (typeof BUILDS)[typeof g]['cost']] ?? 0;
  for (const res of RESOURCES) need[res] = Math.max(0, need[res] - stock[res]);
  return need;
}

/** Resources currently flowing from powered operations. */
function flowing(s: GameState): Set<Resource> {
  const out = new Set<Resource>();
  const sys = s.systems[0]!;
  for (const op of s.operations) {
    if (!s.drones.some((d) => d.operationId === op.id && d.state === 'mining')) continue;
    const b = sys.bodies.find((x) => x.id === op.bodyId)!;
    for (const res of PRODUCES[b.type]) if (res !== 'rare' || b.scanLevel >= 2) out.add(res);
  }
  return out;
}

function bestBodyFor(s: GameState, res: Resource): Body | undefined {
  const sys = s.systems[0]!;
  const order: Record<Resource, Body['type'][]> = { metals: ['rocky', 'belt'], volatiles: ['icy', 'gas'], rare: ['dwarf', 'belt'] };
  for (const t of order[res]) {
    const b = sys.bodies.find((x) => x.type === t && x.deposits[res] > 0);
    if (b) return b;
  }
  return undefined;
}

export function act(s: GameState): boolean {
  const r = s.replicants[0]!;
  const sys = s.systems[0]!;
  const here = r.location ? sys.bodies.find((b) => b.id === r.location) : undefined;
  const opHere = here ? s.operations.find((o) => o.bodyId === here.id) : undefined;
  const jobs = s.jobs.filter((j) => j.ownerId === R);
  const try_ = (c: Parameters<typeof apply>[1]) => apply(s, c).ok;

  // Idle drones, and drones stuck at unpowered operations, go to the operation here if it has room.
  for (const d of s.drones.filter((x) => x.state === 'idle' || (x.state === 'unpowered' && x.operationId !== opHere?.id))) {
    if (opHere && try_({ type: 'assignDrone', droneId: d.id, operationId: opHere.id })) return true;
  }
  // An empty operation here borrows a drone from an operation that has two or more.
  if (opHere && !s.drones.some((d) => d.operationId === opHere.id)) {
    const donor = s.operations.find((o) => o.id !== opHere.id && s.drones.filter((d) => d.operationId === o.id).length >= 2);
    const d = donor && s.drones.find((x) => x.operationId === donor.id);
    if (d && try_({ type: 'assignDrone', droneId: d.id, operationId: opHere.id })) return true;
  }
  // Scan where we are.
  if (here && here.scanLevel < 1 && try_({ type: 'scan', replicantId: R, bodyId: here.id, level: 1 })) return true;
  if (here && (here.type === 'belt' || here.type === 'dwarf') && here.scanLevel < 2 && try_({ type: 'scan', replicantId: R, bodyId: here.id, level: 2 })) return true;

  // Keep up to three builds queued, like a player lining up work before leaving.
  if (jobs.filter((j) => j.payload.kind === 'build').length < 3) {
    for (const stage of COPY) if (try_({ type: 'queueBuild', replicantId: R, buildId: stage })) return true;
    const queuedBuilds = jobs.flatMap((j) => (j.payload.kind === 'build' ? [j.payload.buildId] : []));
    for (const b of WISHLIST) {
      if (b === 'standaloneReactor' && !(opHere && opHere.reactors === 0 && !queuedBuilds.includes(b))) continue;
      if (b === 'generalDrone' && s.drones.length >= maxDrones(r)) continue;
      if (b === 'extractorDrone' && !(here && (here.type === 'dwarf' || here.type === 'belt'))) continue;
      if (try_({ type: 'queueBuild', replicantId: R, buildId: b, operationId: opHere?.id })) return true;
    }
  }

  // Travel: go where the most-needed resource is, once this operation can run without us
  // (or it is not producing anything we need).
  if (!r.location || jobs.some((j) => j.payload.kind === 'travel' || j.payload.kind === 'scan')) return false;
  if (jobs.some((j) => j.payload.kind === 'build' && j.payload.buildId === 'operation')) return false;
  const reactorComing = jobs.some((j) => j.payload.kind === 'build' && j.payload.buildId === 'standaloneReactor' && j.payload.operationId === opHere?.id);
  const need = shortfall(s);
  const flow = flowing(s);
  const wanted = RESOURCES.filter((res) => need[res] > 0 && !flow.has(res)).sort((a, b) => need[b] - need[a]);
  const target = wanted.length ? bestBodyFor(s, wanted[0]!) : undefined;
  if (!target || target.id === r.location) return false;
  const selfPowered = !opHere || opHere.reactors > 0 || reactorComing;
  const cap = cargoCap(r);
  const stock = sys.stockpile;
  // Still worth supervising here only while something it makes is needed and the hold has room for it.
  const usefulHere = here && PRODUCES[here.type].some((res) => need[res] > 0 && stock[res] < cap * 0.9);
  if (selfPowered || !usefulHere) return try_({ type: 'travel', replicantId: R, bodyId: target.id });
  return false;
}

const LABELS: Partial<Record<string, string>> = {
  operation: 'First operation', standaloneReactor: 'First standalone reactor', cargo2: 'Cargo hold 2', sensors2: 'Sensors 2',
  fabricator2: 'Fabricator 2', extractorDrone: 'First extractor drone', copyHull: 'Copy hull', copySystems: 'Copy systems',
};

/**
 * Play one run. `checkInHours` lists the hour-of-day times the bot opens the game.
 * Gives up after `maxHours` real hours.
 */
export function playRun(seed: number, checkInHours: number[], maxHours = 120, stayMinutes = 12): BotResult {
  const s = newGame(seed, 0);
  const milestones: Milestone[] = [];
  const seen = new Set<string>();
  const note = (events: SimEvent[]) => {
    for (const e of events) {
      if (e.type === 'build.finished' && LABELS[e.buildId] && !seen.has(e.buildId)) {
        seen.add(e.buildId);
        milestones.push({ label: LABELS[e.buildId]!, hours: e.time / HOUR });
      }
      if (e.type === 'copy.finished') milestones.push({ label: 'First copy', hours: e.time / HOUR });
    }
  };
  let checkIns = 0;
  // Start at 18:00 on day 0, right when the player first opens the game.
  const times: number[] = [0];
  for (let day = 0; day * 24 < maxHours + 24; day++) {
    for (const h of checkInHours) {
      const t = day * 24 + h - 18;
      if (t > 0 && t <= maxHours) times.push(t);
    }
  }
  for (const t of times.sort((a, b) => a - b)) {
    note(advance(s, t * HOUR));
    checkIns++;
    for (let m = 0; m < stayMinutes; m++) {
      for (let i = 0; i < 20 && act(s); i++);
      note(advance(s, t * HOUR + (m + 1) * MIN));
    }
    if (s.replicants[0]!.copyStage >= 3) break;
  }
  const done = milestones.find((m) => m.label === 'First copy');
  return { milestones, finishedHours: done ? done.hours : null, checkIns, lost: s.stats.lostToCap };
}
