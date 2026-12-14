import { describe, expect, it } from 'vitest';
import { DRIVE, YEAR_MS } from './config';
import { apply } from './commands';
import { distanceLy, fuelFor, knowledgeOf, skySurvey, snapshotAt, surveyRange } from './galaxy';
import { advance, cargoCap } from './sim';
import { GameState, newGame } from './state';
import { formatAge } from './clock';

const R = 'r1';
const ship = (s: GameState) => s.replicants[0]!;
const home = (s: GameState) => s.systems[0]!;
const ok = (s: GameState, cmd: Parameters<typeof apply>[1]) => {
  const res = apply(s, cmd);
  if (!res.ok) throw new Error(res.error);
};

/** A POC 2 game with Drive 2 already fitted. */
function ready(seed = 7): GameState {
  const s = newGame(seed, 0, 'poc2');
  ship(s).components.drive = 2;
  return s;
}
const nearest = (s: GameState) => s.systems.slice(1).sort((a, b) => distanceLy(home(s), a) - distanceLy(home(s), b))[0]!;

describe('POC 2 galaxy', () => {
  it('makes the same galaxy and timeline from the same seed, and a different one from another', () => {
    const a = newGame(99, 0, 'poc2');
    const b = newGame(99, 0, 'poc2');
    expect(a.systems).toEqual(b.systems);
    expect(a.galaxy).toEqual(b.galaxy);
    expect(a.knowledge).toEqual(b.knowledge);
    expect(newGame(100, 0, 'poc2').systems.map((x) => [x.x, x.y])).not.toEqual(a.systems.map((x) => [x.x, x.y]));
  });

  it('keeps the POC 1 home system unchanged by the galaxy', () => {
    const s = newGame(4471, 0);
    expect(s.systems).toHaveLength(40);
    expect(home(s).bodies.map((b) => b.id)).toEqual(['b1', 'b2', 'b3', 'b4', 'b5', 'b6']);
    for (const sys of s.systems.slice(1)) {
      expect(distanceLy(home(s), sys)).toBeLessThanOrEqual(20.01);
      expect(sys.bodies.length).toBeGreaterThanOrEqual(2);
      expect(sys.bodies.length).toBeLessThanOrEqual(7);
    }
  });

  it('places a goal derelict 8 to 15 ly out that is visible in the starting sky data', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const s = newGame(seed, 0, 'poc2');
      const goal = s.galaxy.derelicts.find((d) => d.goal)!;
      const sys = s.systems.find((x) => x.id === goal.systemId)!;
      const ly = distanceLy(home(s), sys);
      expect(ly).toBeGreaterThanOrEqual(8);
      expect(ly).toBeLessThanOrEqual(15);
      expect(knowledgeOf(s, ship(s), sys.id)?.data.derelict).toBe(true);
    }
  });

  it('starts POC 2 with a developed home: three powered operations and four drones', () => {
    const s = newGame(5, 0, 'poc2');
    advance(s, 1);
    expect(s.operations).toHaveLength(3);
    expect(s.drones).toHaveLength(4);
    expect(s.drones.every((d) => d.state === 'mining')).toBe(true);
    expect(ship(s).components).toMatchObject({ fabricator: 2, sensors: 2, cargo: 2 });
  });
});

describe('light-delayed observation', () => {
  it('records each star as it was when its light left, and its age shows that', () => {
    const s = ready();
    s.clock.simTimeMs = 50 * YEAR_MS;
    skySurvey(s, ship(s));
    for (const sys of s.systems.slice(1)) {
      const ly = distanceLy(home(s), sys);
      const k = s.knowledge[R]![sys.id];
      if (ly > surveyRange(ship(s))) continue;
      expect(k!.asOf).toBeCloseTo(s.clock.simTimeMs - ly * YEAR_MS, 3);
      expect(formatAge(k!.asOf, s.clock.simTimeMs)).toContain(`(${Math.round(ly)} year`);
    }
  });

  it('a change is invisible until its light arrives, and stays visible after it is gone until newer light arrives', () => {
    const s = ready();
    const sys = nearest(s);
    const ly = distanceLy(home(s), sys);
    // A derelict appears at year 100 and is taken at year 110.
    s.galaxy.derelicts.push({ id: 'dx', systemId: sys.id, appearsAt: 100 * YEAR_MS, plannedTakenAt: null, goneAt: 110 * YEAR_MS, goneBy: 'taken', metals: 300, rare: 30 });
    s.galaxy.derelicts = s.galaxy.derelicts.filter((d) => d.systemId !== sys.id || d.id === 'dx');
    const seenAt = (years: number) => { s.clock.simTimeMs = years * YEAR_MS; skySurvey(s, ship(s)); return s.knowledge[R]![sys.id]!.data.derelict; };
    expect(seenAt(100 + ly - 0.5)).toBe(false); // it exists, but its light hasn't arrived
    expect(seenAt(100 + ly + 0.5)).toBe(true);
    expect(seenAt(110 + ly - 0.5)).toBe(true); // gone, but we still see the old light
    expect(seenAt(110 + ly + 0.5)).toBe(false);
    expect(snapshotAt(s, sys.id, 105 * YEAR_MS).derelict).toBe(true);
  });
});

