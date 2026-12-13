import { describe, expect, it } from 'vitest';
import { FRAMEJACK, HOUR, MIN } from './config';
import { apply } from './commands';
import { advance, catchUp, startFramejack } from './sim';
import { GameState, newGame } from './state';

const R = 'r1';
function miningAt(s: GameState, bodyId: string): string {
  s.replicants[0]!.location = bodyId;
  expect(apply(s, { type: 'queueBuild', replicantId: R, buildId: 'operation' }).ok).toBe(true);
  advance(s, s.clock.simTimeMs + 10 * MIN);
  return s.operations.find((o) => o.bodyId === bodyId)!.id;
}

describe('directives', () => {
  it('moves a drone to the richest other operation when its body runs dry', () => {
    const s = newGame(1, 0);
    s.systems[0]!.stockpile.metals = 1000;
    const opA = miningAt(s, 'b1');
    const opB = miningAt(s, 'b2');
    s.replicants[0]!.location = 'b1';
    apply(s, { type: 'assignDrone', droneId: 'd1', operationId: opA });
    advance(s, s.clock.simTimeMs + 10 * MIN);
    s.operations.find((o) => o.id === opB)!.reactors = 1; // so it can run without the ship
    s.systems[0]!.bodies[0]!.deposits.metals = 5; // nearly empty
    const events = advance(s, s.clock.simTimeMs + HOUR);
    expect(events.some((e) => e.type === 'drone.moved')).toBe(true);
    expect(s.drones[0]!.operationId).toBe(opB);
    expect(s.drones[0]!.state).toBe('mining');
  });

  it('stays put when told to, or when directives are off', () => {
    for (const setup of [(s: GameState) => apply(s, { type: 'setDirective', droneId: 'd1', directive: 'keepMining' }), (s: GameState) => { s.settings.directivesOn = false; }]) {
      const s = newGame(1, 0);
      s.systems[0]!.stockpile.metals = 1000;
      const opA = miningAt(s, 'b1');
      miningAt(s, 'b2');
      s.replicants[0]!.location = 'b1';
      apply(s, { type: 'assignDrone', droneId: 'd1', operationId: opA });
      advance(s, s.clock.simTimeMs + 10 * MIN);
      setup(s);
      s.systems[0]!.bodies[0]!.deposits.metals = 5;
      advance(s, s.clock.simTimeMs + HOUR);
      expect(s.drones[0]!.operationId).toBe(opA);
    }
  });

  it('wait-for-me mode allows only one build at a time', () => {
    const s = newGame(1, 0);
    s.settings.directivesOn = false;
    expect(apply(s, { type: 'queueBuild', replicantId: R, buildId: 'operation' }).ok).toBe(true);
    expect(apply(s, { type: 'queueBuild', replicantId: R, buildId: 'generalDrone' })).toEqual({ ok: false, error: 'Wait-for-me mode: one build at a time' });
  });
});

describe('framejacking', () => {
  it('charges one point per hour up to the computer core cap', () => {
    const s = newGame(1, 0);
    advance(s, 2.5 * HOUR);
    expect(s.replicants[0]!.framejackCharge).toBeCloseTo(2.5);
    advance(s, 10 * HOUR);
    expect(s.replicants[0]!.framejackCharge).toBe(4);
  });

  it('runs the local clock at 3x for its window, then back to 1x', () => {
    const s = newGame(1, 0);
    s.replicants[0]!.framejackCharge = 1;
    expect(startFramejack(s, 0)).toHaveLength(1);
    expect(s.replicants[0]!.framejackCharge).toBe(0);
    catchUp(s, 5 * MIN);
    expect(s.clock.simTimeMs).toBe(5 * MIN * FRAMEJACK.speed);
    catchUp(s, 20 * MIN); // 5 more framejacked minutes, then 10 normal ones
    expect(s.clock.simTimeMs).toBe(10 * MIN * FRAMEJACK.speed + 10 * MIN);
    expect(s.framejack).toBeNull();
  });

  it('does nothing without charge or when switched off', () => {
    const s = newGame(1, 0);
    expect(startFramejack(s, 0)).toHaveLength(0);
    s.replicants[0]!.framejackCharge = 2;
    s.settings.framejackingOn = false;
    expect(startFramejack(s, 0)).toHaveLength(0);
  });
});
