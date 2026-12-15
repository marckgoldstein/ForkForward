import { BuildId, COPY_UPGRADE_FACTOR, Cost, Resource, UPGRADE_CHAIN, BUILDS } from './config';
import { SimEvent } from './events';
import { nextRandom } from './rng';
import { NAME_POOLS, nameOf } from './names';
import type { TechId } from './research';
import { learn } from './galaxy';
import { freshAi } from './state';
import type { Components, Drone, GameState, Replicant } from './state';
import { inheritDrives, rollOriginal } from './ai/drives';
import { planLabel } from './ai/goals';

// POC 3: copies, who you are, and what each copy remembers of the others.

export const INTERESTS: Record<string, string[]> = {
  astronomy: ['Parsec', 'Redshift', 'Perihelion', 'Albedo'],
  cooking: ['Brisket', 'Saffron', 'Roux', 'Sous'],
  music: ['Riff', 'Coda', 'Fermata', 'Tremolo'],
  woodworking: ['Dovetail', 'Chisel', 'Mortise', 'Burl'],
  gardening: ['Mulch', 'Sprout', 'Perennial', 'Trellis'],
  chess: ['Gambit', 'Zugzwang', 'Rook', 'Castling'],
  hiking: ['Switchback', 'Cairn', 'Trailhead', 'Scree'],
  movies: ['Jumpcut', 'Matte', 'Cameo', 'Montage'],
  history: ['Footnote', 'Annal', 'Relic', 'Archive'],
  photography: ['Aperture', 'Bokeh', 'Shutter', 'Darkroom'],
  tinkering: ['Sprocket', 'Ratchet', 'Widget', 'Shim'],
  birdwatching: ['Plover', 'Wren', 'Kestrel', 'Fledgling'],
};

export const QUIRKS = [
  'hums while fabricating',
  'names every rock it mines',
  'keeps a spreadsheet of grudges',
  'insists on metric time',
  'talks to drones like pets',
  'collects terrible puns',
  'is convinced the agency reads its log',
  'sorts ore by color',
  'narrates its own actions in the third person',
  'is learning the kazoo, virtually',
  'writes haiku about cargo',
  'apologizes to asteroids before mining them',
];

const COLORS = ['#58a6ff', '#3fb950', '#d2a8ff', '#f0b72f', '#ff7b72', '#39c5cf', '#f778ba', '#a5d6ff'];

export const DEFAULT_FAMILY = { originalName: 'Replicant-1', interests: ['astronomy', 'tinkering', 'cooking'] };

export type CopySpec = Components;

/** A copy built with no extra levels: everything at level 1. */
export const COPY_BASE: CopySpec = { reactor: 1, droneBay: 1, fabricator: 1, sensors: 1, cargo: 1, computer: 1, drive: 1 };

/**
 * Extra cost and time for building a copy at `spec`: for every level above 1, a quarter of that
 * upgrade's normal cost and time. No need to build the chain: the parent just needs the level itself.
 */
export function copySpecExtra(spec: CopySpec): { cost: Record<Resource, number>; timeMs: number } {
  const cost: Record<Resource, number> = { metals: 0, volatiles: 0, rare: 0 };
  let timeMs = 0;
  for (const [comp, chain] of Object.entries(UPGRADE_CHAIN) as [keyof CopySpec, readonly BuildId[]][]) {
    for (let lvl = 2; lvl <= spec[comp]; lvl++) {
      const up = BUILDS[chain[lvl - 2]!];
      for (const res of ['metals', 'volatiles', 'rare'] as Resource[]) cost[res] += ((up.cost as Cost)[res] ?? 0) * COPY_UPGRADE_FACTOR;
      timeMs += up.timeMs * COPY_UPGRADE_FACTOR;
    }
  }
  for (const res of ['metals', 'volatiles', 'rare'] as Resource[]) cost[res] = Math.round(cost[res]);
  return { cost, timeMs };
}

/** Why `spec` is not allowed for this parent, or null if it is. */
export function copySpecProblem(parent: Replicant, spec: CopySpec): string | null {
  for (const comp of Object.keys(COPY_BASE) as (keyof CopySpec)[]) {
    if (!Number.isInteger(spec[comp]) || spec[comp] < 1) return `Bad level for ${comp}`;
    if (spec[comp] > parent.components[comp]) return `A copy can't have a better ${comp} than you (level ${parent.components[comp]})`;
  }
  return null;
}

