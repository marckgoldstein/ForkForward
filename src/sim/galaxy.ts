import { BodyType, DRIVE, GALAXY, Resource, SURVEY, YEAR_MS } from './config';
import { nextRandom } from './rng';
import { bodyClass, defaultBodyNames, nameOf, starDesignation } from './names';
import type { Body, Distance, GameState, Replicant, StarSystem } from './state';

// POC 2: the local stars, their seeded timelines of change, and light-delayed knowledge.

export type StarType = 'red dwarf' | 'orange' | 'yellow' | 'white' | 'white dwarf' | 'binary';

export interface Derelict {
  id: string;
  systemId: string;
  appearsAt: number;
  /** When someone (or something) planned to take it; it is not taken while a replicant is in the system. */
  plannedTakenAt: number | null;
  /** When it actually stopped being there, and why. */
  goneAt: number | null;
  goneBy: 'taken' | 'salvaged' | null;
  metals: number;
  rare: number;
  /** The POC goal: placed to appear early and stay long. */
  goal?: boolean;
}

export type GalaxyChange = { time: number; systemId: string } & (
  | { kind: 'derelictAppears'; derelictId: string }
  | { kind: 'derelictTaken'; derelictId: string }
  | { kind: 'beltStripped'; bodyId: string }
  | { kind: 'flare'; bodyId: string }
);

/** What an observer can see of a star: the same shape for sky data and for a visit. */
export interface StarSnapshot {
  starType: StarType;
  bodyCount: number;
  derelict: boolean;
  /** Ids of stripped belts and scorched bodies. */
  stripped: string[];
  scorched: string[];
}

export interface StarKnowledge {
  level: 'sky' | 'visited';
  /** Sim time this picture was true (when the light left, or when the ship left). */
  asOf: number;
  /** Sim time the knowledge was recorded. */
  observedAt: number;
  data: StarSnapshot;
}

// ---------- generation ----------

const STAR_TYPES: [StarType, number][] = [['red dwarf', 40], ['orange', 20], ['yellow', 15], ['white', 10], ['white dwarf', 8], ['binary', 7]];
const BANDS: Distance[] = ['near', 'near', 'mid', 'mid', 'far', 'far', 'veryFar'];
const BODY_WEIGHTS: [BodyType, number][] = [['rocky', 35], ['belt', 15], ['gas', 20], ['icy', 18], ['dwarf', 12]];

type Rng = () => number;
function makeRng(seed: number): Rng {
  let st = seed >>> 0;
  return () => {
    const [v, n] = nextRandom(st);
    st = n;
    return v;
  };
}
function pick<T>(rng: Rng, weighted: [T, number][]): T {
  const total = weighted.reduce((n, [, w]) => n + w, 0);
  let x = rng() * total;
  for (const [v, w] of weighted) if ((x -= w) < 0) return v;
  return weighted[weighted.length - 1]![0];
}

