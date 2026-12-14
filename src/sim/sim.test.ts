import { describe, expect, it } from 'vitest';
import { BUILDS, COMPONENTS, AUTO_RATE, HOUR, MIN, MINING_RATES, START } from './config';

const ROCKY = MINING_RATES.rocky.general.metals;
import { apply, Command } from './commands';
import { advance, catchUp } from './sim';
import { GameState, newGame } from './state';

const R = 'r1';
const ok = (s: GameState, c: Command) => expect(apply(s, c)).toEqual({ ok: true });
const stock = (s: GameState) => s.systems[0]!.stockpile;
const ship = (s: GameState) => s.replicants[0]!;

/** New game with an operation at the start body and drone d1 mining there. */
function withMiningOp(): GameState {
  const s = newGame(4471, 0);
  ok(s, { type: 'queueBuild', replicantId: R, buildId: 'operation' });
  advance(s, 30 * MIN);
  const op = s.operations[0]!;
  ok(s, { type: 'assignDrone', droneId: 'd1', operationId: op.id });
  advance(s, s.clock.simTimeMs + 5 * MIN); // drone travel (near body: 10m / 2)
  return s;
}

describe('operations and mining', () => {
  it('builds an operation where the ship is and pays for it up front', () => {
    const s = newGame(4471, 0);
    ok(s, { type: 'queueBuild', replicantId: R, buildId: 'operation' });
    expect(stock(s)).toMatchObject({ metals: START.stock.metals - BUILDS.operation.cost.metals, volatiles: START.stock.volatiles });
    advance(s, 30 * MIN);
    expect(s.operations).toHaveLength(1);
    expect(s.operations[0]!.bodyId).toBe('b1');
  });

  it('a general drone on a rocky planet mines at the configured rate while the ship powers it', () => {
    const s = withMiningOp();
    expect(s.drones[0]!.state).toBe('mining');
    const before = stock(s).metals;
    advance(s, s.clock.simTimeMs + 2 * HOUR);
    expect(stock(s).metals - before).toBeCloseTo(2 * ROCKY);
  });

  it('stops mining when the ship leaves an operation with no reactor', () => {
    const s = withMiningOp();
    ok(s, { type: 'travel', replicantId: R, bodyId: 'b3' });
    const events = advance(s, s.clock.simTimeMs + 1);
    expect(events.some((e) => e.type === 'operation.unpowered')).toBe(true);
    const before = stock(s).metals;
    advance(s, s.clock.simTimeMs + 3 * HOUR);
    expect(stock(s).metals).toBeCloseTo(before);
    expect(s.drones[0]!.state).toBe('unpowered');
  });

  it('keeps mining on a standalone reactor after the ship leaves', () => {
    const s = withMiningOp();
    Object.assign(stock(s), { metals: 200, volatiles: 100 });
    ok(s, { type: 'queueBuild', replicantId: R, buildId: 'standaloneReactor', operationId: s.operations[0]!.id });
    advance(s, s.clock.simTimeMs + 1.5 * HOUR);
    expect(s.operations[0]!.reactors).toBe(1);
    ok(s, { type: 'travel', replicantId: R, bodyId: 'b3' });
    const before = stock(s).metals;
    advance(s, s.clock.simTimeMs + 2 * HOUR);
    expect(s.drones[0]!.state).toBe('mining');
    // Away from the ship it mines at the auto rate into the operation's store, not the stockpile.
    expect(s.operations[0]!.store.metals).toBeCloseTo(2 * ROCKY * AUTO_RATE);
    expect(stock(s).metals).toBeCloseTo(before);
  });

  it('when power runs short the newest drone waits instead of failing silently', () => {
    const s = withMiningOp();
    for (const id of ['d200', 'd201', 'd202', 'd203']) {
      s.drones.push({ id, ownerId: R, systemId: 's1', kind: 'general', operationId: s.operations[0]!.id, directive: 'keepMining', state: 'unpowered' });
    }
    s.operations[0]!.slots = 10;
    Object.assign(stock(s), { metals: 200, volatiles: 60 });
    ok(s, { type: 'queueBuild', replicantId: R, buildId: 'sensors2' }); // fabricator draws 2
    advance(s, s.clock.simTimeMs + 1);
    // 6 power: fabricator 2, then 4 drones powered; the newest (d203) waits.
    const states = Object.fromEntries(s.drones.map((d) => [d.id, d.state]));
    expect(states).toMatchObject({ d1: 'mining', d200: 'mining', d201: 'mining', d202: 'mining', d203: 'unpowered' });
  });

  it('never fills the pool past the cargo cap and counts what was lost', () => {
    const s = withMiningOp();
    const events = advance(s, s.clock.simTimeMs + 20 * HOUR);
    expect(stock(s).metals).toBe(COMPONENTS.cargo.cap[0]);
    expect(s.stats.lostToCap.metals).toBeGreaterThan(0);
    expect(events.some((e) => e.type === 'hold.full' && e.resource === 'metals')).toBe(true);
  });

  it('only mines rare elements after a deep scan', () => {
    const s = withMiningOp();
    s.systems[0]!.bodies[0]!.type = 'dwarf';
    advance(s, s.clock.simTimeMs + HOUR);
    expect(stock(s).rare).toBe(0);
    s.systems[0]!.bodies[0]!.scanLevel = 2;
    advance(s, s.clock.simTimeMs + HOUR);
    expect(stock(s).rare).toBeCloseTo(MINING_RATES.dwarf.general.rare);
  });
});

