import { describe, expect, it } from 'vitest';
import { AUTO_RATE, BUILDS, HOUR, MIN, MINING_RATES, OP_STORE } from './config';
import { apply } from './commands';
import { advance, autonomyCap, operationRate, storeTotal } from './sim';
import { GameState, newGame } from './state';

const R = 'r1';
const ROCKY = MINING_RATES.rocky.general.metals;
const ok = (s: GameState, cmd: Parameters<typeof apply>[1]) => {
  const res = apply(s, cmd);
  if (!res.ok) throw new Error(res.error);
};
/** An operation on b1 with a reactor and drone d1 mining there, ship still orbiting b1. */
function remoteOp(): GameState {
  const s = newGame(4471, 0);
  Object.assign(s.systems[0]!.stockpile, { metals: 400, volatiles: 200 });
  ok(s, { type: 'queueBuild', replicantId: R, buildId: 'operation' });
  advance(s, 30 * MIN);
  ok(s, { type: 'assignDrone', droneId: 'd1', operationId: s.operations[0]!.id });
  ok(s, { type: 'queueBuild', replicantId: R, buildId: 'standaloneReactor', operationId: s.operations[0]!.id });
  advance(s, s.clock.simTimeMs + 2 * HOUR);
  return s;
}

describe('autonomous drones', () => {
  it('Computer core caps autonomous drones at 5, 10 and 15', () => {
    const r = newGame(1, 0).replicants[0]!;
    expect([1, 2, 3].map((c) => autonomyCap({ ...r, components: { ...r.components, computer: c } }))).toEqual([5, 10, 15]);
    expect(BUILDS.computer3).toBeDefined();
  });

  it('supervised drones mine at full rate, autonomous ones at 80% into the store', () => {
    const s = remoteOp();
    const op = s.operations[0]!;
    expect(operationRate(s, op).metals).toBeCloseTo(ROCKY);
    ok(s, { type: 'travel', replicantId: R, bodyId: 'b3' });
    advance(s, s.clock.simTimeMs + 1);
    expect(operationRate(s, op).metals).toBeCloseTo(ROCKY * AUTO_RATE);
  });

  it('a hand-steered drone waits for a ship; one on a directive keeps working', () => {
    const s = remoteOp();
    ok(s, { type: 'setDirective', droneId: 'd1', directive: null });
    ok(s, { type: 'travel', replicantId: R, bodyId: 'b3' });
    advance(s, s.clock.simTimeMs + HOUR);
    expect(s.drones[0]!.state).toBe('awaiting');
    ok(s, { type: 'setDirective', droneId: 'd1', directive: 'keepMining' });
    advance(s, s.clock.simTimeMs + HOUR);
    expect(s.drones[0]!.state).toBe('mining');
  });

  it('directives can only be set by an owner in the same system, within the cap', () => {
    const s = remoteOp();
    for (let i = 0; i < 5; i++) s.drones.push({ id: `dx${i}`, ownerId: R, systemId: 's1', kind: 'general', operationId: null, directive: i < 4 ? 'keepMining' : null, state: 'idle' });
    // d1 + 4 = 5 autonomous: the cap at Computer core 1
    const res = apply(s, { type: 'setDirective', droneId: 'dx4', directive: 'keepMining' });
    expect(res.ok).toBe(false);
  });

  it('visiting the body collects the store; a full store sends a drone to the nearest ship and back', () => {
    const s = remoteOp();
    const op = s.operations[0]!;
    ok(s, { type: 'travel', replicantId: R, bodyId: 'b3' });
    advance(s, s.clock.simTimeMs + 2 * HOUR);
    const stored = storeTotal(op);
    expect(stored).toBeGreaterThan(0);
    const before = s.systems[0]!.stockpile.metals;
    // Fill to the brim: a drone flies it over.
    const fillHours = (OP_STORE - stored) / (ROCKY * AUTO_RATE);
    const events = advance(s, s.clock.simTimeMs + fillHours * HOUR + 2 * HOUR);
    expect(events.some((e) => e.type === 'delivery.sent')).toBe(true);
    expect(events.some((e) => e.type === 'delivery.arrived')).toBe(true);
    expect(s.systems[0]!.stockpile.metals).toBeGreaterThan(before + OP_STORE * 0.9);
    // Going back to the body collects whatever is stored right away (with room in the hold).
    s.systems[0]!.stockpile.metals = 0;
    ok(s, { type: 'travel', replicantId: R, bodyId: 'b1' });
    advance(s, s.clock.simTimeMs + 30 * MIN);
    expect(storeTotal(op)).toBe(0);
  });

  it('with nobody in the system a full store stops mining and waits', () => {
    const s = remoteOp();
    const op = s.operations[0]!;
    const r = s.replicants[0]!;
    r.location = null;
    r.transit = { fromSystemId: 's1', toSystemId: 's1', departAt: 0, arriveAt: Infinity } as never;
    const events = advance(s, s.clock.simTimeMs + 20 * HOUR);
    expect(storeTotal(op)).toBeCloseTo(OP_STORE);
    expect(events.some((e) => e.type === 'store.full')).toBe(true);
    expect(operationRate(s, op).metals).toBe(0);
  });
});