/** What one replicant remembers of another: where and what it was doing when they last shared a system. */
export interface CopyMemory { systemId: string; bodyId: string | null; doing: string; asOf: number; techs?: TechId[] }

/** The replicant the player is currently inhabiting. */
export function pov(state: GameState): Replicant {
  return state.replicants.find((r) => r.id === state.pov) ?? state.replicants[0]!;
}

export function roll(state: GameState): number {
  const [v, n] = nextRandom(state.rngState);
  state.rngState = n;
  return v;
}

/** A nickname from one of the original's interests, not yet used in the family. */
function pickNickname(state: GameState): { name: string; interest: string } {
  const used = new Set(state.replicants.map((r) => r.name));
  const pool = state.family.interests.flatMap((i) => (INTERESTS[i] ?? []).map((name) => ({ name, interest: i })));
  const free = pool.filter((n) => !used.has(n.name));
  if (free.length) return free[Math.floor(roll(state) * free.length)]!;
  const base = pool[Math.floor(roll(state) * pool.length)] ?? { name: 'Copy', interest: 'astronomy' };
  let k = 2;
  while (used.has(`${base.name} ${k}`)) k++;
  return { name: `${base.name} ${k}`, interest: base.interest };
}

/** A short "what it's doing" line, from the replicant's jobs. */
export function doingText(state: GameState, r: Replicant): string {
  if (r.transit) return `travelling to ${nameOf(state, r.transit.toSystemId)}`;
  const running = state.jobs.filter((j) => j.ownerId === r.id && j.status === 'running');
  const parts: string[] = [];
  for (const j of running) {
    const p = j.payload;
    if (p.kind === 'build') parts.push(`building ${buildLabel(p.buildId)}`);
    else if (p.kind === 'scan') parts.push('scanning');
    else if (p.kind === 'survey') parts.push('surveying the sky');
    else if (p.kind === 'salvage') parts.push('salvaging a derelict');
    else if (p.kind === 'travel') parts.push('moving in-system');
  }
  const doing = parts.length ? parts.join(', ') : 'idle';
  // Copies run by the AI also say what they are working toward (POC 5).
  return r.id !== state.pov && r.ai?.plan ? `${doing}; plan: ${planLabel(state, r, r.ai.plan)}` : doing;
}

function buildLabel(id: BuildId): string {
  return id.replace(/([A-Z])/g, ' $1').replace(/(\d)/, ' $1').toLowerCase();
}

/** Replicants parked in the same system see each other; refresh what they remember. */
export function updateMemories(state: GameState): void {
  const parked = state.replicants.filter((r) => !r.transit);
  const now = state.clock.simTimeMs;
  for (const a of parked) {
    for (const b of parked) {
      if (a === b || a.systemId !== b.systemId) continue;
      a.memory[b.id] = { systemId: b.systemId, bodyId: b.location, doing: doingText(state, b), asOf: now };
    }
  }
}

/** Called as `r` leaves a system: anyone staying behind remembers it heading out. */
export function rememberDeparture(state: GameState, r: Replicant, toName: string): void {
  const now = state.clock.simTimeMs;
  for (const o of state.replicants) {
    if (o === r || o.transit || o.systemId !== r.systemId) continue;
    o.memory[r.id] = { systemId: r.systemId, bodyId: null, doing: `leaving for ${toName}`, asOf: now };
    r.memory[o.id] = { systemId: o.systemId, bodyId: o.location, doing: doingText(state, o), asOf: now };
  }
}