describe('interstellar trips', () => {
  it('take distance / speed, cost fuel up front, carry cargo, and leave unpowered operations stopped', () => {
    const s = ready();
    const to = nearest(s);
    const ly = distanceLy(home(s), to);
    // An extra operation with no reactor at the ship's body: it runs on ship power only.
    s.operations[0]!.reactors = 0;
    advance(s, 1);
    expect(s.drones.find((d) => d.operationId === 'op1')!.state).toBe('mining');
    const before = { ...home(s).stockpile };
    ok(s, { type: 'jump', replicantId: R, systemId: to.id });
    const fuel = fuelFor(ly);
    expect(fuel).toBe(Math.ceil(ly * DRIVE.fuelPerLy));
    const cap = cargoCap(ship(s));
    expect(ship(s).hold.volatiles).toBe(Math.min(cap, before.volatiles - fuel));
    expect(ship(s).hold.metals).toBe(Math.min(cap, before.metals));
    const job = s.jobs.find((j) => j.payload.kind === 'jump')!;
    expect(job.endsAt - job.startsAt).toBeCloseTo((ly / DRIVE.speedC[1]) * YEAR_MS, 3);
    advance(s, s.clock.simTimeMs + 1000);
    expect(s.drones.find((d) => d.operationId === 'op1')!.state).toBe('unpowered');
    expect(s.drones.find((d) => d.operationId === 'op2')!.state).toBe('mining'); // has a reactor
    const hold = { ...ship(s).hold };
    const events = advance(s, job.endsAt); // what Skip does
    expect(events.some((e) => e.type === 'jump.finished')).toBe(true);
    expect(ship(s).systemId).toBe(to.id);
    expect(ship(s).transit).toBeNull();
    expect(to.stockpile.metals).toBe(hold.metals);
    expect(ship(s).hold.metals).toBe(0);
  });

  it('refuses a trip without Drive 2 or without fuel', () => {
    const s = newGame(3, 0, 'poc2');
    expect(apply(s, { type: 'jump', replicantId: R, systemId: nearest(s).id }).ok).toBe(false);
    ship(s).components.drive = 2;
    home(s).stockpile.volatiles = 1;
    expect(apply(s, { type: 'jump', replicantId: R, systemId: nearest(s).id }).ok).toBe(false);
  });

  it('compares old data with reality on arrival and notes when the derelict was taken', () => {
    const s = ready(11);
    const to = nearest(s);
    s.galaxy.derelicts = s.galaxy.derelicts.filter((d) => d.systemId !== to.id);
    s.galaxy.derelicts.push({ id: 'dy', systemId: to.id, appearsAt: -100 * YEAR_MS, plannedTakenAt: null, goneAt: null, goneBy: null, metals: 300, rare: 30 });
    s.clock.simTimeMs = 60_000; // a minute after the starting survey, so this one is newer
    skySurvey(s, ship(s));
    expect(s.knowledge[R]![to.id]!.data.derelict).toBe(true);
    ok(s, { type: 'jump', replicantId: R, systemId: to.id });
    const job = s.jobs.find((j) => j.payload.kind === 'jump')!;
    // Someone takes it while we are on the way.
    const d = s.galaxy.derelicts.find((x) => x.id === 'dy')!;
    d.goneAt = s.clock.simTimeMs + 1; d.goneBy = 'taken';
    const ev = advance(s, job.endsAt).find((e) => e.type === 'jump.finished');
    expect(ev && ev.type === 'jump.finished' && ev.wrong).toBe(true);
    expect(ev && ev.type === 'jump.finished' && ev.notes.join(' ')).toContain('tool marks');
  });

  it('salvages a derelict into the local stockpile', () => {
    const s = ready(12);
    const to = nearest(s);
    s.galaxy.derelicts = s.galaxy.derelicts.filter((d) => d.systemId !== to.id);
    s.galaxy.derelicts.push({ id: 'dz', systemId: to.id, appearsAt: -10 * YEAR_MS, plannedTakenAt: null, goneAt: null, goneBy: null, metals: 400, rare: 50 });
    ok(s, { type: 'jump', replicantId: R, systemId: to.id });
    advance(s, s.jobs[0]!.endsAt);
    const rare = to.stockpile.rare;
    ok(s, { type: 'salvage', replicantId: R });
    advance(s, s.clock.simTimeMs + 2 * 60 * 60_000);
    expect(to.stockpile.rare).toBe(rare + 50);
    expect(s.galaxy.derelicts.find((x) => x.id === 'dz')!.goneBy).toBe('salvaged');
  });
});