describe('builds and rules', () => {
  it('rejects what the player cannot afford or has not unlocked', () => {
    const s = newGame(4471, 0);
    expect(apply(s, { type: 'queueBuild', replicantId: R, buildId: 'cargo3' })).toEqual({ ok: false, error: 'Needs the previous level first' });
    stock(s).metals = 0;
    expect(apply(s, { type: 'queueBuild', replicantId: R, buildId: 'cargo2' })).toEqual({ ok: false, error: 'Not enough resources' });
    stock(s).metals = START.stock.metals;
    expect(apply(s, { type: 'queueBuild', replicantId: R, buildId: 'copyHull' })).toEqual({ ok: false, error: 'Needs Fabricator level 2' });
    expect(apply(s, { type: 'queueBuild', replicantId: R, buildId: 'extractorDrone' })).toEqual({ ok: false, error: 'Needs Sensors level 2' });
    expect(apply(s, { type: 'scan', replicantId: R, bodyId: 'b3', level: 1 })).toEqual({ ok: false, error: 'The ship must be orbiting that body' });
  });

  it('runs one build at a time and speeds builds up with the fabricator level', () => {
    const s = newGame(4471, 0);
    stock(s).metals = 250;
    ok(s, { type: 'queueBuild', replicantId: R, buildId: 'cargo2' });
    s.systems[0]!.stockpile.metals += 60;
    ok(s, { type: 'queueBuild', replicantId: R, buildId: 'generalDrone' });
    advance(s, HOUR);
    expect(ship(s).components.cargo).toBe(2);
    expect(s.drones).toHaveLength(1);
    advance(s, HOUR + 30 * MIN);
    expect(s.drones).toHaveLength(2);
  });

  it('builds the copy in three stages and reports when it is done', () => {
    const s = newGame(4471, 0);
    ship(s).components.fabricator = 2;
    ship(s).components.cargo = 2;
    Object.assign(stock(s), { metals: 500, volatiles: 200, rare: 100 });
    expect(apply(s, { type: 'queueBuild', replicantId: R, buildId: 'copySystems' })).toEqual({ ok: false, error: 'Copy stages must be built in order' });
    ok(s, { type: 'queueBuild', replicantId: R, buildId: 'copyHull' });
    ok(s, { type: 'queueBuild', replicantId: R, buildId: 'copySystems' });
    ok(s, { type: 'queueBuild', replicantId: R, buildId: 'copyImprint' });
    const total = (BUILDS.copyHull.timeMs + BUILDS.copySystems.timeMs + BUILDS.copyImprint.timeMs) / COMPONENTS.fabricator.speed[1];
    expect(advance(s, total - 1).some((e) => e.type === 'copy.finished')).toBe(false);
    const events = advance(s, total);
    expect(s.replicants).toHaveLength(2); // the copy exists and the parent can start another
    expect(ship(s).copyStage).toBe(0);
    expect(events.some((e) => e.type === 'copy.finished')).toBe(true);
  });

  it('travels in real time and is nowhere while in transit', () => {
    const s = newGame(4471, 0);
    ok(s, { type: 'travel', replicantId: R, bodyId: 'b6' });
    advance(s, 20 * MIN);
    expect(ship(s).location).toBeNull();
    advance(s, 40 * MIN);
    expect(ship(s).location).toBe('b6');
  });
});

describe('clock and catch-up', () => {
  /** A busy run: mining, a build queue, a trip away and back. */
  function scenario(): GameState {
    const s = withMiningOp();
    stock(s).volatiles = 200;
    stock(s).metals = 400;
    ok(s, { type: 'queueBuild', replicantId: R, buildId: 'cargo2' });
    ok(s, { type: 'queueBuild', replicantId: R, buildId: 'reactor2' });
    ok(s, { type: 'travel', replicantId: R, bodyId: 'b4' });
    return s;
  }

  it('one big jump gives the same result as many small ticks', () => {
    const a = scenario();
    const b = structuredClone(a);
    const end = a.clock.simTimeMs + 30 * HOUR;
    while (a.clock.simTimeMs < end) advance(a, Math.min(end, a.clock.simTimeMs + 10_000));
    advance(b, end);
    for (const r of ['metals', 'volatiles', 'rare'] as const) {
      expect(stock(a)[r]).toBeCloseTo(stock(b)[r], 6);
    }
    expect(a.systems[0]!.bodies.map((x) => Math.round(x.deposits.metals))).toEqual(b.systems[0]!.bodies.map((x) => Math.round(x.deposits.metals)));
    expect(ship(a).components).toEqual(ship(b).components);
    expect(ship(a).location).toBe(ship(b).location);
    expect(a.drones.map((d) => d.state)).toEqual(b.drones.map((d) => d.state));
  });

  it('applies the offline rule: 28 hours away is 25 hours of simulation', () => {
    const s = newGame(4471, 0);
    catchUp(s, 28 * HOUR);
    expect(s.clock.simTimeMs).toBe(25 * HOUR);
    expect(s.clock.lastSeenReal).toBe(28 * HOUR);
  });

  it('catches up a 7-day absence in under a second', () => {
    const s = scenario();
    s.clock.lastSeenReal = 0;
    const t0 = performance.now();
    catchUp(s, 7 * 24 * HOUR);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