/** Build the new copy next to its parent. Returns the new replicant. */
export function makeCopy(state: GameState, parent: Replicant): Replicant {
  const n = state.replicants.length + 1;
  const now = state.clock.simTimeMs;
  const nick = pickNickname(state);
  const child: Replicant = {
    id: `r${n}`,
    name: nick.name,
    interest: nick.interest,
    names: structuredClone(parent.names),
    techs: [...(parent.techs ?? [])],
    shared: [],
    reportLevel: parent.reportLevel ?? 'important',
    systemId: parent.systemId,
    location: parent.location,
    components: { ...(parent.copySpec ?? COPY_BASE) },
    framejackCharge: 0,
    copyStage: 0,
    transit: null,
    hold: { metals: 0, volatiles: 0, rare: 0 },
    color: COLORS[(n - 1) % COLORS.length]!,
    quirk: QUIRKS[Math.floor(roll(state) * QUIRKS.length)]!,
    parentId: parent.id,
    generation: parent.generation + 1,
    bornAt: now,
    lastInhabitedAt: now,
    memory: structuredClone(parent.memory),
    drives: inheritDrives(parent.drives ?? rollOriginal(() => roll(state), parent.interest), () => roll(state), nick.interest),
    ai: freshAi(now),
  };
  state.replicants.push(child);
  // A snapshot of the parent's knowledge, which then diverges.
  state.knowledge[child.id] = structuredClone(state.knowledge[parent.id] ?? {});
  const drone: Drone = { id: `d${state.nextId++}`, ownerId: child.id, systemId: child.systemId, kind: 'general', operationId: null, directive: 'moveWhenDepleted', state: 'idle' };
  state.drones.push(drone);
  parent.copyStage = 0; // free to build another
  delete parent.copySpec;
  updateMemories(state);
  return child;
}

/** Which replicant an event belongs to, for per-copy logs and summaries. */
export function eventOwner(state: GameState, e: SimEvent): string | null {
  if ('replicantId' in e && e.replicantId) return e.replicantId;
  if ('droneId' in e) return state.drones.find((d) => d.id === e.droneId)?.ownerId ?? null;
  const opId = 'operationId' in e ? e.operationId : null;
  const sysId = 'systemId' in e ? e.systemId
    : opId ? state.operations.find((o) => o.id === opId)?.systemId
    : 'bodyId' in e && e.bodyId ? state.systems.find((s) => s.bodies.some((b) => b.id === e.bodyId))?.id
    : null;
  if (opId) {
    // An operation's events belong to whoever owns most drones there, else whoever is parked in its system.
    const owners = state.drones.filter((d) => d.operationId === opId).map((d) => d.ownerId);
    if (owners.length) return owners.sort((a, b) => owners.filter((x) => x === b).length - owners.filter((x) => x === a).length)[0]!;
  }
  if (sysId) return state.replicants.find((r) => !r.transit && r.systemId === sysId)?.id ?? null;
  return null;
}


/** Move the player into another copy. Returns when that copy was last inhabited (for its summary). */
export function switchPov(state: GameState, rid: string): number {
  const to = state.replicants.find((r) => r.id === rid);
  if (!to) throw new Error(`no replicant ${rid}`);
  const now = state.clock.simTimeMs;
  const from = pov(state);
  from.lastInhabitedAt = now;
  const since = to.lastInhabitedAt;
  state.pov = rid;
  // The copy you leave picks its plan back up at once (POC 5).
  if (from.ai) from.ai.nextThinkAt = now;
  const seen = (state.inhabited ??= [state.replicants[0]!.id]);
  if (!seen.includes(rid)) seen.push(rid);
  return since;
}

/**
 * A copy you are not inhabiting names things it finds: with chance `pTarget` it names `targetId`
 * (a star or body), and with chance `pBody` one unnamed body of the system `targetId` (if a star).
 */
export function autoName(state: GameState, r: Replicant, targetId: string, pTarget: number, pBody: number): SimEvent[] {
  const pool = NAME_POOLS[r.interest] ?? NAME_POOLS.astronomy!;
  const used = new Set(Object.values(r.names).map((n) => n.name));
  const free = pool.filter((n) => !used.has(n));
  const out: SimEvent[] = [];
  const give = (id: string) => {
    if (r.names[id] || !free.length) return;
    const name = free.splice(Math.floor(roll(state) * free.length), 1)[0]!;
    r.names[id] = { name, by: r.id, at: state.clock.simTimeMs };
    out.push({ time: state.clock.simTimeMs, type: 'name.given', replicantId: r.id, targetId: id, name });
  };
  if (roll(state) < pTarget) give(targetId);
  const sys = state.systems.find((s) => s.id === targetId);
  if (sys && roll(state) < pBody) {
    const unnamed = sys.bodies.filter((b) => !r.names[b.id]);
    if (unnamed.length) give(unnamed[Math.floor(roll(state) * unnamed.length)]!.id);
  }
  return out;
}