export function distanceLy(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Seeded stars (systems s2..sN), derelicts and the timeline of changes. Uses its own random
 * stream so the home system stays exactly as in POC 1 for a given seed.
 */
export function generateGalaxy(seed: number): { systems: StarSystem[]; derelicts: Derelict[]; changes: GalaxyChange[] } {
  const rng = makeRng((seed ^ 0x9e3779b9) >>> 0);
  const placed: { x: number; y: number }[] = [{ x: 0, y: 0 }];
  const names = new Set<string>();
  const systems: StarSystem[] = [];
  for (let i = 0; systems.length < GALAXY.stars - 1 && i < 10_000; i++) {
    // The first three stars sit 3.5 to 6 ly out, so there is always a reachable first trip.
    const near = systems.length < 3;
    const r = near ? 3.5 + rng() * 2.5 : GALAXY.radiusLy * Math.sqrt(rng());
    const a = rng() * Math.PI * 2;
    const p = { x: Math.round(r * Math.cos(a) * 10) / 10, y: Math.round(r * Math.sin(a) * 10) / 10 };
    if (distanceLy(p, { x: 0, y: 0 }) < 3) continue;
    if (placed.some((q) => distanceLy(p, q) < GALAXY.minSeparationLy)) continue;
    placed.push(p);
    const starType = pick(rng, STAR_TYPES);
    let name = '';
    do name = starDesignation(rng, starType === 'binary'); while (names.has(name));
    names.add(name);
    const id = `s${systems.length + 2}`;
    const count = 2 + Math.floor(rng() * 6);
    const bodies: Body[] = [];
    for (let b = 0; b < count; b++) {
      const type = pick(rng, BODY_WEIGHTS);
      const scale = 0.6 + rng() * 0.8;
      bodies.push({
        id: `${id}b${b + 1}`,
        name: '',
        cls: bodyClass(type, scale),
        type,
        distance: BANDS[b]!,
        scanLevel: 0,
        deposits: { metals: Math.round(5000 * scale), volatiles: Math.round(4000 * scale), rare: Math.round(300 * scale) },
      });
    }
    defaultBodyNames(name, bodies).forEach((n, i) => (bodies[i]!.name = n));
    systems.push({ id, name, x: p.x, y: p.y, starType, bodies, stockpile: { metals: 0, volatiles: 0, rare: 0 } });
  }

  const derelicts: Derelict[] = [];
  const changes: GalaxyChange[] = [];
  const addDerelict = (sys: StarSystem, appearsAt: number, plannedTakenAt: number | null, goal = false) => {
    const d: Derelict = {
      id: `dr${derelicts.length + 1}`, systemId: sys.id, appearsAt, plannedTakenAt, goneAt: null, goneBy: null,
      metals: Math.round(200 + rng() * 400), rare: Math.round(20 + rng() * 60), ...(goal ? { goal } : {}),
    };
    derelicts.push(d);
    changes.push({ time: appearsAt, systemId: sys.id, kind: 'derelictAppears', derelictId: d.id });
    if (plannedTakenAt !== null) changes.push({ time: plannedTakenAt, systemId: sys.id, kind: 'derelictTaken', derelictId: d.id });
    return d;
  };

  // The goal derelict: 8 to 13.5 ly out (inside Sensors 2 range), visible from home at the start,
  // and planned to be taken some decades after a prompt player could get there at 0.25c.
  const [lo, hi] = GALAXY.goalDistanceLy;
  const candidates = systems.filter((s) => { const d = distanceLy(s, { x: 0, y: 0 }); return d >= lo && d <= hi; });
  const goalSys = candidates[Math.floor(rng() * candidates.length)] ?? systems[systems.length - 1]!;
  const gd = distanceLy(goalSys, { x: 0, y: 0 });
  addDerelict(goalSys, -(gd + 10 + rng() * 20) * YEAR_MS, (gd / DRIVE.speedC[1] + 20 + rng() * 20) * YEAR_MS, true);

  for (const sys of systems) {
    let open = sys.id === goalSys.id ? derelicts[0]!.plannedTakenAt! : -Infinity; // time the current derelict is gone
    const stripped = new Set<string>();
    const scorched = new Set<string>();
    for (let year = GALAXY.fromYear; year < GALAXY.toYear; year += 10) {
      if (rng() >= GALAXY.changePerDecade) continue;
      const time = (year + rng() * 10) * YEAR_MS;
      const options: string[] = [];
      if (time > open && rng() < 0.4) options.push('derelict'); // derelicts are rarer than other changes
      if (sys.bodies.some((b) => b.type === 'belt' && !stripped.has(b.id))) options.push('strip');
      if (sys.bodies.some((b) => (b.type === 'rocky' || b.type === 'dwarf') && !scorched.has(b.id))) options.push('flare');
      if (!options.length) continue;
      const kind = options[Math.floor(rng() * options.length)]!;
      if (kind === 'derelict') {
        const taken = rng() < 0.6 ? time + (20 + rng() * 60) * YEAR_MS : null;
        addDerelict(sys, time, taken);
        open = taken ?? Infinity;
      } else {
        const pool = sys.bodies.filter((b) => (kind === 'strip' ? b.type === 'belt' && !stripped.has(b.id) : (b.type === 'rocky' || b.type === 'dwarf') && !scorched.has(b.id)));
        const b = pool[Math.floor(rng() * pool.length)]!;
        (kind === 'strip' ? stripped : scorched).add(b.id);
        changes.push({ time, systemId: sys.id, kind: kind === 'strip' ? 'beltStripped' : 'flare', bodyId: b.id });
      }
    }
  }
  changes.sort((a, b) => a.time - b.time);
  return { systems, derelicts, changes };
}

// ---------- the timeline ----------

function sysOf(state: GameState, id: string): StarSystem {
  return state.systems.find((s) => s.id === id)!;
}

/** Is a replicant parked in this system (not in transit)? */
export function occupied(state: GameState, systemId: string): boolean {
  return state.replicants.some((r) => !r.transit && r.systemId === systemId);
}

/** Sim time of the next change still to apply (Infinity if none). */
export function nextChangeTime(state: GameState): number {
  return state.galaxy.changes[state.galaxy.next]?.time ?? Infinity;
}

/** Apply every change dated at or before now. Takings and strip-mining don't happen under a replicant's nose. */
export function applyDueChanges(state: GameState): void {
  const g = state.galaxy;
  while (g.next < g.changes.length && g.changes[g.next]!.time <= state.clock.simTimeMs) {
    const c = g.changes[g.next++]!;
    const sys = sysOf(state, c.systemId);
    switch (c.kind) {
      case 'derelictAppears': break; // visibility comes from appearsAt
      case 'derelictTaken': {
        const d = g.derelicts.find((x) => x.id === c.derelictId)!;
        if (d.goneAt === null && !occupied(state, c.systemId)) { d.goneAt = c.time; d.goneBy = 'taken'; }
        break;
      }
      case 'beltStripped': {
        const b = sys.bodies.find((x) => x.id === c.bodyId)!;
        if (!occupied(state, c.systemId)) {
          b.strippedAt = c.time;
          for (const res of ['metals', 'rare'] as Resource[]) b.deposits[res] = Math.round(b.deposits[res] * 0.1);
        }
        break;
      }
      case 'flare': {
        const b = sys.bodies.find((x) => x.id === c.bodyId)!;
        b.scorchedAt = c.time;
        // A flare burns what an operation there has stored, unless a drone owner there has Flare shielding.
        for (const op of state.operations.filter((o) => o.bodyId === b.id)) {
          const shielded = state.drones.some((d) => d.operationId === op.id && state.replicants.some((r) => r.id === d.ownerId && (r.techs ?? []).includes('flareShielding')));
          if (!shielded) op.store = { metals: 0, volatiles: 0, rare: 0 };
        }
        break;
      }
    }
  }
}

/** The derelict actually present in a system now, if any. */
export function presentDerelict(state: GameState, systemId: string): Derelict | undefined {
  const t = state.clock.simTimeMs;
  return state.galaxy.derelicts.find((d) => d.systemId === systemId && d.appearsAt <= t && d.goneAt === null);
}

/** What the system looked like at sim time `t` (t is never later than now). */
export function snapshotAt(state: GameState, systemId: string, t: number): StarSnapshot {
  const sys = sysOf(state, systemId);
  return {
    starType: sys.starType,
    bodyCount: sys.bodies.length,
    derelict: state.galaxy.derelicts.some((d) => d.systemId === systemId && d.appearsAt <= t && (d.goneAt === null || d.goneAt > t)),
    stripped: sys.bodies.filter((b) => b.strippedAt !== undefined && b.strippedAt <= t).map((b) => b.id),
    scorched: sys.bodies.filter((b) => b.scorchedAt !== undefined && b.scorchedAt <= t).map((b) => b.id),
  };
}

// ---------- knowledge ----------

/** What replicant `r` knows of a system: live if it is there, otherwise its stored knowledge. */
export function knowledgeOf(state: GameState, r: Replicant, systemId: string): StarKnowledge | null {
  const now = state.clock.simTimeMs;
  if (!r.transit && r.systemId === systemId) return { level: 'visited', asOf: now, observedAt: now, data: snapshotAt(state, systemId, now) };
  return state.knowledge[r.id]?.[systemId] ?? null;
}

/** Store knowledge, but only if it is newer than what is already known. Returns the previous knowledge. */
export function learn(state: GameState, r: Replicant, systemId: string, k: StarKnowledge): StarKnowledge | null {
  const mine = (state.knowledge[r.id] ??= {});
  const old = mine[systemId] ?? null;
  if (!old || k.asOf > old.asOf || (k.asOf === old.asOf && k.level === 'visited')) {
    // A sky look never downgrades a visit's level, only its picture.
    mine[systemId] = old?.level === 'visited' && k.level === 'sky' ? { ...k, level: 'visited' } : k;
  }
  return old;
}

/** Plain-language differences between an old picture and a newer one. */
export function differences(old: StarSnapshot, now: StarSnapshot, nameOf: (id: string) => string = (id) => id): string[] {
  const out: string[] = [];
  if (old.derelict && !now.derelict) out.push('the derelict is gone');
  if (!old.derelict && now.derelict) out.push('there is a derelict signal that was not there before');
  for (const b of now.stripped) if (!old.stripped.includes(b)) out.push(`${nameOf(b)} has been strip-mined`);
  for (const b of now.scorched) if (!old.scorched.includes(b)) out.push(`${nameOf(b)} has been scorched by a flare`);
  return out;
}

export function surveyRange(r: Replicant): number {
  return (SURVEY.rangeLy[r.components.sensors - 1] ?? SURVEY.rangeLy[0]) + ((r.techs ?? []).includes('longBaseline') ? 6 : 0);
}

/** Observe every star in sensor range from the replicant's current system, as it was when its light left. */
export function skySurvey(state: GameState, r: Replicant): { observed: number; changes: { systemId: string; ageYears: number; notes: string[] }[] } {
  const now = state.clock.simTimeMs;
  const here = sysOf(state, r.systemId);
  const range = surveyRange(r);
  const changes: { systemId: string; ageYears: number; notes: string[] }[] = [];
  let observed = 0;
  for (const sys of state.systems) {
    if (sys.id === here.id) continue;
    const d = distanceLy(here, sys);
    if (d > range) continue;
    observed++;
    const asOf = now - d * YEAR_MS;
    const old = learn(state, r, sys.id, { level: 'sky', asOf, observedAt: now, data: snapshotAt(state, sys.id, asOf) });
    if (old && asOf > old.asOf) {
      const notes = differences(old.data, snapshotAt(state, sys.id, asOf), (id) => nameOf(state, id, r.id));
      if (notes.length) changes.push({ systemId: sys.id, ageYears: d, notes });
    }
  }
  return { observed, changes };
}

export function tripTimeMs(r: Replicant, ly: number): number {
  const speed = (DRIVE.speedC[r.components.drive - 1] ?? 0) * ((r.techs ?? []).includes('tenGDrive') ? 1.5 : 1);
  return speed > 0 ? (ly / speed) * YEAR_MS : Infinity;
}

export function fuelFor(ly: number, r?: Replicant): number {
  return Math.ceil(ly * DRIVE.fuelPerLy * (r && (r.techs ?? []).includes('efficientDrive') ? 0.7 : 1));
}

/** Where the ship is on the map now (interpolated while in transit). */
export function shipPosition(state: GameState, r: Replicant): { x: number; y: number } {
  if (!r.transit) return sysOf(state, r.systemId);
  const a = sysOf(state, r.transit.fromSystemId);
  const b = sysOf(state, r.transit.toSystemId);
  const f = Math.min(1, Math.max(0, (state.clock.simTimeMs - r.transit.departAt) / (r.transit.arriveAt - r.transit.departAt)));
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}