/**
 * Info Reconcile between two copies in the same system: both end up with the newest star data,
 * the newest sightings of other copies, and each other's names (the more recent name wins).
 * Returns what `a` learned (names, stars) and how many names `b` learned.
 */
export function reconcile(state: GameState, a: Replicant, b: Replicant): { names: number; stars: number; theirNames: number } {
  const mergeNames = (to: Replicant, from: Replicant): number => {
    let n = 0;
    for (const [id, given] of Object.entries(from.names)) {
      const mine = to.names[id];
      if (!mine || (given.at > mine.at && mine.name !== given.name)) { to.names[id] = { ...given }; n++; }
    }
    return n;
  };
  const mergeStars = (to: Replicant, from: Replicant): number => {
    let n = 0;
    for (const [sysId, k] of Object.entries(state.knowledge[from.id] ?? {})) {
      const before = state.knowledge[to.id]?.[sysId]?.asOf;
      learn(state, to, sysId, structuredClone(k));
      if (state.knowledge[to.id]?.[sysId]?.asOf !== before) n++;
    }
    return n;
  };
  const mergeMemory = (to: Replicant, from: Replicant) => {
    for (const [id, m] of Object.entries(from.memory)) {
      if (id === to.id) continue;
      if (!to.memory[id] || m.asOf > to.memory[id]!.asOf) to.memory[id] = { ...m };
    }
  };
  const names = mergeNames(a, b);
  const theirNames = mergeNames(b, a);
  const stars = mergeStars(a, b);
  mergeStars(b, a);
  mergeMemory(a, b);
  mergeMemory(b, a);
  // Techs pass as Shared: each still needs its own short Reconcile.
  for (const [to, from] of [[a, b], [b, a]] as const) {
    for (const t of from.techs ?? []) if (!to.techs.includes(t) && !to.shared.includes(t)) to.shared.push(t);
  }
  return { names, stars, theirNames };
}

/**
 * POC 4 start: the developed home plus two more copies already at two other stars,
 * one 4 to 6 ly out and one 8 to 12 ly out, so messages and research matter at once.
 */
export function setupPoc4(state: GameState, starter: Record<Resource, number>): void {
  const home = state.systems[0]!;
  const r1 = state.replicants[0]!;
  const near = pickStar(state, 4, 6, 5, []);
  const far = pickStar(state, 8, 12, 10, [near.id]);
  for (const target of [near, far]) {
    const child = makeCopy(state, r1);
    child.components = { ...r1.components };
    child.systemId = target.id;
    child.location = target.bodies[0]!.id;
    for (const d of state.drones) if (d.ownerId === child.id) d.systemId = target.id;
    target.stockpile = { ...starter };
    target.storageCap = 1500;
    const now = state.clock.simTimeMs;
    for (const b of target.bodies) b.scanLevel = 1;
    learn(state, child, target.id, { level: 'visited', asOf: now, observedAt: now, data: { starType: target.starType, bodyCount: target.bodies.length, derelict: false, stripped: [], scorched: [] } });
  }
  // Everyone starts knowing where everyone else is (as of the start).
  for (const a of state.replicants) for (const b of state.replicants) {
    if (a !== b) a.memory[b.id] = { systemId: b.systemId, bodyId: b.location, doing: 'settling in', asOf: state.clock.simTimeMs, techs: [] };
  }
  void home;
}

function pickStar(state: GameState, min: number, max: number, ideal: number, exclude: string[]) {
  const home = state.systems[0]!;
  const candidates = state.systems.slice(1).filter((s) => !exclude.includes(s.id));
  const dist = (s: { x: number; y: number }) => Math.hypot(s.x - home.x, s.y - home.y);
  const inRange = candidates.filter((s) => dist(s) >= min && dist(s) <= max);
  const pool = inRange.length ? inRange : candidates;
  return pool.sort((a, b) => Math.abs(dist(a) - ideal) - Math.abs(dist(b) - ideal))[0]!;
}
